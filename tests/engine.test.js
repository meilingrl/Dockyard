import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as engine from "../src/engine.js";
const config = { host: "192.168.2.16", user: "piadmin", port: 22 };
const local = (p) => ({ device: "local", path: p });
async function fixture() {
  const base = await mkdtemp(path.join(tmpdir(), "dockyard-test-"));
  await mkdir(base + "/source");
  await mkdir(base + "/target");
  return base;
}
test("copy verifies content and retains source, including shell metacharacters", async () => {
  assert.equal(typeof engine.transfer, "function");
  const b = await fixture();
  const name = "资料 ' $() `.txt";
  await writeFile(b + "/source/" + name, "actual data");
  await engine.transfer(config, {
    source: local(b + "/source"),
    destination: local(b + "/target"),
  });
  assert.equal(await readFile(b + "/target/" + name, "utf8"), "actual data");
  assert.equal(await readFile(b + "/source/" + name, "utf8"), "actual data");
});
test("same-size same-time conflict must not overwrite existing data", async () => {
  assert.equal(typeof engine.transfer, "function");
  const b = await fixture();
  await writeFile(b + "/source/a", "new");
  await writeFile(b + "/target/a", "old");
  const date = new Date("2020-01-01");
  await utimes(b + "/source/a", date, date);
  await utimes(b + "/target/a", date, date);
  await assert.rejects(
    engine.transfer(config, {
      source: local(b + "/source"),
      destination: local(b + "/target"),
    }),
  );
  assert.equal(await readFile(b + "/target/a", "utf8"), "old");
});
test("nested target is rejected before recursive copy", async () => {
  assert.equal(typeof engine.transfer, "function");
  const b = await fixture();
  await assert.rejects(
    engine.transfer(config, {
      source: local(b + "/source"),
      destination: local(b + "/source/nested"),
    }),
    /目标/,
  );
});
test("directory listing supplies actual files and directories", async () => {
  assert.equal(typeof engine.listFiles, "function");
  const b = await fixture();
  await writeFile(b + "/source/a.txt", "abc");
  const rows = await engine.listFiles(config, local(b + "/source"));
  assert.equal(rows[0].Name, "a.txt");
  assert.equal(rows[0].Size, 3);
});
test("cancel before launch is retryable and completes with verified content", async () => {
  const b = await fixture();
  await writeFile(b + "/source/large", Buffer.alloc(16 * 1024 * 1024, 42));
  const controller = new AbortController();
  await assert.rejects(
    engine.transfer(
      config,
      {
        source: local(b + "/source"),
        destination: local(b + "/target"),
        bandwidth: "64k",
      },
      { signal: controller.signal, onProgress: () => controller.abort() },
    ),
  );
  await engine.transfer(config, {
    source: local(b + "/source"),
    destination: local(b + "/target"),
  });
  assert.deepEqual(
    await readFile(b + "/target/large"),
    await readFile(b + "/source/large"),
  );
});
test("closed subprocess stdin rejects without crashing the app", async () => {
  await assert.rejects(
    engine.run("/usr/bin/false", [], { input: "x".repeat(100000) }),
  );
});
test("root source cannot contain its destination", async () => {
  await assert.rejects(
    engine.validateTransfer(config, {
      source: local("/"),
      destination: local("/tmp/dockyard-root-test"),
    }),
    /目标/,
  );
});
test("subprocess output preserves UTF-8 split across chunks", async () => {
  const output = await engine.run("python3", [
    "-c",
    'import os,time; b="文".encode(); os.write(1,b[:1]); time.sleep(.1); os.write(1,b[1:])',
  ]);
  assert.equal(output, "文");
});
