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
