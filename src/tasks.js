import { randomUUID } from "node:crypto";
import path from "node:path";
import { readJSON, writeJSON } from "./store.js";
export class TaskManager {
  constructor(dir, execute) {
    this.file = path.join(dir, "tasks.json");
    this.execute = execute;
    this.tasks = [];
    this.pending = new Map();
    this.controllers = new Map();
  }
  async init() {
    this.tasks = readJSON(this.file, []);
    for (const t of this.tasks)
      if (["running", "queued"].includes(t.status)) {
        t.status = "interrupted";
        t.error = "客户端已重新启动，点击继续重新检查并执行";
      }
    this.save();
  }
  save() {
    writeJSON(this.file, this.tasks);
  }
  list() {
    return [...this.tasks].reverse();
  }
  get(id) {
    const t = this.tasks.find((t) => t.id === id);
    if (!t) throw new Error("任务不存在");
    return t;
  }
  create(spec) {
    if (this.tasks.some((t) => t.status === "running"))
      throw new Error("已有任务运行中，请等待完成或停止后再开始");
    const t = {
      ...spec,
      id: randomUUID(),
      status: "queued",
      createdAt: new Date().toISOString(),
      logs: [],
      progress: {},
      attempts: 0,
    };
    this.tasks.push(t);
    this.save();
    this.start(t);
    return t;
  }
  start(t) {
    const controller = new AbortController();
    this.controllers.set(t.id, controller);
    t.status = "running";
    t.startedAt = new Date().toISOString();
    t.attempts++;
    t.error = null;
    this.save();
    const p = (async () => {
      try {
        const result = await this.execute(t, {
          signal: controller.signal,
          onProgress: (p) => {
            t.progress = { ...t.progress, ...p };
            this.save();
          },
          onLog: (line) => {
            t.logs.push(String(line).slice(0, 2000));
            t.logs = t.logs.slice(-60);
            this.save();
          },
        });
        t.result = result;
        t.status = controller.signal.aborted ? "stopped" : "completed";
      } catch (e) {
        t.status = controller.signal.aborted
          ? controller.signal.reason === "detach" &&
            t.source?.device === "pi" &&
            t.destination?.device === "pi"
            ? "interrupted"
            : "stopped"
          : "failed";
        t.error = e.message;
      } finally {
        t.endedAt = new Date().toISOString();
        this.controllers.delete(t.id);
        this.save();
      }
    })();
    this.pending.set(t.id, p);
    p.finally(() => this.pending.delete(t.id));
    return t;
  }
  retry(id) {
    const t = this.get(id);
    if (!["failed", "interrupted", "stopped"].includes(t.status))
      throw new Error("此任务无需继续");
    if (this.tasks.some((x) => x.status === "running"))
      throw new Error("请先等待当前任务结束");
    return this.start(t);
  }
  stop(id) {
    const c = this.controllers.get(id);
    if (!c) throw new Error("任务未运行");
    c.abort();
    return this.get(id);
  }
  async wait(id) {
    await this.pending.get(id);
    return this.get(id);
  }
  async shutdown() {
    for (const c of this.controllers.values()) c.abort("detach");
    await Promise.allSettled([...this.pending.values()]);
  }
}
