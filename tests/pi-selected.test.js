import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { run, binary } from "../src/engine.js";
const worker = (root, mode, id, spec) =>
  run(
    "python3",
    ["tools/worker.py", mode, root, binary("rclone"), ...(id ? [id] : [])],
    spec ? { input: JSON.stringify(spec) } : {},
  ).then(JSON.parse);
async function done(root, id) {
  for (let i = 0; i < 100; i++) {
    const s = await worker(root, "status", id);
    if (["completed", "failed", "stopped", "interrupted"].includes(s.status))
      return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error("timeout");
}
test("v2 mixed selections preserve names, empty directories and conflict results; duplicate launch is idempotent", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "dockyard-v2-"));
  await mkdir(root + "/source/dir/empty", { recursive: true });
  await mkdir(root + "/target");
  await writeFile(root + "/source/first", "first");
  await writeFile(root + "/source/dir/child", "child");
  await writeFile(root + "/source/clash", "new");
  await writeFile(root + "/target/clash", "original");
  const spec = {
    id: "mixed",
    protocolVersion: 2,
    kind: "selected-copy",
    sources: ["first", "dir", "clash"].map((n) => ({
      device: "pi",
      path: root + "/source/" + n,
    })),
    destination: { device: "pi", path: root + "/target" },
  };
  assert.equal((await worker(root, "protocol")).protocolVersion, 2);
  const launches = await Promise.all(
    Array.from({ length: 5 }, () => worker(root, "launch", null, spec)),
  );
  const state = await done(root, "mixed");
  assert.equal(state.status, "failed");
  assert.deepEqual(
    state.itemResults.map((i) => i.status),
    ["completed", "completed", "failed"],
  );
  assert.equal(await readFile(root + "/target/clash", "utf8"), "original");
  assert.ok((await stat(root + "/target/dir/empty")).isDirectory());
  assert.equal(new Set(launches.map((s) => s.pid)).size, 1);
  assert.equal((await worker(root, "launch", null, spec)).status, "failed");
  assert.equal((await worker(root, "status", "absent")).status, "absent");
});

import { copyFile, symlink } from "node:fs/promises";
import { TaskManager } from "../src/tasks.js";
import { remoteTransfer, remoteStatus, remoteCancel } from "../src/remote.js";
async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw Error("condition timeout");
}
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "dockyard-reconnect-"));
  await mkdir(root + "/source");
  await mkdir(root + "/target");
  await copyFile("tools/worker.py", root + "/worker.py");
  await symlink(binary("rclone"), root + "/rclone");
  const commands = [];
  const transport = async (_c, command, options = {}) => {
    commands.push(command);
    return run(
      "/bin/sh",
      [
        "-c",
        command.replaceAll("/srv/pi5-data/private/dockyard-runtime", root),
      ],
      { ...options, env: { ...process.env, RCLONE_BWLIMIT: "2M" } },
    );
  };
  const options = { transport, pollDelayMs: 40, validate: async () => {} };
  const manager = () =>
    new TaskManager(
      root + "/client",
      (t, o) => remoteTransfer(t.connection, t, { ...options, ...o }),
      {
        reconcile: (t) => remoteStatus(t.connection, t, { transport }),
        cancel: (t) => remoteCancel(t.connection, t, { transport }),
        reconcileDelayMs: 40,
      },
    );
  const spec = {
    kind: "selected-copy",
    executionOwner: "remote",
    protocolVersion: 2,
    connection: { host: "fixture", user: "fixture", port: 22 },
    sources: [{ device: "pi", path: root + "/source/# 图片 with spaces" }],
    destination: { device: "pi", path: root + "/target" },
  };
  return { root, commands, manager, spec };
}
test("real v2 detached execution reconnects automatically without launch, retains results and permits confirmed stop", async () => {
  const f = await fixture();
  await writeFile(f.spec.sources[0].path, Buffer.alloc(4 * 1024 * 1024, 71));
  const first = f.manager();
  await first.init();
  const task = first.create(f.spec);
  await until(async () => {
    try {
      return (await worker(f.root, "status", task.executionId)).childPid;
    } catch {
      return false;
    }
  });
  await first.shutdown();
  assert.equal(task.status, "awaiting-reconciliation");
  const second = f.manager();
  await second.init();
  await until(() => second.get(task.id).status === "completed");
  assert.equal(second.get(task.id).itemResults[0].status, "completed");
  assert.deepEqual(
    await readFile(f.root + "/target/# 图片 with spaces"),
    await readFile(f.spec.sources[0].path),
  );
  assert.equal(f.commands.filter((c) => c.includes(" launch ")).length, 1);
  await second.shutdown();
  const g = await fixture();
  await writeFile(g.spec.sources[0].path, Buffer.alloc(12 * 1024 * 1024, 72));
  const third = g.manager();
  await third.init();
  const cancelTask = third.create(g.spec);
  await until(async () => {
    try {
      return (await worker(g.root, "status", cancelTask.executionId)).childPid;
    } catch {
      return false;
    }
  });
  await third.shutdown();
  const fourth = g.manager();
  await fourth.init();
  const stopped = await fourth.stop(cancelTask.id);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.itemResults[0].errorCode, "STOPPED");
  assert.equal(g.commands.filter((c) => c.includes(" launch ")).length, 1);
  await fourth.shutdown();
});
test("v2 rejects incompatible worker before launch; legacy selected copies remain local", async () => {
  const commands = [];
  await assert.rejects(
    remoteTransfer(
      {},
      { id: "x", kind: "selected-copy", protocolVersion: 2, connection: {} },
      {
        transport: async (c, cmd) => {
          commands.push(cmd);
          return "{}";
        },
        validate: async () => {},
      },
    ),
    (e) => e.code === "PROTOCOL_MISMATCH" && e.remoteStatus === "failed",
  );
  assert.equal(
    commands.some((c) => c.includes(" launch ")),
    false,
  );
  const root = await mkdtemp(path.join(tmpdir(), "dockyard-migrate-"));
  await writeFile(
    root + "/tasks.json",
    JSON.stringify([
      {
        id: "old",
        kind: "selected-copy",
        sources: [{ device: "pi", path: "/a" }],
        destination: { device: "pi", path: "/b" },
        status: "running",
      },
    ]),
  );
  const m = new TaskManager(root, async () => {});
  await m.init();
  assert.equal(m.get("old").executionOwner, "local");
  assert.equal(m.get("old").status, "interrupted");
  await m.shutdown();
});
test("v2 refuses nested and dangling destination links without writing through", async () => {
  for (const dangling of [false, true]) {
    const root = await mkdtemp(path.join(tmpdir(), "dockyard-links-"));
    await mkdir(root + "/source/dir/nested", { recursive: true });
    await mkdir(root + "/target/dir", { recursive: true });
    await mkdir(root + "/outside");
    await writeFile(root + "/source/dir/nested/a", "safe");
    await symlink(
      root + (dangling ? "/missing" : "/outside"),
      root + "/target/dir/nested",
    );
    await worker(root, "launch", null, {
      id: "links",
      protocolVersion: 2,
      kind: "selected-copy",
      sources: [{ device: "pi", path: root + "/source/dir" }],
      destination: { device: "pi", path: root + "/target" },
    });
    assert.equal((await done(root, "links")).status, "failed");
    await assert.rejects(readFile(root + "/outside/a"));
  }
});
test("slow detached cancel retains the serial slot and offline queries do not claim remote confirmation", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "dockyard-cancel-slot-"));
  await writeFile(
    root + "/tasks.json",
    JSON.stringify([
      {
        id: "old",
        kind: "selected-copy",
        executionOwner: "remote",
        protocolVersion: 2,
        connection: { host: "fixture" },
        status: "running",
        executionId: "attempt",
      },
    ]),
  );
  let finish,
    launched = 0;
  const m = new TaskManager(
    root,
    async () => {
      launched++;
      return {};
    },
    {
      reconcile: async () => {
        throw Error("offline");
      },
      cancel: () =>
        new Promise((r) => {
          finish = r;
        }),
      reconcileDelayMs: 10000,
    },
  );
  await m.init();
  assert.equal(m.get("old").lastObservedAt, undefined);
  assert.equal(m.get("old").remoteState, "offline");
  const stop = m.stop("old");
  const next = m.create({ kind: "backup" });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(launched, 0);
  assert.equal(next.status, "queued");
  finish({ status: "stopped" });
  await stop;
  await m.wait(next.id);
  assert.equal(launched, 1);
  await m.shutdown();
});
test("known absence seals execution id against delayed launch; ambiguous child handoff remains unknown", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "dockyard-seal-"));
  await mkdir(root + "/source");
  await mkdir(root + "/target");
  await writeFile(root + "/source/a", "source");
  assert.equal((await worker(root, "status", "late")).status, "absent");
  assert.equal(
    (
      await worker(root, "launch", null, {
        id: "late",
        kind: "selected-copy",
        protocolVersion: 2,
        sources: [{ device: "pi", path: root + "/source/a" }],
        destination: { device: "pi", path: root + "/target" },
      })
    ).status,
    "absent",
  );
  await assert.rejects(readFile(root + "/target/a"));
  await writeFile(
    root + "/jobs/handoff.status.json",
    JSON.stringify({
      id: "handoff",
      protocolVersion: 2,
      status: "running",
      pid: 99999999,
      launchingChild: true,
    }),
  );
  assert.equal((await worker(root, "status", "handoff")).status, "unknown");
});
test("cancel preserves completion published between initial read and liveness check", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "dockyard-cancel-race-"));
  await mkdir(root + "/jobs");
  const initial = {
    id: "race",
    protocolVersion: 2,
    status: "running",
    pid: 99999999,
    itemResults: [{ index: 0, status: "running" }],
  };
  await writeFile(root + "/jobs/race.status.json", JSON.stringify(initial));
  // Inject precisely the worker-completes-during-identity-query boundary.
  const script = (await readFile("tools/worker.py", "utf8")).replace(
    "    current = identity(state.get('pid'))",
    "    if state.get('id') == 'race' and state.get('status') == 'running':\n        save(status_file, {**state, 'status':'completed', 'verified':True, 'itemResults':[{'index':0,'status':'completed'}]})\n        return False\n    current = identity(state.get('pid'))",
  );
  await writeFile(root + "/race-worker.py", script);
  const state = JSON.parse(
    await run("python3", [
      root + "/race-worker.py",
      "cancel",
      root,
      binary("rclone"),
      "race",
    ]),
  );
  assert.equal(state.status, "completed");
  assert.equal(state.itemResults[0].status, "completed");
});
