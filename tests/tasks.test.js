import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as m from "../src/tasks.js";
test("finished tasks survive restart with verified destination bytes", async () => {
  assert.equal(typeof m.TaskManager, "function");
  const b = await mkdtemp(path.join(tmpdir(), "dockyard-task-"));
  await mkdir(b + "/src");
  await writeFile(b + "/src/a", "persist");
  const manager = new m.TaskManager(b, async (t, o) => {
    const { transfer } = await import("../src/engine.js");
    return transfer({ host: "localhost", user: "test", port: 22 }, t, o);
  });
  await manager.init();
  const t = manager.create({
    kind: "transfer",
    source: { device: "local", path: b + "/src" },
    destination: { device: "local", path: b + "/dst" },
  });
  await manager.wait(t.id);
  assert.equal(manager.get(t.id).status, "completed");
  assert.equal(await readFile(b + "/dst/a", "utf8"), "persist");
  const restarted = new m.TaskManager(b);
  await restarted.init();
  assert.equal(restarted.get(t.id).status, "completed");
});
test("restart marks unfinished local tasks interrupted rather than completed", async () => {
  assert.equal(typeof m.TaskManager, "function");
  const b = await mkdtemp(path.join(tmpdir(), "dockyard-task-"));
  await writeFile(
    b + "/tasks.json",
    JSON.stringify([
      { id: "1", status: "running", kind: "transfer", logs: [] },
    ]),
  );
  const manager = new m.TaskManager(b);
  await manager.init();
  assert.equal(manager.get("1").status, "interrupted");
});
test("restart fails the in-flight local item as INTERRUPTED and leaves remote items to the worker", async () => {
  const b = await mkdtemp(path.join(tmpdir(), "dockyard-task-"));
  const item = (index, status) => ({
    index,
    source: { device: "local", path: `/src/${index}` },
    target: { device: "local", path: `/dst/${index}` },
    status,
  });
  const items = [
    item(0, "completed"),
    item(1, "running"),
    item(2, "not-started"),
  ];
  await writeFile(
    b + "/tasks.json",
    JSON.stringify([
      {
        id: "local",
        status: "running",
        kind: "selected-copy",
        itemResults: items,
      },
      {
        id: "remote",
        status: "running",
        kind: "selected-copy",
        executionOwner: "remote",
        protocolVersion: 2,
        connection: { host: "fixture", user: "u", port: 22 },
        itemResults: items,
      },
    ]),
  );
  const manager = new m.TaskManager(
    b,
    async () => {
      throw new Error("must not launch");
    },
    { reconcile: async () => ({ status: "running" }) },
  );
  await manager.init();
  const local = manager.get("local");
  assert.equal(local.status, "interrupted");
  assert.deepEqual(
    local.itemResults.map((i) => i.status),
    ["completed", "failed", "not-started"],
  );
  assert.equal(local.itemResults[1].errorCode, "INTERRUPTED");
  assert.equal(local.itemResults[1].errorPath, "/dst/1");
  assert.match(local.itemResults[1].error, /退出/);
  assert.equal(local.itemResults[0].errorCode, undefined);
  const stored = JSON.parse(await readFile(b + "/tasks.json", "utf8"));
  assert.equal(stored[0].itemResults[1].errorCode, "INTERRUPTED");
  assert.equal(stored[1].itemResults[1].status, "running");
});
