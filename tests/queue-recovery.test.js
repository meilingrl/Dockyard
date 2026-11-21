import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TaskManager } from "../src/tasks.js";
import { writeJSON } from "../src/store.js";
import { copySelection } from "../src/file-operations.js";
const fixture = () => mkdtemp(path.join(tmpdir(), "dockyard-queue-"));
const local = (path) => ({ device: "local", path });
const config = { host: "localhost", user: "fixture", port: 22 };
const tick = () => new Promise((resolve) => setImmediate(resolve));
test("serial queue persists waiting cancellation, restart and isolated retry attempts", async () => {
  const dir = await fixture();
  let active = 0,
    peak = 0;
  const runs = [];
  const execute = async (t, { signal, onProgress }) => {
    active++;
    peak = Math.max(peak, active);
    runs.push(t.id);
    try {
      onProgress({ bytes: 4 });
      if (t.hold)
        await new Promise((resolve) =>
          signal.addEventListener("abort", resolve, { once: true }),
        );
      if (signal.aborted) throw Error("aborted");
      return { verified: true };
    } finally {
      active--;
    }
  };
  const m = new TaskManager(dir, execute);
  await m.init();
  const a = m.create({ kind: "selected-copy", hold: true, requestId: "same" });
  assert.equal(
    m.create({ kind: "selected-copy", hold: true, requestId: "same" }).id,
    a.id,
  );
  assert.throws(() => m.create({ kind: "backup", requestId: "same" }));
  const b = m.create({ kind: "transfer" }),
    c = m.create({ kind: "transfer" });
  m.stop(b.id);
  assert.equal(m.get(b.id).status, "stopped");
  await tick();
  await m.shutdown();
  assert.equal(m.get(c.id).status, "queued");
  assert.equal(m.get(a.id).status, "interrupted");
  const restarted = new TaskManager(dir, async () => ({ verified: true }));
  await restarted.init();
  await restarted.wait(c.id);
  const retried = restarted.retry(a.id);
  restarted.retry(a.id);
  assert.equal(retried.result, undefined);
  assert.deepEqual(retried.progress, {});
  await restarted.wait(a.id);
  assert.equal(retried.attempts, 2);
  assert.equal(retried.attemptHistory[0].status, "interrupted");
  assert.equal(peak, 1);
  assert.ok(!runs.includes(b.id));
});
test("remote recovery only observes frozen owner and blocks launch until terminal confirmation", async () => {
  const dir = await fixture();
  let launched = 0,
    queries = 0,
    status = "running";
  await writeFile(
    path.join(dir, "tasks.json"),
    JSON.stringify([
      {
        id: "old",
        kind: "transfer",
        source: { device: "pi" },
        destination: { device: "pi" },
        connection: config,
        status: "running",
      },
    ]),
  );
  const m = new TaskManager(
    dir,
    async () => {
      launched++;
      return { verified: true };
    },
    {
      reconcile: async () => {
        queries++;
        return { status };
      },
    },
  );
  await m.init();
  assert.equal(m.get("old").status, "awaiting-reconciliation");
  const next = m.create({ kind: "backup" });
  await tick();
  assert.equal(launched, 0);
  assert.throws(() => m.retry("old"));
  status = "completed";
  await m.reconcile("old");
  await m.wait(next.id);
  assert.equal(launched, 1);
  assert.equal(queries, 2);
  assert.equal(m.get("old").executionId, "old");
});
test("storage failure never accepts enqueue or publishes success and prevents next launch", async () => {
  const dir = await fixture();
  let fail = false,
    launches = 0;
  const m = new TaskManager(
    dir,
    async (t, { onProgress }) => {
      launches++;
      fail = true;
      onProgress({ bytes: 1 });
      return { verified: true };
    },
    {
      write: (f, v) => {
        if (fail)
          throw Object.assign(Error("fixture full"), { code: "ENOSPC" });
        writeJSON(f, v);
      },
    },
  );
  await m.init();
  const a = m.create({ kind: "transfer" });
  const b = m.create({ kind: "transfer" });
  await assert.rejects(m.wait(a.id), /fixture full/);
  assert.notEqual(m.get(a.id).status, "completed");
  assert.equal(launches, 1);
  assert.throws(() => m.create({ kind: "backup" }), /fixture full/);
  assert.equal(m.get(b.id).status, "queued");
});
test("real selected copy persists two successes, conflict and unexecuted remainder", async () => {
  const dir = await fixture();
  await mkdir(dir + "/source");
  await mkdir(dir + "/target");
  for (const name of ["a", "b", "c", "d"])
    await writeFile(dir + "/source/" + name, "new-" + name);
  await writeFile(dir + "/target/c", "old-c");
  const m = new TaskManager(dir + "/state", (t, o) =>
    copySelection(config, t, o),
  );
  await m.init();
  const t = m.create({
    kind: "selected-copy",
    sources: ["a", "b", "c", "d"].map((n) => local(dir + "/source/" + n)),
    destination: local(dir + "/target"),
  });
  await m.wait(t.id);
  assert.equal(t.status, "failed");
  assert.deepEqual(
    t.itemResults.map((i) => i.status),
    ["completed", "completed", "failed", "not-started"],
  );
  const disk = JSON.parse(await readFile(dir + "/state/tasks.json", "utf8"))[0];
  assert.deepEqual(disk.itemResults, t.itemResults);
  assert.equal(await readFile(dir + "/target/a", "utf8"), "new-a");
  assert.equal(await readFile(dir + "/target/c", "utf8"), "old-c");
  await assert.rejects(readFile(dir + "/target/d"));
  for (const name of ["a", "b", "c", "d"])
    assert.equal(
      await readFile(dir + "/source/" + name, "utf8"),
      "new-" + name,
    );
});
test("bounded retries require structured transient codes and exclude restore", async () => {
  for (const [kind, code, count] of [
    ["transfer", "EBUSY", 3],
    ["transfer", "EACCES", 1],
    ["restore", "EBUSY", 1],
  ]) {
    const dir = await fixture();
    const m = new TaskManager(
      dir,
      async () => {
        throw Object.assign(Error("transient EBUSY text"), { code });
      },
      { retryDelayMs: 1 },
    );
    await m.init();
    const t = m.create({ kind });
    await m.wait(t.id);
    assert.equal(t.attempts, count);
    assert.equal(t.status, "failed");
    if (kind === "restore") assert.throws(() => m.retry(t.id));
  }
});

test("legacy remote failures require observation, missing identity never calls adapter", async () => {
  const dir = await fixture();
  let queries = 0;
  const records = ["failed", "stopped"].map((status, i) => ({
    id: "legacy-" + i,
    kind: "transfer",
    source: { device: "pi" },
    destination: { device: "pi" },
    connection: config,
    status,
  }));
  records.push({
    ...records[0],
    id: "missing-connection",
    connection: undefined,
  });
  records.push({ ...records[0], id: "confirmed", schemaVersion: 1 });
  await writeFile(dir + "/tasks.json", JSON.stringify(records));
  const m = new TaskManager(
    dir,
    async () => {
      throw Error("must not launch");
    },
    {
      reconcile: async () => {
        queries++;
        return { status: "running" };
      },
    },
  );
  await m.init();
  assert.equal(queries, 2);
  for (const id of ["legacy-0", "legacy-1", "missing-connection"])
    assert.equal(m.get(id).status, "awaiting-reconciliation");
  assert.equal(m.get("confirmed").status, "failed");
  assert.match(m.get("missing-connection").error, /原连接/);
});

test("remote cancel cannot claim stopped from an aborted observer, completion wins confirmed race", async () => {
  for (const confirmed of [false, true]) {
    const dir = await fixture();
    let started;
    const ready = new Promise((r) => {
      started = r;
    });
    const m = new TaskManager(dir, async (t, { signal }) => {
      started();
      await new Promise((r) =>
        signal.addEventListener("abort", r, { once: true }),
      );
      if (confirmed) return { remoteStatus: "completed", verified: true };
      throw Error("observer disconnected");
    });
    await m.init();
    const t = m.create({
      kind: "transfer",
      source: { device: "pi" },
      destination: { device: "pi" },
      connection: config,
    });
    await ready;
    m.stop(t.id);
    assert.equal(t.status, "cancelling");
    await m.wait(t.id);
    assert.equal(t.status, confirmed ? "completed" : "awaiting-reconciliation");
  }
});

test("failed initial and terminal persistence never leaves an accepted or completed record in memory", async () => {
  const dir = await fixture();
  let fail = false;
  const write = (file, value) => {
    if (fail || value.some((t) => t.status === "completed"))
      throw Object.assign(Error("fixture write failed"), { code: "ENOSPC" });
    writeJSON(file, value);
  };
  const m = new TaskManager(dir, async () => ({ verified: true }), { write });
  await m.init();
  const t = m.create({ kind: "transfer" });
  await assert.rejects(m.wait(t.id), /fixture write failed/);
  assert.notEqual(t.status, "completed");
  assert.equal(t.result, undefined);
  const other = new TaskManager(dir + "/other", async () => ({}), { write });
  await other.init();
  fail = true;
  assert.throws(() => other.create({ kind: "backup" }), /fixture write failed/);
  assert.equal(other.list().length, 0);
});

test("three real generated batches survive client stop, restart and resume with matching manifests", async () => {
  const dir = await fixture();
  const batches = [];
  for (let batch = 0; batch < 3; batch++) {
    const source = dir + "/source-" + batch,
      target = dir + "/target-" + batch;
    await mkdir(source);
    await mkdir(target);
    for (const name of ["a", "b"])
      await writeFile(
        source + "/" + name,
        `batch ${batch} ${name}\n`.repeat(300),
      );
    batches.push({
      kind: "selected-copy",
      sources: ["a", "b"].map((name) => local(source + "/" + name)),
      destination: local(target),
    });
  }
  let closing;
  let interrupted = false;
  const m = new TaskManager(dir + "/state", (t, o) =>
    copySelection(config, t, {
      ...o,
      onItemResult: (item) => {
        o.onItemResult(item);
        if (!interrupted && item.index === 0 && item.status === "completed") {
          interrupted = true;
          closing = m.shutdown();
        }
      },
    }),
  );
  await m.init();
  const tasks = batches.map((spec) => m.create(spec));
  await m.wait(tasks[0].id);
  await closing;
  assert.deepEqual(
    tasks.map((t) => t.status),
    ["interrupted", "queued", "queued"],
  );
  assert.deepEqual(
    tasks[0].itemResults.map((i) => i.status),
    ["completed", "not-started"],
  );
  const { stat } = await import("node:fs/promises");
  const before = await stat(dir + "/target-0/a");
  const runs = [];
  const restarted = new TaskManager(dir + "/state", (t, o) => {
    runs.push(t.id);
    return copySelection(config, t, o);
  });
  await restarted.init();
  restarted.retry(tasks[0].id);
  for (const t of tasks)
    assert.equal((await restarted.wait(t.id)).status, "completed");
  assert.deepEqual(runs, [tasks[1].id, tasks[2].id, tasks[0].id]);
  assert.equal((await stat(dir + "/target-0/a")).mtimeMs, before.mtimeMs);
  const { createHash } = await import("node:crypto");
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  for (let batch = 0; batch < 3; batch++)
    for (const name of ["a", "b"])
      assert.equal(
        hash(await readFile(dir + `/target-${batch}/${name}`)),
        hash(await readFile(dir + `/source-${batch}/${name}`)),
      );
  assert.equal(
    restarted.get(tasks[0].id).attemptHistory[0].itemResults[0].status,
    "completed",
  );
  await restarted.shutdown();
});

test("concurrent reconciliation shares one immutable attempt observation before retry", async () => {
  const dir = await fixture();
  const m = new TaskManager(dir, async (t, { signal }) => {
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );
    throw Error("detached");
  });
  await m.init();
  const t = {
    id: "remote-race",
    kind: "transfer",
    source: { device: "pi" },
    destination: { device: "pi" },
    connection: config,
    status: "awaiting-reconciliation",
    executionOwner: "remote",
    attemptId: "old-attempt",
    executionId: "old-attempt",
    attempts: 1,
    attemptHistory: [],
    progress: {},
    logs: [],
  };
  m.tasks.push(t);
  m.save();
  let resolveObservation,
    observed,
    queries = 0;
  m.reconcileRemote = (snapshot) => {
    queries++;
    observed = snapshot;
    return new Promise((resolve) => {
      resolveObservation = resolve;
    });
  };
  const first = m.reconcile(t.id),
    second = m.reconcile(t.id);
  await tick();
  assert.equal(queries, 1);
  assert.notEqual(observed, t);
  assert.ok(Object.isFrozen(observed));
  assert.ok(Object.isFrozen(observed.connection));
  resolveObservation({ status: "failed", error: "old worker failed" });
  await first;
  m.retry(t.id);
  await tick();
  const executionId = t.executionId;
  await second;
  assert.equal(t.status, "running");
  assert.notEqual(executionId, "old-attempt");
  assert.equal(t.executionId, executionId);
  assert.equal(t.error, undefined);
  assert.equal(observed.executionId, "old-attempt");
  await m.shutdown();
});

test("late observation cannot overwrite a superseding attempt or its persisted state", async () => {
  const dir = await fixture();
  const m = new TaskManager(dir, async (t, { signal }) => {
    await new Promise((r) =>
      signal.addEventListener("abort", r, { once: true }),
    );
    throw Error("detached");
  });
  await m.init();
  const t = {
    id: "superseded",
    kind: "transfer",
    source: { device: "pi" },
    destination: { device: "pi" },
    connection: config,
    status: "awaiting-reconciliation",
    executionOwner: "remote",
    attemptId: "before",
    executionId: "before",
    attempts: 1,
    attemptHistory: [],
    progress: {},
    logs: [],
  };
  m.tasks.push(t);
  m.save();
  let resolveObservation;
  m.reconcileRemote = () =>
    new Promise((r) => {
      resolveObservation = r;
    });
  const pending = m.reconcile(t.id);
  await tick();
  // Another confirmed execution event supersedes the in-flight observation.
  m.transaction(t, () => {
    t.status = "failed";
  });
  m.retry(t.id);
  await tick();
  const executionId = t.executionId;
  resolveObservation({
    status: "completed",
    result: { verified: true },
    progress: { bytes: 999 },
  });
  await pending;
  assert.equal(t.status, "running");
  assert.equal(t.executionId, executionId);
  assert.equal(t.result, undefined);
  assert.equal(t.progress.bytes, undefined);
  const stored = JSON.parse(await readFile(dir + "/tasks.json", "utf8"))[0];
  assert.equal(stored.status, "running");
  assert.equal(stored.executionId, executionId);
  await m.shutdown();
});
test("dismiss hides only terminal records, keeps them on disk and never re-executes replays", async () => {
  const dir = await fixture();
  await mkdir(path.join(dir, "src"));
  await writeFile(path.join(dir, "src", "keep"), "fixture-keep");
  const seeded = ["failed", "stopped", "interrupted"].map((status) => ({
    id: status,
    kind: "transfer",
    status,
    schemaVersion: 1,
  }));
  seeded.push({
    id: "remote-wait",
    kind: "transfer",
    source: { device: "pi" },
    destination: { device: "pi" },
    connection: config,
    status: "running",
  });
  await writeFile(path.join(dir, "tasks.json"), JSON.stringify(seeded));
  let launches = 0,
    release;
  const gate = new Promise((resolve) => (release = resolve));
  const m = new TaskManager(
    dir,
    async (t) => {
      launches++;
      if (t.hold) await gate;
      return { verified: true };
    },
    { reconcile: async () => ({ status: "running" }) },
  );
  await m.init();
  assert.equal(m.get("remote-wait").status, "awaiting-reconciliation");
  const refuse = (id, pattern) => {
    assert.throws(
      () => m.dismiss(id),
      (e) => e.code === "TASK_ACTIVE" && pattern.test(e.message),
    );
    assert.ok(m.list().some((t) => t.id === id));
  };
  refuse("remote-wait", /等待执行端确认/);
  m.get("remote-wait").status = "completed"; // confirmed elsewhere; unblock queue
  const spec = { kind: "selected-copy", requestId: "replay", hold: true };
  const running = m.create(spec);
  const queued = m.create({ kind: "transfer" });
  await tick();
  assert.equal(m.get(running.id).status, "running");
  refuse(running.id, /停止/);
  refuse(queued.id, /取消排队/);
  release();
  await m.wait(queued.id);
  assert.equal(launches, 2);
  for (const id of ["failed", "stopped", "interrupted", running.id]) {
    const t = m.dismiss(id);
    assert.ok(t.dismissedAt);
    assert.equal(m.dismiss(id).dismissedAt, t.dismissedAt);
  }
  assert.throws(() => m.retry("failed"), /已移出列表/);
  const visible = m.list().map((t) => t.id);
  assert.deepEqual(visible.sort(), [queued.id, "remote-wait"].sort());
  assert.equal(m.create(spec).id, running.id);
  await tick();
  assert.equal(launches, 2);
  await m.shutdown();
  const restarted = new TaskManager(dir, async () => {
    launches++;
    return { verified: true };
  });
  await restarted.init();
  assert.equal(restarted.list().length, 2);
  assert.equal(restarted.get("failed").status, "failed");
  assert.ok(restarted.get(running.id).dismissedAt);
  assert.equal(restarted.create(spec).id, running.id);
  await tick();
  assert.equal(launches, 2);
  assert.equal(
    await readFile(path.join(dir, "src", "keep"), "utf8"),
    "fixture-keep",
  );
  const stored = JSON.parse(await readFile(path.join(dir, "tasks.json"), "utf8"));
  assert.equal(stored.length, 6);
  await restarted.shutdown();
});
test("dismiss surfaces storage failure and leaves the record visible", async () => {
  const dir = await fixture();
  await writeFile(
    path.join(dir, "tasks.json"),
    JSON.stringify([{ id: "done", kind: "transfer", status: "completed" }]),
  );
  let fail = false;
  const m = new TaskManager(dir, undefined, {
    write: (f, v) => {
      if (fail) throw Object.assign(Error("fixture full"), { code: "ENOSPC" });
      writeJSON(f, v);
    },
  });
  await m.init();
  fail = true;
  assert.throws(() => m.dismiss("done"), /fixture full/);
  assert.equal(m.get("done").dismissedAt, undefined);
  assert.equal(m.list().length, 1);
});
test("remote dismissed record that returns to reconciliation reappears in list", async () => {
  const dir = await fixture();
  await writeFile(
    path.join(dir, "tasks.json"),
    JSON.stringify([
      {
        id: "r",
        kind: "transfer",
        source: { device: "pi" },
        destination: { device: "pi" },
        connection: config,
        status: "interrupted",
        schemaVersion: 1,
        dismissedAt: "2026-11-12T00:00:00.000Z",
      },
    ]),
  );
  const m = new TaskManager(dir, undefined, {
    reconcile: async () => ({ status: "offline" }),
  });
  await m.init();
  assert.equal(m.get("r").status, "awaiting-reconciliation");
  assert.deepEqual(m.list().map((t) => t.id), ["r"]);
  await m.shutdown();
});
