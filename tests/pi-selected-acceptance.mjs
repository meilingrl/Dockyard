// Manual real-Pi acceptance for A2 (Pi→Pi selected-copy, worker protocol v2).
// Not part of `npm test`. Uses the real ssh transport and deployed runtime; only
// writes under a new dockyard-validation/a2-v2-<ts>/ directory on the Pi and
// work/pi-v2-acceptance-<ts>/ locally. Never deletes anything.
//
//   node tests/pi-selected-acceptance.mjs
//   A2_TS=<ts> A2_SCENARIOS=3 node tests/pi-selected-acceptance.mjs   # rerun subset, reuse fixtures
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import assert from "node:assert/strict";
import { ssh, quote } from "../src/engine.js";
import { validateSelection } from "../src/file-operations.js";
import { remoteTransfer, remoteStatus, remoteCancel } from "../src/remote.js";
import { TaskManager } from "../src/tasks.js";

const c = { host: "192.168.2.16", user: "piadmin", port: 22 };
const RT = "/srv/pi5-data/private/dockyard-runtime";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const terminal = ["completed", "failed", "stopped", "interrupted"];

// Real ssh transport, with every command/response recorded for launch counting.
function logged(logFile, tag, onResult) {
  return async (conn, command, options = {}) => {
    const mode = /worker\.py' (\w+) /.exec(command)?.[1] || "other";
    const id = /'([a-zA-Z0-9-]+)'$/.exec(command)?.[1];
    const entry = { at: new Date().toISOString(), tag, pid: process.pid, mode, id, command };
    if (options.input) entry.input = options.input;
    try {
      const out = await ssh(conn, command, options);
      appendFileSync(logFile, JSON.stringify({ ...entry, ok: true, output: out.slice(0, 4000) }) + "\n");
      onResult?.(mode, out);
      return out;
    } catch (e) {
      appendFileSync(logFile, JSON.stringify({ ...entry, ok: false, error: e.message }) + "\n");
      throw e;
    }
  };
}
const manager = (dir, transport) =>
  new TaskManager(
    dir,
    (t, o) => remoteTransfer(t.connection, t, { ...o, transport, pollDelayMs: 1000 }),
    {
      reconcile: (t) => remoteStatus(t.connection, t, { transport }),
      cancel: (t) => remoteCancel(t.connection, t, { transport }),
      reconcileDelayMs: 1000,
    },
  );
// Mirrors POST /api/paste for an all-Pi selection.
async function submit(tm, sources, destination) {
  const spec = {
    kind: "selected-copy",
    requestId: "a2v2-" + Math.random().toString(36).slice(2),
    sources,
    destination,
    connection: { ...c },
    clientAttached: false,
    executionOwner: "remote",
    protocolVersion: 2,
  };
  const selection = await validateSelection(c, spec);
  return tm.create({ ...spec, sources: selection.sources, destination: selection.destination });
}

// ---------------- child client mode (killed abruptly by the parent) ----------------
if (process.argv[2] === "client") {
  const [, , , stateDir, specFile, logFile, tag] = process.argv;
  let task;
  const transport = logged(logFile, tag, (mode) => {
    if (mode === "launch")
      process.stdout.write(JSON.stringify({ launched: true, taskId: task?.id, executionId: task?.executionId }) + "\n");
  });
  const tm = manager(stateDir, transport);
  await tm.init();
  const { sources, destination } = JSON.parse(readFileSync(specFile, "utf8"));
  task = await submit(tm, sources, destination);
  await tm.wait(task.id);
  process.stdout.write(JSON.stringify({ finished: task.status }) + "\n");
  process.exit(0);
}

// ---------------- parent ----------------
const ts = process.env.A2_TS || new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const runId = "run-" + Date.now();
const R = `/srv/pi5-data/private/dockyard-validation/a2-v2-${ts}`;
const RUN = `${R}/runs/${runId}`;
const E = path.resolve("work", `pi-v2-acceptance-${ts}`, runId);
mkdirSync(E, { recursive: true });
const LOG = E + "/commands.jsonl";
const only = process.env.A2_SCENARIOS?.split(",");
const want = (n) => !only || only.includes(String(n));
const save = (name, value) => writeFileSync(path.join(E, name), JSON.stringify(value, null, 2));
const results = { ts, runId, remote: R, run: RUN, evidence: E, scenarios: {} };
const helper = logged(LOG, "helper");
async function sh(cmd, options) {
  for (let i = 0; ; i++) {
    try {
      return await ssh(c, cmd, options);
    } catch (e) {
      if (i < 3 && /No route to host|timed out/i.test(e.message)) {
        await sleep(5000);
        continue;
      }
      throw e;
    }
  }
}
const py = (script, ...args) => sh(["python3", "-c", quote(script), ...args.map(quote)].join(" "));
const MANIFEST = `
import os,sys,json,hashlib
root=sys.argv[1]
def h(p):
  m=hashlib.sha256()
  with open(p,'rb') as f:
    for b in iter(lambda:f.read(1<<20),b''): m.update(b)
  return m.hexdigest()
def entry(p):
  if os.path.islink(p): return {'type':'link'}
  if os.path.isdir(p): return {'type':'dir'}
  return {'type':'file','size':os.path.getsize(p),'sha256':h(p)}
if not os.path.lexists(root): print('null'); sys.exit()
if not os.path.isdir(root): print(json.dumps({'.':entry(root)})); sys.exit()
out={}
for d,ds,fs in os.walk(root):
  for n in ds+fs: p=os.path.join(d,n); out[os.path.relpath(p,root)]=entry(p)
print(json.dumps(out,ensure_ascii=False,sort_keys=True))`;
const manifest = async (p) => JSON.parse(await py(MANIFEST, p));
const PROC = `
import sys,json
pid=sys.argv[1]
try:
  st=open('/proc/%s/stat'%pid).read().rsplit(')',1)[1].split()
  cmd=open('/proc/%s/cmdline'%pid,'rb').read().split(b'\\0')
  print(json.dumps({'pid':int(pid),'exists':True,'state':st[0],'start':st[19],'command':[x.decode() for x in cmd if x],'boot':open('/proc/sys/kernel/random/boot_id').read().strip()}))
except (FileNotFoundError, ProcessLookupError): print(json.dumps({'pid':int(pid),'exists':False}))`;
const proc = async (pid) => JSON.parse(await py(PROC, String(pid)));
const workerCmd = (mode, id) =>
  `python3 ${quote(RT + "/worker.py")} ${mode} ${quote(RT)} ${quote(RT + "/rclone")} ${quote(id)}`;
const rawStatus = async (id) => JSON.parse(await helper(c, workerCmd("status", id)));
const launches = (pred = () => true) =>
  readFileSync(LOG, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((e) => e.mode === "launch" && pred(e));
async function poll(fn, ms = 600000, every = 500) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(every);
  }
  throw Error("poll timeout");
}
function compare(srcM, dstM, label) {
  const diffs = [];
  for (const [k, v] of Object.entries(srcM)) {
    const d = dstM?.[k];
    if (!d || d.type !== v.type || d.sha256 !== v.sha256) diffs.push({ label, path: k, src: v, dst: d });
  }
  return diffs;
}
async function scenario(n, name, fn) {
  if (!want(n)) return;
  console.log(`\n=== S${n} ${name}`);
  const start = Date.now();
  try {
    const r = await fn();
    results.scenarios[n] = { name, pass: true, ms: Date.now() - start, ...r };
    console.log(`S${n} PASS`, JSON.stringify(r));
  } catch (e) {
    results.scenarios[n] = { name, pass: false, ms: Date.now() - start, error: e.stack };
    console.log(`S${n} FAIL`, e.stack);
  }
  save("summary.json", results);
}

// ---------------- fixtures ----------------
const S = `${R}/src`;
const F1 = `${S}/# 图片 with spaces 'quote'.bin`;
const DIR = `${S}/目录 dir`;
const CLASH = `${S}/clash.txt`;
const LARGE = `${R}/src-large/large 大文件.bin`;
const LARGE_SIZE = Number(process.env.A2_LARGE_MIB || 1024) * 1024 * 1024;
const FIXTURE = `
import os,sys,json
spec=json.loads(sys.argv[1])
for d in spec['dirs']: os.makedirs(d, exist_ok=True)
for p,size in spec['files']:
  with open(p,'xb') as f:
    while size>0:
      n=min(size,8<<20); f.write(os.urandom(n)); size-=n
print('ok')`;
if (!existsSync(path.dirname(E) + "/fixtures-before.json")) {
  const exists = await sh(`test -e ${quote(R)} && echo yes || echo no`);
  if (exists.trim() === "yes" && !process.env.A2_TS) throw Error("remote dir already exists: " + R);
  const t0 = Date.now();
  await py(
    FIXTURE,
    JSON.stringify({
      dirs: [S, `${DIR}/empty sub`, `${DIR}/nested/深 层`, `${R}/src-large`, `${R}/pre-existing`],
      files: [
        [F1, 1 << 20],
        [`${DIR}/a.txt`, 65536],
        [`${DIR}/nested/b b#.bin`, 200000],
        [`${DIR}/nested/深 层/c"q".dat`, 777],
        [CLASH, 4096],
        [`${R}/pre-existing/clash.txt`, 4096],
        [LARGE, LARGE_SIZE],
      ],
    }),
  );
  const before = { src: await manifest(S), large: await manifest(LARGE), preExistingClash: await manifest(`${R}/pre-existing/clash.txt`), createdMs: Date.now() - t0 };
  writeFileSync(path.dirname(E) + "/fixtures-before.json", JSON.stringify(before, null, 2));
}
const before = JSON.parse(readFileSync(path.dirname(E) + "/fixtures-before.json", "utf8"));
await sh(`mkdir -p ${quote(RUN)}`);
const LEGACY = "validation-1793800599925";
const legacyHash = () => sh(`cd ${quote(RT + "/jobs")} && sha256sum ${LEGACY}.json ${LEGACY}.log ${LEGACY}.status.json review-1793801100123.json review-1793801100123.status.json && ls -la --time-style=full-iso`);
writeFileSync(E + "/jobs-before.txt", await legacyHash());

// ---------------- S7 protocol check ----------------
await scenario(7, "protocol check", async () => {
  const reply = JSON.parse(await helper(c, workerCmd("protocol", "protocol-probe")));
  assert.equal(reply.protocolVersion, 2);
  save("s7-protocol.json", reply);
  return { reply };
});

// ---------------- S1 mixed selection ----------------
await scenario(1, "mixed selection via TaskManager", async () => {
  const target = `${RUN}/s1-target`;
  await sh(`mkdir -p ${quote(target)} && cp -p ${quote(R + "/pre-existing/clash.txt")} ${quote(target + "/clash.txt")}`);
  const tm = manager(E + "/state-s1", logged(LOG, "s1"));
  await tm.init();
  const t = await submit(tm, [F1, DIR, CLASH].map((p) => ({ device: "pi", path: p })), { device: "pi", path: target });
  const t0 = Date.now();
  await tm.wait(t.id);
  const ms = Date.now() - t0;
  await tm.shutdown();
  const task = readJSON(E + "/state-s1/tasks.json").find((x) => x.id === t.id);
  const worker = await rawStatus(task.executionId);
  const dst = await manifest(target);
  const src = await manifest(S);
  save("s1-task.json", task);
  save("s1-worker-status.json", worker);
  save("s1-target-manifest.json", dst);
  const statuses = task.itemResults.map((i) => i.status);
  const fileOk = dst[path.basename(F1)]?.sha256 === before.src[path.basename(F1)].sha256;
  const dirDiffs = compare(
    Object.fromEntries(Object.entries(before.src).filter(([k]) => k.startsWith("目录 dir")).map(([k, v]) => [k, v])),
    dst,
    "dir",
  );
  const clashUnchanged = dst["clash.txt"].sha256 === before.preExistingClash["."].sha256;
  const emptyDir = dst["目录 dir/empty sub"]?.type === "dir";
  const srcUnchanged = JSON.stringify(src) === JSON.stringify(before.src);
  const n = launches((e) => e.tag === "s1").length;
  assert.equal(task.status, "failed");
  assert.deepEqual(statuses, ["completed", "completed", "failed"]);
  assert.ok(fileOk && !dirDiffs.length && clashUnchanged && emptyDir && srcUnchanged, JSON.stringify({ fileOk, dirDiffs, clashUnchanged, emptyDir, srcUnchanged }));
  assert.equal(n, 1);
  return { taskStatus: task.status, statuses, item3: task.itemResults[2], fileOk, dirDiffs: dirDiffs.length, clashUnchanged, emptyDir, srcUnchanged, launches: n, ms };
});
function readJSON(f) {
  return JSON.parse(readFileSync(f, "utf8"));
}

// Start a client in a separate process group, wait for its launch, then SIGKILL the group.
async function abruptClient(tag, target, stateDir) {
  const specFile = E + `/${tag}-spec.json`;
  writeFileSync(specFile, JSON.stringify({ sources: [{ device: "pi", path: LARGE }], destination: { device: "pi", path: target } }));
  const child = spawn(process.execPath, [import.meta.filename, "client", stateDir, specFile, LOG, tag], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (b) => appendFileSync(E + `/${tag}-child-stderr.txt`, b));
  const lines = createInterface({ input: child.stdout });
  const launched = await new Promise((resolve, reject) => {
    lines.on("line", (l) => {
      const m = JSON.parse(l);
      if (m.launched) resolve(m);
      if (m.finished) reject(Error("child finished before kill: " + m.finished));
    });
    child.on("exit", (code) => reject(Error("child exited " + code)));
  });
  const launchedAt = Date.now();
  const running = await poll(async () => {
    const s = await rawStatus(launched.executionId);
    return s.childPid && s.status === "running" ? s : terminal.includes(s.status) ? Promise.reject(Error("terminal before kill: " + s.status)) : null;
  }, 120000, 200);
  const procBefore = await proc(running.childPid);
  process.kill(-child.pid, "SIGKILL");
  const killedAt = Date.now();
  await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once("exit", r)));
  return { launched, running, procBefore, launchedAt, killedAt, childSignal: child.signalCode };
}

// ---------------- S2 client killed while running; reconcile without launch ----------------
await scenario(2, "SIGKILL client while running; reconnect reconciles", async () => {
  const target = `${RUN}/s2-target`;
  await sh(`mkdir -p ${quote(target)}`);
  const stateDir = E + "/state-s2";
  const k = await abruptClient("s2", target, stateDir);
  save("s2-before-kill.json", k);
  const persisted = readJSON(stateDir + "/tasks.json")[0];
  // On the Pi, rclone must survive the client's death.
  await sleep(1500);
  const procAfter = await proc(k.running.childPid);
  const workerAfter = await proc(k.running.pid);
  const statusAfterKill = await rawStatus(k.launched.executionId);
  save("s2-after-kill.json", { persistedStatus: persisted.status, procAfter, workerAfter, statusAfterKill });
  const survived =
    (procAfter.exists && procAfter.start === k.running.childIdentity.start) ||
    statusAfterKill.status === "completed" ||
    (statusAfterKill.childPid && statusAfterKill.childPid !== k.running.childPid);
  const tm = manager(stateDir, logged(LOG, "s2-reopen"));
  await tm.init();
  const firstObservation = { status: tm.get(k.launched.taskId).status, remoteState: tm.get(k.launched.taskId).remoteState };
  const t = await poll(() => (tm.get(k.launched.taskId).status === "completed" ? tm.get(k.launched.taskId) : null), 600000, 500);
  const reconciledAt = Date.now();
  await tm.shutdown();
  const worker = await rawStatus(k.launched.executionId);
  const dst = await manifest(target);
  const src = await manifest(LARGE);
  save("s2-task.json", t);
  save("s2-worker-status.json", worker);
  save("s2-target-manifest.json", dst);
  const hashOk = dst["large 大文件.bin"]?.sha256 === before.large["."].sha256 && src["."].sha256 === before.large["."].sha256;
  const n = launches((e) => e.tag.startsWith("s2")).length;
  const durationS = worker.endedAt - worker.startedAt;
  assert.ok(survived, "rclone did not survive client kill");
  assert.equal(t.status, "completed");
  assert.equal(t.itemResults[0].status, "completed");
  assert.ok(hashOk);
  assert.equal(n, 1);
  return {
    persistedAtKill: persisted.status,
    procBeforeStart: k.procBefore.start,
    childIdentityStart: k.running.childIdentity.start,
    procAfterKill: procAfter,
    firstObservation,
    finalStatus: t.status,
    hashOk,
    launches: n,
    workerCopyVerifySeconds: Number(durationS.toFixed(2)),
    bytes: LARGE_SIZE,
    approxMiBps: Number((LARGE_SIZE / 1048576 / durationS).toFixed(1)),
    msKillToReconciled: reconciledAt - k.killedAt,
  };
});

// ---------------- S3 stop after reconnect ----------------
await scenario(3, "stop after reconnect", async () => {
  const target = `${RUN}/s3-target`;
  await sh(`mkdir -p ${quote(target)}`);
  const stateDir = E + "/state-s3";
  const k = await abruptClient("s3", target, stateDir);
  save("s3-before-kill.json", k);
  const tm = manager(stateDir, logged(LOG, "s3-reopen"));
  await tm.init();
  const id = k.launched.taskId;
  const observed = { status: tm.get(id).status, remoteState: tm.get(id).remoteState };
  const p = tm.stop(id);
  const during = tm.get(id).status;
  const t = await p;
  const after = structuredClone(t);
  await tm.shutdown();
  const worker = await rawStatus(k.launched.executionId);
  const childProc = await proc(k.running.childPid);
  const workerProc = await proc(k.running.pid);
  const dst = await manifest(target);
  const src = await manifest(LARGE);
  const log = readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.tag === "s3-reopen");
  const cancelReply = log.find((e) => e.mode === "cancel");
  save("s3-task.json", after);
  save("s3-worker-status.json", worker);
  save("s3-proc-after-stop.json", { childProc, workerProc });
  save("s3-target-manifest.json", dst);
  const childGone = !childProc.exists || childProc.start !== k.running.childIdentity.start;
  const workerGone = !workerProc.exists || workerProc.start !== k.running.identity.start;
  const n = launches((e) => e.tag.startsWith("s3")).length;
  assert.equal(after.status, "stopped", "status " + after.status + " (worker " + worker.status + ")");
  assert.equal(after.itemResults[0].errorCode, "STOPPED");
  assert.equal(worker.status, "stopped");
  assert.ok(childGone && workerGone);
  assert.equal(src["."].sha256, before.large["."].sha256);
  assert.equal(n, 1);
  return {
    observedOnReopen: observed,
    statusWhileCancelPending: during,
    cancelReplyStatus: JSON.parse(cancelReply.output).status,
    finalStatus: after.status,
    item: after.itemResults[0],
    identityFields: { childIdentity: k.running.childIdentity, procStartBeforeKill: k.procBefore.start, identity: k.running.identity },
    childGone,
    workerGone,
    targetAfterStop: dst,
    sourceUnchanged: true,
    launches: n,
  };
});

// ---------------- S4 concurrent replay ----------------
await scenario(4, "5 parallel launches of the same execution", async () => {
  const target = `${RUN}/s4-target`;
  await sh(`mkdir -p ${quote(target)}`);
  const id = `a2v2-replay-${Date.now()}`;
  const spec = { id, kind: "selected-copy", protocolVersion: 2, sources: [F1, DIR].map((p) => ({ device: "pi", path: p })), destination: { device: "pi", path: target } };
  const tp = logged(LOG, "s4");
  const replies = await Promise.allSettled(Array.from({ length: 5 }, () => tp(c, workerCmd("launch", id), { input: JSON.stringify(spec) })));
  const parsed = replies.map((r) => (r.status === "fulfilled" ? JSON.parse(r.value) : { error: r.reason.message }));
  const final = await poll(async () => {
    const s = await rawStatus(id);
    return terminal.includes(s.status) ? s : null;
  });
  const replay = JSON.parse(await tp(c, workerCmd("launch", id), { input: JSON.stringify(spec) }));
  let conflict;
  try {
    await tp(c, workerCmd("launch", id), { input: JSON.stringify({ ...spec, destination: { device: "pi", path: RUN } }) });
    conflict = "accepted";
  } catch (e) {
    conflict = /EXECUTION_ID_CONFLICT/.test(e.message) ? "EXECUTION_ID_CONFLICT" : e.message;
  }
  const files = await sh(`ls -1 ${quote(RT + "/jobs")} | grep -F ${quote(id)}`);
  const dst = await manifest(target);
  const diffs = compare(before.src, dst, "s4").filter((d) => !d.path.startsWith("clash"));
  save("s4-replies.json", { parsed, final, replay, conflict, files });
  save("s4-target-manifest.json", dst);
  const pids = new Set(parsed.map((p) => p.pid));
  assert.equal(pids.size, 1);
  assert.equal(final.status, "completed");
  assert.equal(replay.pid, parsed[0].pid);
  assert.equal(replay.status, "completed");
  assert.equal(diffs.length, 0);
  assert.equal(conflict, "EXECUTION_ID_CONFLICT");
  return { pids: [...pids], replyStatuses: parsed.map((p) => p.status), final: final.status, replayStatus: replay.status, conflict, hashDiffs: diffs.length, jobFiles: files.trim().split("\n") };
});

// ---------------- S5 absent tombstone ----------------
await scenario(5, "absent tombstone seals execution id", async () => {
  const target = `${RUN}/s5-target`;
  await sh(`mkdir -p ${quote(target)}`);
  const id = `a2v2-absent-${Date.now()}`;
  const tp = logged(LOG, "s5");
  const viaAdapter = await remoteStatus(c, { kind: "selected-copy", protocolVersion: 2, executionId: id, connection: c }, { transport: tp });
  const raw = await rawStatus(id);
  const launch = JSON.parse(
    await tp(c, workerCmd("launch", id), {
      input: JSON.stringify({ id, kind: "selected-copy", protocolVersion: 2, sources: [{ device: "pi", path: F1 }], destination: { device: "pi", path: target } }),
    }),
  );
  await sleep(3000);
  const dst = await manifest(target);
  const after = await rawStatus(id);
  save("s5.json", { viaAdapter, raw, launch, after, dst });
  assert.equal(viaAdapter.status, "interrupted");
  assert.equal(viaAdapter.errorCode, "EXECUTION_ABSENT");
  assert.equal(raw.status, "absent");
  assert.equal(launch.status, "absent");
  assert.equal(after.status, "absent");
  assert.deepEqual(dst, {});
  return { adapter: viaAdapter, launchReply: launch.status, targetEntries: Object.keys(dst).length };
});

// ---------------- S6 legacy compatibility ----------------
await scenario(6, "legacy job reconciliation", async () => {
  const legacyTask = {
    id: LEGACY,
    kind: "transfer",
    source: { device: "pi", path: `/srv/pi5-data/private/dockyard-validation/${LEGACY}/upload` },
    destination: { device: "pi", path: `/srv/pi5-data/private/dockyard-validation/${LEGACY}/internal-copy` },
    connection: { ...c },
    status: "running",
  };
  const tp = logged(LOG, "s6");
  const direct = await remoteStatus(c, legacyTask, { transport: tp });
  const dir = E + "/state-s6";
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + "/tasks.json", JSON.stringify([legacyTask]));
  let executed = 0;
  const tm = new TaskManager(dir, async () => executed++, {
    reconcile: (t) => remoteStatus(t.connection, t, { transport: tp }),
    cancel: (t) => remoteCancel(t.connection, t, { transport: tp }),
  });
  await tm.init();
  const t = structuredClone(tm.get(LEGACY));
  await tm.shutdown();
  const jobsAfter = await legacyHash();
  save("s6.json", { direct, task: t, executed });
  writeFileSync(E + "/jobs-after.txt", jobsAfter);
  const n = launches((e) => e.tag === "s6").length;
  const keep = (s) => s.split("\n").filter((l) => /^[0-9a-f]{64} /.test(l)).join("\n");
  const unchanged = keep(jobsAfter) === keep(readFileSync(E + "/jobs-before.txt", "utf8"));
  assert.equal(direct.status, "completed");
  assert.equal(t.status, "completed");
  assert.equal(executed, 0);
  assert.equal(n, 0);
  assert.ok(unchanged, "legacy job files changed");
  return { direct: direct.status, managerStatus: t.status, executionOwner: t.executionOwner, launches: n, executeCalls: executed, legacyHashesUnchanged: unchanged };
});

const srcAfter = await manifest(S);
const largeAfter = await manifest(LARGE);
results.fixturesUnchanged = JSON.stringify(srcAfter) === JSON.stringify(before.src) && largeAfter["."].sha256 === before.large["."].sha256;
save("fixtures-after.json", { src: srcAfter, large: largeAfter });
results.totalLaunchesThisRun = launches().length;
save("summary.json", results);
console.log("\nSUMMARY", JSON.stringify(Object.fromEntries(Object.entries(results.scenarios).map(([k, v]) => [k, v.pass])), null, 0), "fixturesUnchanged=" + results.fixturesUnchanged);
console.log("evidence:", E, "remote:", R);
