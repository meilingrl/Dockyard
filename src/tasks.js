import { randomUUID } from "node:crypto";
import path from "node:path";
import { readJSON, writeJSON } from "./store.js";
const active = new Set(["running", "cancelling"]);
const terminal = new Set(["completed", "failed", "stopped", "interrupted"]);
const owner = (t) =>
  t.executionOwner === "remote" &&
  t.protocolVersion === 2 &&
  t.kind === "selected-copy"
    ? "remote"
    : t.kind === "transfer" &&
        t.source?.device === "pi" &&
        t.destination?.device === "pi"
      ? "remote"
      : "local";
const now = () => new Date().toISOString();
function freezeSnapshot(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((k) => value[k] !== undefined)
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}
export class TaskManager {
  constructor(
    dir,
    execute,
    {
      reconcile,
      cancel,
      write = writeJSON,
      retryDelayMs = 250,
      reconcileDelayMs = 1500,
    } = {},
  ) {
    this.file = path.join(dir, "tasks.json");
    this.execute = execute;
    this.reconcileRemote = reconcile;
    this.cancelRemote = cancel;
    this.reconcileDelayMs = reconcileDelayMs;
    this.observerTimers = new Map();
    this.write = write;
    this.retryDelayMs = retryDelayMs;
    this.tasks = [];
    this.pending = new Map();
    this.reconciliations = new Map();
    this.controllers = new Map();
    this.waiters = new Set();
    this.closed = false;
  }
  async init() {
    this.tasks = readJSON(this.file, []);
    for (const t of this.tasks) {
      t.executionOwner = owner(t);
      t.attempts ||= 0;
      t.attemptHistory ||= [];
      t.logs ||= [];
      t.progress ||= {};
      t.itemResults ||= [];
      if (t.executionOwner === "remote") t.executionId ||= t.id;
      if (
        t.executionOwner === "remote" &&
        (active.has(t.status) ||
          t.status === "interrupted" ||
          t.status === "awaiting-reconciliation" ||
          (t.schemaVersion !== 1 && ["failed", "stopped"].includes(t.status)))
      ) {
        t.status = "awaiting-reconciliation";
        t.error = "等待执行端确认状态，尚未重新启动";
      } else if (active.has(t.status)) {
        t.status = "interrupted";
        t.endedAt = now();
        t.error = "客户端已重新启动，请继续重新检查并执行";
        // The in-flight item cannot still be running; mirror the worker's STOPPED marking.
        for (const item of t.itemResults)
          if (item?.status === "running")
            Object.assign(item, {
              status: "failed",
              error:
                "客户端在处理此项时退出，目标可能有部分内容，继续时会重新检查",
              errorCode: "INTERRUPTED",
              errorPath: item.target?.path,
            });
      }
      t.schemaVersion = 1;
    }
    this.save();
    for (const t of this.tasks.filter(
      (t) => t.status === "awaiting-reconciliation",
    ))
      await this.reconcile(t.id);
    this.schedule();
  }
  notify() {
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }
  save() {
    if (this.storageError) throw this.storageError;
    try {
      this.write(this.file, this.tasks);
    } catch (e) {
      this.storageError = e;
      for (const [id, c] of this.controllers) {
        this.get(id).storageError = e.message;
        c.abort("storage-error");
      }
      this.notify();
      throw e;
    }
    this.notify();
  }
  list() {
    const queued = this.tasks
      .filter((t) => t.status === "queued")
      .sort((a, b) => (a.queueOrder || 0) - (b.queueOrder || 0));
    // Dismissed records stay in tasks.json; only terminal ones are hidden, so a
    // record that returns to awaiting-reconciliation (remote restart) reappears.
    return [...this.tasks]
      .reverse()
      .filter((t) => !(t.dismissedAt && terminal.has(t.status)))
      .map((t) => ({
        ...t,
        queuePosition:
          t.status === "queued" ? queued.indexOf(t) + 1 : undefined,
      }));
  }
  get(id) {
    const t = this.tasks.find((t) => t.id === id);
    if (!t) throw new Error("任务不存在");
    return t;
  }
  checkWritable() {
    if (this.storageError) throw this.storageError;
    if (this.closed) throw new Error("任务队列已关闭");
  }
  transaction(t, update) {
    this.checkWritable();
    const before = structuredClone(t);
    update();
    try {
      this.save();
    } catch (e) {
      for (const k of Object.keys(t)) delete t[k];
      Object.assign(t, before);
      throw e;
    }
  }
  nextOrder() {
    return Math.max(0, ...this.tasks.map((t) => t.queueOrder || 0)) + 1;
  }
  findRequest(requestId) {
    return requestId
      ? this.tasks.find((t) => t.requestId === requestId)
      : undefined;
  }
  lookupRequest(spec) {
    if (!spec.requestId) return null;
    const existing = this.tasks.find((t) => t.requestId === spec.requestId);
    if (
      existing &&
      existing.requestFingerprint !== JSON.stringify(canonical(spec))
    )
      throw new Error("请求标识已用于不同任务");
    return existing || null;
  }
  create(spec) {
    this.checkWritable();
    if (
      spec.requestId !== undefined &&
      (typeof spec.requestId !== "string" ||
        !spec.requestId ||
        spec.requestId.length > 200)
    )
      throw new Error("请求标识无效");
    const fingerprint = JSON.stringify(canonical(spec));
    const existing =
      spec.requestId && this.tasks.find((t) => t.requestId === spec.requestId);
    if (existing) {
      if (existing.requestFingerprint !== fingerprint)
        throw new Error("请求标识已用于不同任务");
      return existing;
    }
    const t = {
      ...structuredClone(spec),
      id: randomUUID(),
      status: "queued",
      schemaVersion: 1,
      executionOwner: owner(spec),
      createdAt: now(),
      queuedAt: now(),
      queueOrder: this.nextOrder(),
      logs: [],
      progress: {},
      itemResults: [],
      attempts: 0,
      attemptHistory: [],
      requestFingerprint: fingerprint,
    };
    this.tasks.push(t);
    try {
      this.save();
    } catch (e) {
      this.tasks.pop();
      throw e;
    }
    this.schedule();
    return t;
  }
  schedule() {
    if (this.scheduled || this.closed || this.storageError || !this.execute)
      return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.drain();
    });
  }
  drain() {
    if (
      this.closed ||
      this.storageError ||
      this.pending.size ||
      this.tasks.some(
        (t) => t.status === "awaiting-reconciliation" || active.has(t.status),
      )
    )
      return;
    const t = this.tasks
      .filter((t) => t.status === "queued")
      .sort((a, b) => (a.queueOrder || 0) - (b.queueOrder || 0))[0];
    if (!t) return;
    if (t.nextAttemptAt && Date.parse(t.nextAttemptAt) > Date.now()) {
      clearTimeout(this.timer);
      this.timer = setTimeout(
        () => this.schedule(),
        Date.parse(t.nextAttemptAt) - Date.now(),
      );
      return;
    }
    try {
      this.start(t);
    } catch {
      /* save() latches storage failure and prevents dispatch. */
    }
  }
  archive(t) {
    if (t.attemptId || t.attempts)
      t.attemptHistory.push(
        structuredClone(
          Object.fromEntries(
            [
              "attemptId",
              "executionId",
              "status",
              "startedAt",
              "endedAt",
              "error",
              "result",
              "progress",
              "logs",
              "itemResults",
            ]
              .filter((k) => t[k] !== undefined)
              .map((k) => [k, t[k]]),
          ),
        ),
      );
    for (const k of [
      "attemptId",
      "executionId",
      "startedAt",
      "endedAt",
      "error",
      "result",
      "nextAttemptAt",
      "remoteState",
      "lastObservedAt",
      "errorCode",
      "errorPath",
    ])
      delete t[k];
    t.progress = {};
    t.logs = [];
    t.itemResults = [];
  }
  start(t) {
    const controller = new AbortController();
    this.transaction(t, () => {
      t.status = "running";
      t.startedAt = now();
      t.attempts++;
      t.attemptId = randomUUID();
      t.executionId = t.attemptId;
      delete t.error;
      delete t.endedAt;
      delete t.result;
      delete t.nextAttemptAt;
    });
    this.controllers.set(t.id, controller);
    const update = (fn) => {
      if (this.storageError) return;
      try {
        fn();
        this.save();
      } catch {
        /* Never throw from engine EventEmitter callbacks. */
      }
    };
    // Execute on a later microtask so the running slot exists even for immediate results.
    const p = Promise.resolve()
      .then(async () => {
        let failure;
        try {
          if (t.executionOwner === "remote" && !t.connection)
            throw new Error(
              "旧任务缺少原连接，队列已暂停；需补回原 host/user/port 后对账，创建新任务不能解除此阻塞",
            );
          const result = await this.execute(t, {
            signal: controller.signal,
            onProgress: (p) =>
              update(() => {
                t.progress = { ...t.progress, ...p };
              }),
            onLog: (line) =>
              update(() => {
                t.logs = [...t.logs, String(line).slice(0, 2000)].slice(-60);
              }),
            onItemResult: (item) =>
              update(() => {
                t.itemResults[item.index] = structuredClone(item);
              }),
          });
          if (this.storageError) throw this.storageError;
          if (controller.signal.aborted && t.executionOwner === "local")
            t.status =
              controller.signal.reason === "detach" ? "interrupted" : "stopped";
          else if (
            controller.signal.aborted &&
            t.executionOwner === "remote" &&
            !["completed", "stopped"].includes(result?.remoteStatus)
          )
            t.status = "awaiting-reconciliation";
          else {
            t.result = result;
            t.status =
              result?.remoteStatus === "stopped" ? "stopped" : "completed";
          }
        } catch (e) {
          failure = e;
          t.error = e.message;
          t.errorCode = e.code;
          t.errorPath = e.errorPath;
          if (t.executionOwner === "remote")
            t.status = terminal.has(e.remoteStatus)
              ? e.remoteStatus
              : "awaiting-reconciliation";
          else
            t.status = controller.signal.aborted
              ? controller.signal.reason === "detach" ||
                controller.signal.reason === "storage-error"
                ? "interrupted"
                : "stopped"
              : "failed";
        }
        if (this.storageError) {
          t.status =
            t.executionOwner === "remote"
              ? "awaiting-reconciliation"
              : "interrupted";
          t.storageError = this.storageError.message;
          return;
        }
        t.endedAt = now();
        try {
          this.save();
          if (
            !this.closed &&
            !controller.signal.aborted &&
            t.executionOwner === "local" &&
            // Restore and recycle failures are not transient (contract §5).
            !["restore", "recycle", "recycle-restore"].includes(t.kind) &&
            ["EAGAIN", "EBUSY"].includes(failure?.code) &&
            (t.autoRetries || 0) < 2
          ) {
            this.transaction(t, () => {
              this.archive(t);
              t.autoRetries = (t.autoRetries || 0) + 1;
              t.status = "queued";
              t.queuedAt = now();
              t.nextAttemptAt = new Date(
                Date.now() + this.retryDelayMs,
              ).toISOString();
            });
          }
        } catch {
          t.status =
            t.executionOwner === "remote"
              ? "awaiting-reconciliation"
              : "interrupted";
          delete t.result;
          t.storageError = this.storageError?.message;
        }
      })
      .finally(() => {
        this.controllers.delete(t.id);
        this.pending.delete(t.id);
        if (t.status === "awaiting-reconciliation") {
          t.remoteState = "unknown";
          this.observeLater(t);
        }
        this.notify();
        this.schedule();
      });
    this.pending.set(t.id, p);
    return t;
  }
  dismiss(id) {
    const t = this.get(id);
    if (t.dismissedAt && terminal.has(t.status)) return t;
    if (!terminal.has(t.status))
      throw Object.assign(
        new Error(
          t.status === "queued"
            ? "任务仍在排队，请先取消排队后再移出列表"
            : "任务仍在执行或等待执行端确认，请先停止并等待确认后再移出列表",
        ),
        { code: "TASK_ACTIVE" },
      );
    this.checkWritable();
    this.transaction(t, () => {
      t.dismissedAt = now();
    });
    return t;
  }
  retry(id) {
    const t = this.get(id);
    this.checkWritable();
    if (t.dismissedAt) throw new Error("任务已移出列表");
    if (t.kind === "restore")
      throw new Error("恢复任务必须选择新的空目标目录重新创建");
    if (t.status === "queued" || active.has(t.status)) return t;
    if (!["failed", "interrupted", "stopped"].includes(t.status))
      throw new Error("此任务需先确认执行端状态或无需继续");
    if (t.executionOwner === "remote" && !t.connection)
      throw new Error(
        "旧任务缺少原连接，队列已暂停；需补回原 host/user/port 后对账，创建新任务不能解除此阻塞",
      );
    this.transaction(t, () => {
      this.archive(t);
      t.status = "queued";
      t.queuedAt = now();
      t.queueOrder = this.nextOrder();
      t.autoRetries = 0;
    });
    this.schedule();
    return t;
  }
  stop(id) {
    const t = this.get(id);
    this.checkWritable();
    if (t.status === "stopped" || t.status === "cancelling") return t;
    if (t.status === "queued") {
      this.transaction(t, () => {
        t.status = "stopped";
        t.endedAt = now();
      });
      return t;
    }
    const c = this.controllers.get(id);
    if (!c) {
      if (
        t.executionOwner === "remote" &&
        t.status === "awaiting-reconciliation"
      )
        return this.stopRemote(t);
      throw new Error("任务未运行或执行端状态尚未确认");
    }
    this.transaction(t, () => {
      t.status = "cancelling";
    });
    c.abort("cancel");
    return t.executionOwner === "remote"
      ? this.pending.get(id).then(() => t)
      : t;
  }
  observeLater(t) {
    if (
      this.closed ||
      this.storageError ||
      !this.reconcileRemote ||
      !t.connection ||
      this.observerTimers.has(t.id) ||
      t.status !== "awaiting-reconciliation"
    )
      return;
    const delay =
      t.remoteState === "running"
        ? this.reconcileDelayMs
        : Math.min(15000, this.reconcileDelayMs * 3);
    const timer = setTimeout(() => {
      this.observerTimers.delete(t.id);
      this.reconcile(t.id).catch(() => {});
    }, delay);
    timer.unref?.();
    this.observerTimers.set(t.id, timer);
  }
  applyObservation(t, state) {
    t.remoteState = state.status;
    t.lastCheckedAt = now();
    if (!["offline", "unknown"].includes(state.status))
      t.lastObservedAt = t.lastCheckedAt;
    if (terminal.has(state.status)) {
      t.status = state.status;
      t.endedAt = now();
      if (state.result !== undefined) t.result = state.result;
      else if (state.status === "completed")
        t.result = { verified: true, remote: true };
    } else t.status = "awaiting-reconciliation";
    delete t.error;
    delete t.errorCode;
    delete t.errorPath;
    if (state.error) t.error = state.error;
    if (state.errorCode) t.errorCode = state.errorCode;
    if (state.errorPath) t.errorPath = state.errorPath;
    if (state.progress) t.progress = { ...t.progress, ...state.progress };
    if (state.itemResults) t.itemResults = structuredClone(state.itemResults);
    if (state.logs) t.logs = state.logs;
  }
  async stopRemote(t) {
    if (!t.connection || !this.cancelRemote)
      throw Error("缺少原连接或远端停止接口，无法确认停止");
    this.transaction(t, () => {
      t.status = "cancelling";
      t.observationGeneration = (t.observationGeneration || 0) + 1;
    });
    const snapshot = freezeSnapshot(structuredClone(t));
    let state;
    try {
      state = await this.cancelRemote(snapshot);
    } catch (e) {
      state = { status: "offline", error: e.message, errorCode: e.code };
    }
    if (
      this.closed ||
      t.executionId !== snapshot.executionId ||
      t.attemptId !== snapshot.attemptId
    )
      return t;
    this.transaction(t, () => this.applyObservation(t, state));
    this.observeLater(t);
    this.schedule();
    return t;
  }
  async reconcile(id) {
    const t = this.get(id);
    if (t.status !== "awaiting-reconciliation") return t;
    this.checkWritable();
    if (this.reconciliations.has(id)) return this.reconciliations.get(id);
    const snapshot = freezeSnapshot(structuredClone(t));
    const pending = Promise.resolve()
      .then(async () => {
        let state;
        try {
          if (!snapshot.connection)
            throw new Error(
              "旧任务缺少原连接，队列已暂停；需补回原 host/user/port 后对账，创建新任务不能解除此阻塞",
            );
          if (!this.reconcileRemote)
            throw new Error("执行端状态尚未确认，请重新连接后检查");
          state = await this.reconcileRemote(snapshot);
        } catch (e) {
          state = {
            status: e.code === "PROTOCOL_MISMATCH" ? "unknown" : "offline",
            error: e.message,
            errorCode: e.code,
          };
        }
        // A response belongs only to the observed attempt, never its successor.
        if (
          this.closed ||
          t.status !== "awaiting-reconciliation" ||
          t.executionId !== snapshot.executionId ||
          t.attemptId !== snapshot.attemptId ||
          t.observationGeneration !== snapshot.observationGeneration
        )
          return t;
        this.transaction(t, () => this.applyObservation(t, state));
        this.schedule();
        return t;
      })
      .finally(() => {
        if (this.reconciliations.get(id) === pending)
          this.reconciliations.delete(id);
        this.observeLater(t);
      });
    this.reconciliations.set(id, pending);
    return pending;
  }
  async wait(id) {
    while (true) {
      if (this.storageError) throw this.storageError;
      const t = this.get(id);
      if (!this.pending.has(id) && t.status !== "queued") return t;
      if (this.closed && !this.pending.has(id)) return t;
      await new Promise((resolve) => this.waiters.add(resolve));
    }
  }
  async shutdown() {
    this.closed = true;
    clearTimeout(this.timer);
    for (const timer of this.observerTimers.values()) clearTimeout(timer);
    this.observerTimers.clear();
    for (const c of this.controllers.values()) c.abort("detach");
    await Promise.allSettled([...this.pending.values()]);
    this.notify();
  }
}
