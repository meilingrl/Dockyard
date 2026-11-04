import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import * as b from "../src/backup.js";
test("real backup restores previous version and refuses occupied restore target", async () => {
  assert.equal(typeof b.Backup, "function");
  const root = await mkdtemp(path.join(tmpdir(), "dockyard-backup-"));
  const source = root + "/source";
  await mkdir(source);
  await writeFile(source + "/a", "version one");
  const backup = new b.Backup(root, {
    repository: root + "/repo",
    password: "test-only-password",
  });
  await backup.init();
  await backup.backup(source);
  await writeFile(source + "/a", "version two");
  const snapshots = await backup.snapshots();
  assert.equal(snapshots.length, 1);
  await backup.restore(snapshots[0].id, root + "/restore");
  assert.equal(
    await readFile(root + "/restore" + source + "/a", "utf8"),
    "version one",
  );
  await assert.rejects(backup.restore(snapshots[0].id, source), /已存在/);
  assert.equal(await readFile(source + "/a", "utf8"), "version two");
});
