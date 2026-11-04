import { mkdir, writeFile, readFile } from "node:fs/promises";
import { randomBytes, createHash } from "node:crypto";
import path from "node:path";
import {
  transfer,
  ssh,
  quote,
  run,
  binary,
  environment,
  endpoint,
  listFiles,
} from "../src/engine.js";
import { remoteTransfer } from "../src/remote.js";
import { Backup } from "../src/backup.js";
import assert from "node:assert/strict";
const c = { host: "192.168.2.16", user: "piadmin", port: 22 };
const id = "validation-" + Date.now();
const local = path.resolve("work", id);
const remote = "/srv/pi5-data/private/dockyard-validation/" + id;
await mkdir(local + "/source", { recursive: true });
await writeFile(local + "/source/payload.bin", randomBytes(32 * 1024 * 1024));
await writeFile(local + "/source/中文 ' 引号.txt", "verified real SSH path");
await ssh(c, "mkdir -p " + quote(remote));
const src = { device: "local", path: local + "/source" },
  dst = { device: "pi", path: remote + "/upload" };
const result = { id, local, remote };
let start = performance.now();
await transfer(c, { source: src, destination: dst });
result.uploadVerifiedMs = performance.now() - start;
console.log("Mac → Pi verified");
start = performance.now();
await transfer(c, {
  source: dst,
  destination: { device: "local", path: local + "/download" },
});
result.downloadVerifiedMs = performance.now() - start;
assert.deepEqual(
  await readFile(local + "/download/payload.bin"),
  await readFile(local + "/source/payload.bin"),
);
console.log("Pi → Mac bytes verified");
start = performance.now();
await remoteTransfer(c, {
  id,
  source: dst,
  destination: { device: "pi", path: remote + "/internal-copy" },
});
result.remoteInternalMs = performance.now() - start;
console.log("Pi internal detached worker verified");
start = performance.now();
const baseline = { device: "pi", path: remote + "/baseline" };
await run(
  binary("rclone"),
  [
    "copy",
    endpoint(src),
    endpoint(baseline),
    "--immutable",
    "--checksum",
    "--links",
    "--create-empty-src-dirs",
    "--transfers",
    "2",
    "--checkers",
    "4",
    "--retries",
    "2",
    "--low-level-retries",
    "3",
  ],
  { env: environment(c) },
);
await run(
  binary("rclone"),
  [
    "check",
    endpoint(src),
    endpoint(baseline),
    "--one-way",
    "--download",
    "--links",
    "--checkers",
    "2",
  ],
  { env: environment(c) },
);
result.directRcloneVerifiedMs = performance.now() - start;
const password = randomBytes(24).toString("hex");
await writeFile(local + "/backup-password.txt", password, { mode: 0o600 });
const backup = new Backup(local, {
  repository: `sftp:${c.user}@${c.host}:${remote}/backup-repo`,
  password,
});
await backup.init();
await backup.backup(src.path);
const snaps = await backup.snapshots();
await backup.restore(snaps[0].id, local + "/restored");
assert.deepEqual(
  await readFile(local + "/restored" + src.path + "/payload.bin"),
  await readFile(src.path + "/payload.bin"),
);
result.backupRestoreVerified = true;
console.log("Remote restic backup + local restore verified");
await writeFile(local + "/result.json", JSON.stringify(result, null, 2));
await writeFile("work/latest-validation.json", JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
