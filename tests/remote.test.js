import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { run, binary } from "../src/engine.js";
test("detached worker copies and verifies after launcher exits", async () => {
  const b = await mkdtemp(path.join(tmpdir(), "dockyard-remote-"));
  await mkdir(b + "/source");
  await writeFile(b + "/source/a", "remote bytes");
  await run("python3", ["tools/worker.py", "launch", b, binary("rclone")], {
    input: JSON.stringify({
      id: "test-job",
      source: b + "/source",
      destination: b + "/target",
    }),
  });
  let status;
  for (let i = 0; i < 100; i++) {
    status = JSON.parse(
      await readFile(b + "/jobs/test-job.status.json", "utf8"),
    );
    if (["completed", "failed"].includes(status.status)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(status.status, "completed", JSON.stringify(status));
  assert.equal(await readFile(b + "/target/a", "utf8"), "remote bytes");
});
test("queued status left by failed launch does not prevent retry", async () => {
  const b = await mkdtemp(path.join(tmpdir(), "dockyard-remote-"));
  await mkdir(b + "/source");
  await mkdir(b + "/jobs");
  await writeFile(b + "/source/a", "retry");
  await writeFile(
    b + "/jobs/retry-job.status.json",
    JSON.stringify({ id: "retry-job", status: "queued" }),
  );
  await run("python3", ["tools/worker.py", "launch", b, binary("rclone")], {
    input: JSON.stringify({
      id: "retry-job",
      source: b + "/source",
      destination: b + "/target",
    }),
  });
  let status;
  for (let i = 0; i < 30; i++) {
    status = JSON.parse(
      await readFile(b + "/jobs/retry-job.status.json", "utf8"),
    );
    if (["completed", "failed"].includes(status.status)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(status.status, "completed");
});
test("stale worker PID cannot attach to or stop an unrelated process", async () => {
  const { spawn } = await import("node:child_process");
  const sleeper = spawn("/bin/sleep", ["30"]);
  try {
    const b = await mkdtemp(path.join(tmpdir(), "dockyard-stale-"));
    await mkdir(b + "/jobs");
    await writeFile(
      b + "/jobs/stale.status.json",
      JSON.stringify({ id: "stale", status: "running", pid: sleeper.pid }),
    );
    const result = JSON.parse(
      await run("python3", [
        "tools/worker.py",
        "status",
        b,
        binary("rclone"),
        "stale",
      ]),
    );
    assert.equal(result.status, "interrupted");
    await run("python3", [
      "tools/worker.py",
      "cancel",
      b,
      binary("rclone"),
      "stale",
    ]);
    assert.equal(sleeper.exitCode, null);
  } finally {
    sleeper.kill();
  }
});
test("cancel queued job remains cancelled when its delayed worker starts", async () => {
  const { access } = await import("node:fs/promises");
  const b = await mkdtemp(path.join(tmpdir(), "dockyard-queued-"));
  await mkdir(b + "/source");
  await mkdir(b + "/jobs");
  await writeFile(b + "/source/a", "must not copy");
  await writeFile(
    b + "/jobs/cancel-job.json",
    JSON.stringify({
      id: "cancel-job",
      source: b + "/source",
      destination: b + "/target",
    }),
  );
  await writeFile(
    b + "/jobs/cancel-job.status.json",
    JSON.stringify({
      id: "cancel-job",
      status: "queued",
      queuedAt: Date.now() / 1000,
    }),
  );
  const state = JSON.parse(
    await run("python3", [
      "tools/worker.py",
      "cancel",
      b,
      binary("rclone"),
      "cancel-job",
    ]),
  );
  assert.equal(state.status, "stopped");
  await run("python3", [
    "tools/worker.py",
    "run",
    b,
    binary("rclone"),
    "cancel-job",
  ]);
  await assert.rejects(access(b + "/target/a"));
});
