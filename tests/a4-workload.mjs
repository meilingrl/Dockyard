// A4 workload and failure-recovery acceptance. Manual; NOT part of `npm test`.
//
//   node tests/a4-workload.mjs --local [--scale full|tiny] [--work work/a4-<ts>] [--only s1,s4]
//   node tests/a4-workload.mjs --pi    [--work work/a4-<ts>] [--only p1,p5] [--preflight-only]
//
// --tag <name> keeps a re-run in an existing work dir apart from earlier
// evidence: evidence/<mode>-<name>.json, manifests/<name>-*, logs/server-<name>-*,
// state-*-<name>/ and <name>-s8*-full.dmg. --preflight-only (with --pi) stops
// after the single ssh check and never touches the Pi.
//
// Everything is written under work/a4-<ts>/ (gitignored): src/ (generated
// fixtures, reused by --pi), out/ (copy targets, deleted after each scenario's
// evidence is recorded), manifests/, logs/, state-*/ (isolated Dockyard state),
// evidence/<mode>.json. --pi stores remote fixtures only under
// /srv/pi5-data/private/dockyard-validation/a4-<ts>/ and never deletes there.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { Worker } from "node:worker_threads";
import { binary, environment, endpoint, quote, run } from "../src/engine.js";

const exec = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KiB = 1024,
  MiB = 1024 ** 2,
  GiB = 1024 ** 3;
const repo = path.resolve(import.meta.dirname, "..");
const rclone = binary("rclone");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : d;
};
const mode = flag("--pi") ? "pi" : flag("--local") ? "local" : null;
if (!mode) {
  console.error("usage: node tests/a4-workload.mjs --local|--pi [--scale full|tiny] [--work dir] [--only ids]");
  process.exit(64);
}
const only = opt("--only") ? new Set(opt("--only").split(",")) : null;
const want = (id) => !only || only.has(id);
const tag = opt("--tag");
if (tag !== undefined && !/^[A-Za-z0-9_.-]+$/.test(tag)) throw Error("bad --tag: " + tag);
const tagged = (name, sep = "-") => (tag ? tag + sep + name : name);
const taggedSuffix = (name) => (tag ? name + "-" + tag : name);
const stamp = () => {
  const d = new Date(),
    p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
let W = opt("--work");
if (!W && mode === "pi") {
  const base = path.join(repo, "work");
  const cands = fs
    .readdirSync(base)
    .filter((n) => n.startsWith("a4-") && fs.existsSync(path.join(base, n, "fixtures.json")))
    .sort();
  if (cands.length) W = path.join(base, cands.at(-1));
}
W = path.resolve(W || path.join(repo, "work", "a4-" + stamp()));
if (!W.startsWith(path.join(repo, "work") + path.sep) || !path.basename(W).startsWith("a4-"))
  throw Error("work dir must be work/a4-*: " + W);
const SRC = path.join(W, "src"),
  OUT = path.join(W, "out"),
  MAN = path.join(W, "manifests"),
  LOGS = path.join(W, "logs"),
  EVD = path.join(W, "evidence");
for (const d of [SRC, OUT, MAN, LOGS, EVD]) fs.mkdirSync(d, { recursive: true });
const evidenceFile = path.join(EVD, taggedSuffix(mode) + ".json");
const evidence = {
  mode,
  tag,
  work: W,
  startedAt: new Date().toISOString(),
  machine: {
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model,
    memGiB: +(os.totalmem() / GiB).toFixed(1),
    node: process.version,
  },
  scenarios: {},
};
const saveEvidence = () => fs.writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------------------------------------------------------- fixtures
const pad = (n) => String(n).padStart(2, "0");
const SPECS = {
  full: {
    large: [
      ["巨型 4GiB 文件.bin", 4 * GiB],
      ...[1, 2, 3].map((i) => [`GiB 组/1GiB 文件 ${i}.bin`, GiB]),
      ...Array.from({ length: 30 }, (_, i) => [`百兆 #组/百兆 'q' ${pad(i + 1)}.bin`, 100 * MiB]),
    ],
    small: { fanout: [10, 5, 4, 2], perLeaf: 25 },
  },
  tiny: {
    large: [
      ["巨型 4GiB 文件.bin", 40 * MiB],
      ...[1, 2, 3].map((i) => [`GiB 组/1GiB 文件 ${i}.bin`, 10 * MiB]),
      ...Array.from({ length: 30 }, (_, i) => [`百兆 #组/百兆 'q' ${pad(i + 1)}.bin`, 1 * MiB]),
    ],
    small: { fanout: [2, 2, 2, 2], perLeaf: 19 },
  },
};
const hundred = (i) => path.join(SRC, "large", `百兆 #组/百兆 'q' ${pad(i)}.bin`);
const gibDir = () => path.join(SRC, "large", "GiB 组");

function writeRandomFile(file, size) {
  const code = `
const { workerData, parentPort } = require("node:worker_threads");
const fs = require("node:fs"), crypto = require("node:crypto");
const { file, size } = workerData;
const fd = fs.openSync(file, "wx");
const buf = Buffer.allocUnsafe(8 * 1024 * 1024);
let left = size;
while (left > 0) {
  const n = Math.min(left, buf.length);
  crypto.randomFillSync(buf, 0, n);
  let off = 0;
  while (off < n) off += fs.writeSync(fd, buf, off, n - off);
  left -= n;
}
fs.fsyncSync(fd); fs.closeSync(fd); parentPort.postMessage("ok");`;
  return new Promise((resolve, reject) => {
    const w = new Worker(code, { eval: true, workerData: { file, size } });
    w.once("message", resolve);
    w.once("error", reject);
  });
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}
async function ensureFixtures(scale) {
  const marker = path.join(W, "fixtures.json");
  if (fs.existsSync(marker)) {
    const f = JSON.parse(fs.readFileSync(marker, "utf8"));
    log("reusing fixtures", f.scale);
    return f;
  }
  const spec = SPECS[scale];
  if (!spec) throw Error("unknown scale " + scale);
  await fsp.rm(SRC, { recursive: true, force: true });
  fs.mkdirSync(SRC, { recursive: true });
  const t0 = Date.now();
  const large = path.join(SRC, "large");
  for (const [rel] of spec.large) fs.mkdirSync(path.dirname(path.join(large, rel)), { recursive: true });
  await pool(spec.large, 4, async ([rel, size]) => {
    const tmp = path.join(large, rel) + ".gen";
    await writeRandomFile(tmp, size);
    fs.renameSync(tmp, path.join(large, rel));
  });
  const tLarge = Date.now();
  const small = path.join(SRC, "small");
  const names = ["层1 #", "L2 '", "三级 ", 'd4 "'];
  let n = 0;
  const fileName = (k) =>
    [`f${k} 空格 #1.dat`, `引号'${k}".bin`, `ñ-é-${k}.txt`, `文件${k}.dat`][k % 4];
  const build = (dir, depth) => {
    if (depth === spec.small.fanout.length) {
      fs.mkdirSync(dir, { recursive: true });
      for (let j = 0; j < spec.small.perLeaf; j++, n++) {
        const size = Math.round(Math.exp(Math.log(KiB) + Math.random() * Math.log(256)));
        fs.writeFileSync(path.join(dir, fileName(n)), crypto.randomBytes(size));
      }
      return;
    }
    for (let i = 0; i < spec.small.fanout[depth]; i++) {
      const sub = path.join(dir, names[depth] + i + (depth === 3 ? '"' : depth === 1 ? "'" : ""));
      build(sub, depth + 1);
      if (depth === 0) fs.mkdirSync(path.join(sub, `空目录 ${i}`, "嵌套 空"), { recursive: true });
    }
  };
  build(small, 0);
  fs.mkdirSync(path.join(small, "完全空 目录"), { recursive: true });
  const tSmall = Date.now();
  const mLarge = await manifest(large),
    mSmall = await manifest(small);
  const f = {
    scale,
    createdAt: new Date().toISOString(),
    generateLargeMs: tLarge - t0,
    generateSmallMs: tSmall - tLarge,
    large: saveManifest("src-large-initial", mLarge),
    small: saveManifest("src-small-initial", mSmall),
    note: "crypto.randomFillSync real bytes written and fsynced; no sparse files",
  };
  fs.writeFileSync(marker, JSON.stringify(f, null, 2));
  return f;
}

// ---------------------------------------------------------------- manifests
async function sha256(file) {
  const h = crypto.createHash("sha256");
  for await (const b of fs.createReadStream(file, { highWaterMark: 4 * MiB })) h.update(b);
  return h.digest("hex");
}
async function manifest(root, { hash = true } = {}) {
  const entries = [];
  const walk = async (dir, rel) => {
    for (const n of (await fsp.readdir(dir)).sort()) {
      const abs = path.join(dir, n),
        r = rel ? rel + "/" + n : n;
      const s = await fsp.lstat(abs);
      const e = { path: r, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, mode: s.mode & 0o777 };
      if (s.isDirectory()) {
        entries.push({ ...e, type: "dir" });
        await walk(abs, r);
      } else if (s.isFile()) entries.push({ ...e, type: "file", size: s.size, abs });
      else entries.push({ ...e, type: "other" });
    }
  };
  const t0 = Date.now();
  await walk(root, "");
  const files = entries.filter((e) => e.type === "file");
  if (hash) await pool(files, 6, async (e) => (e.sha256 = await sha256(e.abs)));
  for (const e of files) delete e.abs;
  return {
    root,
    at: new Date().toISOString(),
    hashMs: Date.now() - t0,
    files: files.length,
    dirs: entries.filter((e) => e.type === "dir").length,
    emptyDirs: entries.filter(
      (e) => e.type === "dir" && !entries.some((x) => x.path.startsWith(e.path + "/")),
    ).length,
    bytes: files.reduce((a, e) => a + e.size, 0),
    entries,
  };
}
function saveManifest(label, m) {
  const file = path.join(MAN, tagged(label) + ".json");
  fs.writeFileSync(file, JSON.stringify(m));
  return { file, root: m.root, files: m.files, dirs: m.dirs, emptyDirs: m.emptyDirs, bytes: m.bytes, hashMs: m.hashMs };
}
async function snap(label, root) {
  return { m: (await exists(root)) ? await manifest(root) : null, label, root };
}
const keep = (m, label) => (m ? saveManifest(label, m) : { root: null, missing: true });
// Content equality of src tree inside dst tree; extra = dst-only paths (e.g. leftovers).
function compare(src, dst) {
  const d = new Map((dst?.entries || []).map((e) => [e.path, e]));
  const s = new Set(src.entries.map((e) => e.path));
  const r = { missing: [], differ: [], typeMismatch: [], extra: [] };
  for (const e of src.entries) {
    const o = d.get(e.path);
    if (!o) r.missing.push(e.path);
    else if (o.type !== e.type) r.typeMismatch.push(e.path);
    else if (e.type === "file" && (o.size !== e.size || o.sha256 !== e.sha256)) r.differ.push(e.path);
  }
  for (const p of d.keys()) if (!s.has(p)) r.extra.push(p);
  const out = { equal: !r.missing.length && !r.differ.length && !r.typeMismatch.length };
  for (const k of Object.keys(r)) out[k] = { count: r[k].length, sample: r[k].slice(0, 20) };
  return out;
}
// Same paths, same inode, mtime, ctime and hash: nothing was rewritten or touched.
function unchanged(before, after) {
  const a = new Map((after?.entries || []).map((e) => [e.path, e]));
  const changed = [],
    removed = [];
  for (const e of before?.entries || []) {
    const o = a.get(e.path);
    if (!o) removed.push(e.path);
    else if (o.ino !== e.ino || o.mtimeMs !== e.mtimeMs || o.ctimeMs !== e.ctimeMs || o.sha256 !== e.sha256 || o.mode !== e.mode)
      changed.push({ path: e.path, before: pick(e), after: pick(o) });
  }
  const b = new Set((before?.entries || []).map((e) => e.path));
  const added = [...a.keys()].filter((p) => !b.has(p));
  return { identical: !changed.length && !removed.length && !added.length, changed: changed.slice(0, 20), changedCount: changed.length, removed: removed.slice(0, 20), removedCount: removed.length, added: added.slice(0, 20), addedCount: added.length };
}
const pick = (e) => ({ ino: e.ino, mtimeMs: e.mtimeMs, ctimeMs: e.ctimeMs, size: e.size, sha256: e.sha256, mode: e.mode });
const exists = (p) => fsp.lstat(p).then(() => true, () => false);
async function rmOut(p) {
  const abs = path.resolve(p);
  if (!abs.startsWith(OUT + path.sep)) throw Error("refusing to delete outside out/: " + abs);
  await exec("chmod", ["-R", "u+rwx", abs]).catch(() => {});
  await fsp.rm(abs, { recursive: true, force: true });
}
async function freeBytes(p) {
  const { stdout } = await exec("df", ["-k", p]);
  return Number(stdout.trim().split("\n").at(-1).split(/\s+/)[3]) * KiB;
}

// ---------------------------------------------------------------- processes
async function psSnapshot() {
  const { stdout } = await exec("ps", ["-A", "-o", "pid=,ppid=,pgid=,pcpu=,rss=,time=,command="], { maxBuffer: 32 * MiB });
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/);
      if (!m) return null;
      const t = m[6].split(/[-:]/).map(Number);
      let cpuSec = 0;
      for (const x of t) cpuSec = cpuSec * 60 + x; // [dd-][hh:]mm:ss.ss (days rare)
      return { pid: +m[1], ppid: +m[2], pgid: +m[3], pcpu: +m[4], rssKiB: +m[5], cpuSec, command: m[7] };
    })
    .filter(Boolean);
}
const kind = (p) =>
  /\brclone\b/.test(p.command)
    ? "rclone:" + (p.command.match(/rclone\S*\s+(\w+)/)?.[1] || "?")
    : /^\S*ssh\b/.test(p.command)
      ? "ssh"
      : /node/.test(p.command)
        ? "node"
        : "other";
async function groupProcs(pgid) {
  return (await psSnapshot()).filter((p) => p.pgid === pgid);
}
async function rcloneMentioning(text) {
  return (await psSnapshot()).filter((p) => /rclone/.test(p.command) && p.command.includes(text));
}
const pct = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)].toFixed(1);
};

// Samples CPU (delta of cumulative CPU time) and RSS of a process group every
// second, plus HTTP latency of GET /api/tasks and GET /api/files.
function startSampler({ pgid, srv, filesDir, label }) {
  const samples = [],
    last = new Map(),
    maxCpu = new Map();
  let stopped = false;
  const timed = async (fn) => {
    const t0 = performance.now();
    try {
      await fn();
      return { ms: performance.now() - t0, ok: true };
    } catch (e) {
      return { ms: performance.now() - t0, ok: false, error: e.message };
    }
  };
  const loop = (async () => {
    while (!stopped) {
      const start = Date.now();
      const [procs, tasksLat, filesLat] = await Promise.all([
        groupProcs(pgid),
        srv ? timed(() => srv.api("GET", "/api/tasks", undefined, true)) : null,
        srv && filesDir
          ? timed(() => srv.api("GET", "/api/files?device=local&path=" + encodeURIComponent(filesDir), undefined, true))
          : null,
      ]);
      const now = Date.now();
      const by = {};
      for (const p of procs) {
        const prev = last.get(p.pid);
        const cpu = prev ? Math.max(0, ((p.cpuSec - prev.cpuSec) / ((now - prev.at) / 1000)) * 100) : p.pcpu;
        last.set(p.pid, { cpuSec: p.cpuSec, at: now });
        const k = kind(p);
        maxCpu.set(p.pid, { k, cpuSec: Math.max(maxCpu.get(p.pid)?.cpuSec || 0, p.cpuSec) });
        const g = (by[k] ||= { n: 0, cpu: 0, rssMiB: 0 });
        g.n++;
        g.cpu += cpu;
        g.rssMiB += p.rssKiB / 1024;
      }
      const total = Object.values(by).reduce((a, g) => ({ cpu: a.cpu + g.cpu, rssMiB: a.rssMiB + g.rssMiB }), { cpu: 0, rssMiB: 0 });
      samples.push({ t: now, by, total, tasksMs: tasksLat?.ms, tasksOk: tasksLat?.ok, filesMs: filesLat?.ms, filesOk: filesLat?.ok });
      await sleep(Math.max(0, 1000 - (Date.now() - start)));
    }
  })();
  return {
    async stop() {
      stopped = true;
      await loop;
      const series = (f) => samples.map(f).filter((x) => typeof x === "number");
      const lat = (k) => {
        const a = series((s) => s[k]);
        return { n: a.length, p50: pct(a, 0.5), p95: pct(a, 0.95), max: a.length ? +Math.max(...a).toFixed(1) : null };
      };
      const kinds = [...new Set(samples.flatMap((s) => Object.keys(s.by)))];
      const peaks = {};
      for (const k of kinds) {
        const cpu = series((s) => s.by[k]?.cpu),
          rss = series((s) => s.by[k]?.rssMiB);
        peaks[k] = {
          cpuPeakPct: +Math.max(...cpu).toFixed(0),
          cpuP50Pct: pct(cpu, 0.5),
          rssPeakMiB: +Math.max(...rss).toFixed(0),
          cpuSecondsTotal: +[...maxCpu.values()].filter((v) => v.k === k).reduce((a, v) => a + v.cpuSec, 0).toFixed(1),
        };
      }
      const file = path.join(EVD, `samples-${label}.json`);
      fs.writeFileSync(file, JSON.stringify(samples));
      return {
        samplesFile: file,
        samples: samples.length,
        tasksLatencyMs: lat("tasksMs"),
        filesLatencyMs: lat("filesMs"),
        failedRequests: samples.filter((s) => s.tasksOk === false || s.filesOk === false).length,
        totalCpuPeakPct: +Math.max(0, ...series((s) => s.total.cpu)).toFixed(0),
        totalRssPeakMiB: +Math.max(0, ...series((s) => s.total.rssMiB)).toFixed(0),
        byProcess: peaks,
      };
    },
  };
}

// ---------------------------------------------------------------- Dockyard server child
const children = new Set();
async function startServer(stateDir, { env = {}, label }) {
  fs.mkdirSync(stateDir, { recursive: true });
  const logFile = path.join(LOGS, `server-${tagged(label)}.log`);
  const out = fs.openSync(logFile, "a");
  const child = spawn(process.execPath, [path.join(repo, "src", "server.js")], {
    cwd: repo,
    env: { ...process.env, ...env, DOCKYARD_DATA: stateDir, PORT: "0" },
    detached: true, // own process group: rclone children share pgid = child.pid
    stdio: ["ignore", "pipe", out],
  });
  children.add(child);
  child.on("exit", () => children.delete(child));
  const url = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(Error("server start timeout")), 30000);
    child.stdout.on("data", (b) => {
      fs.appendFileSync(logFile, b);
      buf += b;
      const m = buf.match(/Dockyard (http:\/\/127\.0\.0\.1:\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.once("exit", (code) => reject(Error("server exited " + code)));
  });
  const html = await (await fetch(url + "/")).text();
  const token = html.match(/name="session-token" content="([0-9a-f]+)"/)[1];
  const api = async (method, p, body, raw) => {
    const r = await fetch(url + p, {
      method,
      headers: { "x-dockyard-token": token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json();
    if (raw && !r.ok) throw Error(j.error || r.status);
    return { status: r.status, body: j };
  };
  return {
    child,
    pid: child.pid,
    url,
    api,
    label,
    async stop() {
      if (child.exitCode !== null || child.signalCode) return;
      const done = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([done, sleep(20000)]);
      if (child.exitCode === null && !child.signalCode) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
        await done;
      }
    },
    async killGroup() {
      const done = new Promise((r) => child.once("exit", r));
      process.kill(-child.pid, "SIGKILL");
      await done;
    },
  };
}
const FINAL_LOCAL = new Set(["completed", "failed", "stopped", "interrupted", "awaiting-reconciliation"]);
const FINAL_REMOTE = new Set(["completed", "failed", "stopped", "interrupted"]);
async function waitTask(srv, id, { finals = FINAL_LOCAL, interval = 250, timeoutMs = 6 * 3600e3, onTick } = {}) {
  const timeline = [],
    t0 = Date.now();
  let key;
  for (;;) {
    const t = (await srv.api("GET", "/api/tasks")).body.find((x) => x.id === id);
    if (!t) throw Error("task vanished " + id);
    const k = [t.status, t.progress?.phase, t.progress?.item, t.remoteState].join("|");
    if (k !== key) {
      key = k;
      timeline.push({ at: Date.now(), status: t.status, phase: t.progress?.phase, item: t.progress?.item, remoteState: t.remoteState });
    }
    if (onTick && (await onTick(t))) return { task: t, timeline, cut: true };
    if (finals.has(t.status)) return { task: t, timeline };
    if (Date.now() - t0 > timeoutMs) throw Error("timeout waiting task " + id);
    await sleep(interval);
  }
}
// Sum observed wall time per phase while running (±poll interval).
function phases(timeline) {
  const r = { copyingMs: 0, verifyingMs: 0, otherRunningMs: 0, queuedMs: 0 };
  for (let i = 0; i < timeline.length - 1; i++) {
    const a = timeline[i],
      d = timeline[i + 1].at - a.at;
    if (a.status === "queued") r.queuedMs += d;
    else if (a.phase === "verifying") r.verifyingMs += d;
    else if (a.phase === "copying") r.copyingMs += d;
    else r.otherRunningMs += d;
  }
  return r;
}
const slim = (t) => ({
  id: t.id,
  status: t.status,
  error: t.error,
  errorCode: t.errorCode,
  attempts: t.attempts,
  executionOwner: t.executionOwner,
  executionId: t.executionId,
  remoteState: t.remoteState,
  startedAt: t.startedAt,
  endedAt: t.endedAt,
  progress: t.progress,
  itemResults: t.itemResults?.map(({ index, status, error, errorCode, target }) => ({ index, status, error: error?.slice(0, 300), errorCode, target: target?.path })),
  attemptHistory: t.attemptHistory?.map((h) => ({ status: h.status, error: h.error?.slice(0, 300), startedAt: h.startedAt, endedAt: h.endedAt })),
  lastLogs: t.logs?.slice(-5).map((l) => l.slice(0, 300)),
});
const L = (p) => ({ device: "local", path: p });
const P = (p) => ({ device: "pi", path: p });
async function paste(srv, sources, destination, requestId) {
  const r = await srv.api("POST", "/api/paste", { sources, destination, requestId });
  if (r.status !== 201) throw Object.assign(Error("paste rejected: " + r.body.error), { response: r });
  return r.body;
}
// --pi sets this to a factory that samples Pi-side /proc via one streaming ssh.
let remoteSampler = null;
let connectionLost = null;
async function dockyardCopy(srv, label, sources, destination, { sample, filesDir, finals, onTick } = {}) {
  const sampler = sample ? startSampler({ pgid: srv.pid, srv, filesDir, label }) : null;
  const rs = sample && remoteSampler ? remoteSampler(label) : null;
  const t0 = Date.now();
  const t = await paste(srv, sources, destination);
  const w = await waitTask(srv, t.id, { finals, onTick });
  const res = {
    task: slim(w.task),
    wallMs: Date.now() - t0,
    serverRunMs: w.task.endedAt && w.task.startedAt ? Date.parse(w.task.endedAt) - Date.parse(w.task.startedAt) : null,
    phases: phases([...w.timeline, { at: Date.now() }]),
    timeline: w.timeline.map((x) => ({ ...x, at: x.at - t0 })),
    cut: w.cut,
  };
  if (sampler) res.resources = await sampler.stop();
  if (rs) res.piResources = await rs.stop();
  return res;
}
const copyArgs = (directory) => [
  "--ignore-existing", "--links", ...(directory ? ["--create-empty-src-dirs"] : []),
  "--transfers", "2", "--checkers", "4", "--retries", "2",
  "--stats", "1s", "--stats-log-level", "NOTICE", "--use-json-log",
];
const checkArgs = ["--one-way", "--download", "--links", "--checkers", "2"];
// Direct rclone with the same flags Dockyard's copySelection uses (directory item).
async function rcloneBaseline(label, src, dst, { env = process.env } = {}) {
  const runOne = (args) =>
    new Promise((resolve, reject) => {
      const logFile = path.join(LOGS, `rclone-${label}-${args[0]}.log`);
      const fd = fs.openSync(logFile, "a");
      const c = spawn(rclone, args, { env, detached: true, stdio: ["ignore", fd, fd] });
      children.add(c);
      const sampler = startSampler({ pgid: c.pid, label: `${label}-${args[0]}` });
      const rs = remoteSampler ? remoteSampler(`${label}-${args[0]}`) : null;
      const t0 = Date.now();
      c.on("exit", async (code) => {
        children.delete(c);
        const ms = Date.now() - t0;
        const resources = await sampler.stop();
        const piResources = rs ? await rs.stop() : undefined;
        code === 0 ? resolve({ ms, resources, piResources, logFile }) : reject(Error(`rclone ${args[0]} exit ${code}, see ${logFile}`));
      });
    });
  const copy = await runOne(["copy", src, dst, ...copyArgs(true)]);
  const check = await runOne(["check", src, dst, ...checkArgs]);
  return { copyMs: copy.ms, checkMs: check.ms, totalMs: copy.ms + check.ms, copyResources: copy.resources, checkResources: check.resources, copyPiResources: copy.piResources, checkPiResources: check.piResources };
}
const rate = (bytes, ms) => (ms ? +((bytes / MiB) / (ms / 1000)).toFixed(1) : null);

async function scenario(id, title, fn) {
  if (!want(id)) return;
  if (connectionLost) {
    evidence.scenarios[id] = { title, skipped: "ssh connection lost: " + connectionLost.slice(0, 200) };
    saveEvidence();
    log("skip", id, "(connection lost)");
    return;
  }
  log("==>", id, title);
  const s = (evidence.scenarios[id] = { title, startedAt: new Date().toISOString() });
  saveEvidence();
  try {
    Object.assign(s, await fn(s));
  } catch (e) {
    s.pass = false;
    s.error = e.stack || String(e);
    if (e.response) s.response = e.response;
    log("!!", id, e.message);
  }
  s.endedAt = new Date().toISOString();
  log("<==", id, s.pass ? "PASS" : "FAIL/NOTE", s.verdict || "");
  saveEvidence();
}
async function leftovers() {
  const ours = (await psSnapshot()).filter((p) => p.command.includes(W));
  return ours.map((p) => ({ pid: p.pid, command: p.command.slice(0, 200) }));
}

// ======================================================================== LOCAL
async function local() {
  const fixtures = await ensureFixtures(opt("--scale", "full"));
  evidence.fixtures = fixtures;
  evidence.rclone = (await run(rclone, ["version"])).split("\n")[0];
  const largeBytes = fixtures.large.bytes,
    smallBytes = fixtures.small.bytes;
  const srcLarge = path.join(SRC, "large"),
    srcSmall = path.join(SRC, "small");
  const loadSrc = (k) => JSON.parse(fs.readFileSync(fixtures[k].file, "utf8"));
  const mLarge = loadSrc("large"),
    mSmall = loadSrc("small");
  const probeDir = path.join(srcSmall, "完全空 目录");
  const filesDir = path.join(srcSmall, "层1 #0"); // small dir for GET /api/files latency
  const checkSources = async (label) => {
    const a = await manifest(srcLarge),
      b = await manifest(srcSmall);
    return {
      large: { manifest: saveManifest(`src-large-after-${label}`, a), unchanged: unchanged(mLarge, a).identical },
      small: { manifest: saveManifest(`src-small-after-${label}`, b), unchanged: unchanged(mSmall, b).identical },
    };
  };
  // Product default: rclone 1.75 local backend clones (APFS reflink) same-volume copies.
  // "bytes" server forces real byte copies via the rclone env option for throughput evidence.
  const NOCLONE = { RCLONE_LOCAL_NO_CLONE: "true" };
  let srvClone = await startServer(path.join(W, taggedSuffix("state-clone")), { label: "clone" });
  let srvBytes = await startServer(path.join(W, taggedSuffix("state-bytes")), { env: NOCLONE, label: "bytes" });
  void probeDir;

  await scenario("s1", "本机目录→目录复制（大文件集/小文件集），含资源与响应采样（s9）", async () => {
    const r = {};
    const dB = path.join(OUT, "s1-bytes"),
      dC = path.join(OUT, "s1-clone");
    await fsp.mkdir(dB, { recursive: true });
    await fsp.mkdir(dC, { recursive: true });
    r.bytesLarge = await dockyardCopy(srvBytes, "s1-bytes-large", [L(srcLarge)], L(dB), { sample: true, filesDir });
    r.bytesSmall = await dockyardCopy(srvBytes, "s1-bytes-small", [L(srcSmall)], L(dB), { sample: true, filesDir });
    r.cloneLarge = await dockyardCopy(srvClone, "s1-clone-large", [L(srcLarge)], L(dC), { sample: true, filesDir });
    r.cloneSmall = await dockyardCopy(srvClone, "s1-clone-small", [L(srcSmall)], L(dC), { sample: true, filesDir });
    const cmp = {};
    for (const [k, d] of [["bytes", dB], ["clone", dC]]) {
      const ml = await manifest(path.join(d, "large")),
        ms = await manifest(path.join(d, "small"));
      cmp[k] = {
        large: { manifest: saveManifest(`s1-${k}-large-after`, ml), compare: compare(mLarge, ml) },
        small: { manifest: saveManifest(`s1-${k}-small-after`, ms), compare: compare(mSmall, ms), emptyDirsSrc: mSmall.emptyDirs, emptyDirsDst: ms.emptyDirs },
        outerNames: fs.readdirSync(d).sort(),
      };
    }
    r.compare = cmp;
    r.sources = await checkSources("s1");
    for (const k of ["bytesLarge", "bytesSmall", "cloneLarge", "cloneSmall"]) {
      const b = k.endsWith("Large") ? largeBytes : smallBytes;
      r[k].throughputMiBs = { copy: rate(b, r[k].phases.copyingMs), verify: rate(b, r[k].phases.verifyingMs), total: rate(b, r[k].serverRunMs) };
    }
    const ok =
      ["bytesLarge", "bytesSmall", "cloneLarge", "cloneSmall"].every((k) => r[k].task.status === "completed") &&
      Object.values(cmp).every((c) => c.large.compare.equal && c.small.compare.equal && !c.large.compare.extra.count && !c.small.compare.extra.count && c.outerNames.join() === "large,small" && c.small.emptyDirsDst === c.small.emptyDirsSrc) &&
      r.sources.large.unchanged && r.sources.small.unchanged;
    return { pass: ok, ...r };
  });

  await scenario("s3", "重复复制到同一目标：不重写已有内容", async () => {
    const d = path.join(OUT, "s1-bytes");
    if (!(await exists(path.join(d, "large")))) throw Error("needs s1 target");
    const before = await manifest(d);
    saveManifest("s3-target-before", before);
    const large = await dockyardCopy(srvBytes, "s3-large", [L(srcLarge)], L(d));
    const small = await dockyardCopy(srvBytes, "s3-small", [L(srcSmall)], L(d));
    const after = await manifest(d);
    const u = unchanged(before, after);
    return {
      pass: large.task.status === "completed" && small.task.status === "completed" && u.identical,
      verdict: `inode/mtime/ctime/sha unchanged for ${before.files} files + ${before.dirs} dirs: ${u.identical}`,
      large, small, targetBefore: saveManifest("s3-target-before", before), targetAfter: saveManifest("s3-target-after", after), unchanged: u,
      sources: await checkSources("s3"),
    };
  });
  if (want("s3") || want("s1")) {
    await rmOut(path.join(OUT, "s1-bytes"));
    await rmOut(path.join(OUT, "s1-clone"));
  }

  await scenario("s2", "直接 rclone 基线（同机、同参数、同样本）", async () => {
    const r = {};
    for (const [k, env] of [["bytes", { ...process.env, ...NOCLONE }], ["clone", process.env]]) {
      const d = path.join(OUT, "s2-" + k);
      r[k + "Large"] = await rcloneBaseline(`s2-${k}-large`, srcLarge, path.join(d, "large"), { env });
      r[k + "Small"] = await rcloneBaseline(`s2-${k}-small`, srcSmall, path.join(d, "small"), { env });
      const ml = await manifest(path.join(d, "large")),
        ms = await manifest(path.join(d, "small"));
      r[k + "Compare"] = { large: compare(mLarge, ml).equal, small: compare(mSmall, ms).equal, emptyDirsDst: ms.emptyDirs };
      await rmOut(d);
    }
    for (const k of ["bytesLarge", "bytesSmall", "cloneLarge", "cloneSmall"]) {
      const b = k.endsWith("Large") ? largeBytes : smallBytes;
      r[k].throughputMiBs = { copy: rate(b, r[k].copyMs), verify: rate(b, r[k].checkMs), total: rate(b, r[k].totalMs) };
    }
    return { pass: r.bytesCompare.large && r.bytesCompare.small && r.cloneCompare.large && r.cloneCompare.small, ...r };
  });

  // Alternating repeat of Dockyard vs direct rclone (byte copy) to separate tool
  // overhead from order/page-cache/write-back effects seen in s1/s2.
  await scenario("s2r", "交替重复：Dockyard 与直接 rclone（真实字节复制）", async () => {
    const reps = [];
    for (const [set, src, m, n] of [["small", srcSmall, mSmall, 3], ["large", srcLarge, mLarge, 2]])
      for (let i = 1; i <= n; i++)
        for (const tool of i % 2 ? ["dockyard", "rclone"] : ["rclone", "dockyard"]) {
          await exec("sync");
          await sleep(5000);
          const d = path.join(OUT, `s2r-${tool}-${set}-${i}`);
          await fsp.mkdir(d, { recursive: true });
          let row;
          if (tool === "dockyard") {
            const x = await dockyardCopy(srvBytes, `s2r-${set}-${i}`, [L(src)], L(d));
            row = { status: x.task.status, copyMs: x.phases.copyingMs, verifyMs: x.phases.verifyingMs, totalMs: x.serverRunMs };
          } else {
            const x = await rcloneBaseline(`s2r-${set}-${i}`, src, path.join(d, set), { env: { ...process.env, ...NOCLONE } });
            row = { status: "completed", copyMs: x.copyMs, verifyMs: x.checkMs, totalMs: x.totalMs };
          }
          row.equal = compare(m, await manifest(path.join(d, set))).equal;
          reps.push({ set, rep: i, tool, ...row });
          await rmOut(d);
        }
    const med = (set, tool, k) => pct(reps.filter((r) => r.set === set && r.tool === tool).map((r) => r[k]), 0.5);
    const summary = {};
    for (const set of ["small", "large"])
      for (const tool of ["dockyard", "rclone"])
        summary[`${set}-${tool}`] = { copyMsMedian: med(set, tool, "copyMs"), verifyMsMedian: med(set, tool, "verifyMs"), totalMsMedian: med(set, tool, "totalMs") };
    return { pass: reps.every((r) => r.status === "completed" && r.equal), reps, summary };
  });

  await scenario("s4", "同名冲突：已有不同文件的项失败、原件不动、其他项结果正确", async () => {
    const d = path.join(OUT, "s4");
    await fsp.mkdir(d, { recursive: true });
    const conflictName = path.basename(hundred(2));
    await fsp.writeFile(path.join(d, conflictName), crypto.randomBytes(MiB));
    const before = await manifest(d);
    const sources = [hundred(1), hundred(2), hundred(3), path.join(srcSmall, "层1 #1")].map(L);
    const res = await dockyardCopy(srvClone, "s4", sources, L(d));
    const after = await manifest(d);
    const orig = before.entries.find((e) => e.path === conflictName),
      now = after.entries.find((e) => e.path === conflictName);
    const first = after.entries.find((e) => e.path === path.basename(hundred(1)));
    const firstSrc = mLarge.entries.find((e) => e.path === `百兆 #组/${path.basename(hundred(1))}`);
    const statuses = res.task.itemResults.map((i) => i.status);
    const ok =
      res.task.status === "failed" &&
      statuses.join() === "completed,failed,not-started,not-started" &&
      JSON.stringify(pick(orig)) === JSON.stringify(pick(now)) &&
      first?.sha256 === firstSrc.sha256 &&
      !after.entries.some((e) => e.path === path.basename(hundred(3)) || e.path.startsWith("层1 #1"));
    const out = { pass: ok, verdict: statuses.join(","), task: res.task, targetBefore: saveManifest("s4-before", before), targetAfter: saveManifest("s4-after", after), conflictOriginal: { before: pick(orig), after: pick(now) }, sources: await checkSources("s4") };
    await rmOut(d);
    return out;
  });

  await scenario("s6", "重复提交：同 requestId 只建一个任务；无 requestId 快速重复粘贴的行为", async () => {
    const r = {};
    const dA = path.join(OUT, "s6a"),
      dB = path.join(OUT, "s6b");
    await fsp.mkdir(dA, { recursive: true });
    await fsp.mkdir(dB, { recursive: true });
    const rid = "a4-dup-" + Date.now();
    const seq1 = await paste(srvClone, [L(hundred(4))], L(dA), rid);
    const seq2 = await paste(srvClone, [L(hundred(4))], L(dA), rid);
    const ridC = rid + "-concurrent";
    const conc = await Promise.all([1, 2, 3].map(() => srvClone.api("POST", "/api/paste", { sources: [L(hundred(5))], destination: L(dA), requestId: ridC })));
    const mismatch = await srvClone.api("POST", "/api/paste", { sources: [L(hundred(6))], destination: L(dA), requestId: rid });
    const noId = await Promise.all([1, 2].map(() => srvClone.api("POST", "/api/paste", { sources: [L(hundred(7))], destination: L(dB) })));
    const ids = noId.map((x) => x.body.id).filter(Boolean);
    const waits = [];
    for (const id of new Set([seq1.id, conc[0].body.id, ...ids])) waits.push(slim((await waitTask(srvClone, id)).task));
    const all = (await srvClone.api("GET", "/api/tasks")).body;
    r.sameRequestIdSequential = { ids: [seq1.id, seq2.id], same: seq1.id === seq2.id, tasksWithRid: all.filter((t) => t.requestId === rid).length };
    r.sameRequestIdConcurrent = { statuses: conc.map((x) => x.status), ids: conc.map((x) => x.body.id), allSame: new Set(conc.map((x) => x.body.id)).size === 1, tasksWithRid: all.filter((t) => t.requestId === ridC).length };
    r.sameRequestIdDifferentSpec = { status: mismatch.status, error: mismatch.body.error };
    r.noRequestIdTwice = { statuses: noId.map((x) => x.status), taskIds: ids, distinctTasks: new Set(ids).size, results: waits.filter((w) => ids.includes(w.id)) };
    r.tasks = waits;
    const mB = await manifest(dB);
    r.noRequestIdTarget = saveManifest("s6b-after", mB);
    r.noRequestIdTargetFiles = mB.entries.map((e) => e.path);
    const pass = r.sameRequestIdSequential.same && r.sameRequestIdSequential.tasksWithRid === 1 && r.sameRequestIdConcurrent.allSame && r.sameRequestIdConcurrent.tasksWithRid === 1 && mismatch.status === 400 && waits.every((w) => w.status === "completed");
    r.sources = await checkSources("s6");
    await rmOut(dA);
    await rmOut(dB);
    return { pass, verdict: `noRequestId twice → ${r.noRequestIdTwice.distinctTasks} tasks`, ...r };
  });

  for (const [sid, srv] of [["s7", srvClone], ["s7b", srvBytes]])
  await scenario(sid, `目标不可写（隔离目录 chmod 555，${srv.label} 服务）`, async () => {
    const d = path.join(OUT, sid);
    await fsp.mkdir(d, { recursive: true });
    await fsp.chmod(d, 0o555);
    let res, after;
    try {
      res = await dockyardCopy(srv, sid, [L(hundred(8)), L(path.join(srcSmall, "层1 #1"))], L(d));
      after = await manifest(d);
    } finally {
      await fsp.chmod(d, 0o755);
    }
    const statuses = res.task.itemResults.map((i) => i.status);
    const out = {
      // D1 (fixed in 9c2e507): the failed item names the cause instead of rclone's "errno -1".
      pass: res.task.status === "failed" && after.entries.length === 0 && statuses[0] === "failed" && res.task.itemResults[0].errorCode === "DESTINATION_NOT_WRITABLE",
      verdict: `${statuses.join(",")}; item0 ${res.task.itemResults[0].errorCode}; task ${res.task.errorCode}; entries written: ${after.entries.length}`,
      task: res.task, targetAfter: saveManifest(sid + "-after", after), permsRestored: ((await fsp.stat(d)).mode & 0o777).toString(8),
      sources: await checkSources(sid),
    };
    await rmOut(d);
    return out;
  });

  for (const [sid, srv] of [["s8", srvClone], ["s8b", srvBytes]])
  await scenario(sid, `目标空间不足（隔离 1 GiB APFS 磁盘映像，${srv.label} 服务）`, async () => {
    const dmg = path.join(W, tagged(sid) + "-full.dmg"),
      mnt = path.join(W, tagged(sid) + "-mnt-full");
    await fsp.rm(dmg, { force: true });
    await exec("hdiutil", ["create", "-size", "1g", "-fs", "APFS", "-volname", "DockyardA4Full", dmg]);
    await fsp.mkdir(mnt, { recursive: true });
    await exec("hdiutil", ["attach", "-nobrowse", "-mountpoint", mnt, dmg]);
    let res, after, freeBefore, freeAfter, df;
    try {
      freeBefore = await freeBytes(mnt);
      const sources = Array.from({ length: 15 }, (_, i) => L(hundred(i + 10)));
      res = await dockyardCopy(srv, sid, sources, L(mnt));
      freeAfter = await freeBytes(mnt);
      df = (await exec("df", ["-h", mnt])).stdout;
      after = await manifest(mnt);
    } finally {
      await exec("hdiutil", ["detach", mnt]).catch(async () => exec("hdiutil", ["detach", "-force", mnt]));
    }
    const statuses = res.task.itemResults.map((i) => i.status);
    const visible = after.entries.filter((e) => !e.path.startsWith(".")); // ignore .fseventsd etc.
    const completedOk = res.task.itemResults
      .filter((i) => i.status === "completed")
      .every((i) => {
        const e = after.entries.find((x) => x.path === path.basename(i.target));
        const s = mLarge.entries.find((x) => x.path === "百兆 #组/" + path.basename(i.target));
        return e && s && e.sha256 === s.sha256;
      });
    return {
      // D1 (fixed in 9c2e507): the failed item reports DESTINATION_NO_SPACE.
      pass: res.task.status === "failed" && completedOk && statuses.includes("failed") && res.task.itemResults.find((i) => i.status === "failed")?.errorCode === "DESTINATION_NO_SPACE",
      verdict: `${statuses.join(",")}; failed item ${res.task.itemResults.find((i) => i.status === "failed")?.errorCode}; task ${res.task.errorCode}`,
      task: res.task, freeBefore, freeAfter, df,
      volumeAfter: saveManifest(sid + "-volume-after", after),
      volumeFiles: visible.map((e) => ({ path: e.path, size: e.size, sha256Match: mLarge.entries.find((x) => x.path === "百兆 #组/" + e.path)?.sha256 === e.sha256 })),
      completedItemsHashOk: completedOk,
      detached: !(await exec("mount").then((m) => m.stdout.includes(mnt))),
      dmg,
      sources: await checkSources(sid),
    };
  });

  await scenario("s5", "进程中止：复制中 SIGKILL 服务进程组 → 重启显示中断 → 重试完成", async () => {
    const d = path.join(OUT, "s5");
    await fsp.mkdir(d, { recursive: true });
    const r = {};
    let killedAt;
    const killed = await dockyardCopy(srvBytes, "s5-first", [L(srcLarge)], L(d), {
      onTick: async (t) => {
        if (t.status === "running" && t.progress?.phase === "copying" && (t.progress?.bytes || 0) >= 0.3 * largeBytes) {
          killedAt = { bytes: t.progress.bytes, totalBytes: t.progress.totalBytes, fraction: +(t.progress.bytes / largeBytes).toFixed(3) };
          r.groupBeforeKill = (await groupProcs(srvBytes.pid)).map((p) => ({ pid: p.pid, kind: kind(p) }));
          await srvBytes.killGroup();
          return true;
        }
      },
    });
    if (!killedAt) throw Error("copy finished before kill point; inconclusive (" + killed.task.status + ")");
    r.killedAt = killedAt;
    await sleep(1500);
    r.survivorsAfterKill = await rcloneMentioning(d);
    for (const p of r.survivorsAfterKill) try { process.kill(p.pid, "SIGKILL"); } catch {}
    const afterKill = await manifest(d);
    r.targetAfterKill = saveManifest("s5-after-kill", afterKill);
    r.afterKillCompare = compare(mLarge, (await exists(path.join(d, "large"))) ? await manifest(path.join(d, "large")) : { entries: [] });
    r.leftoverAfterKill = afterKill.entries.filter((e) => /partial|\.rclone|~/.test(e.path)).map((e) => ({ path: e.path, size: e.size }));
    srvBytes = await startServer(path.join(W, taggedSuffix("state-bytes")), { env: NOCLONE, label: "bytes-restart" });
    const shown = (await srvBytes.api("GET", "/api/tasks")).body.find((t) => t.id === killed.task.id);
    r.afterRestart = slim(shown);
    const retry = await srvBytes.api("POST", "/api/retry", { id: killed.task.id });
    r.retryResponse = { status: retry.status, taskStatus: retry.body.status, error: retry.body.error };
    const t0 = Date.now();
    const w = await waitTask(srvBytes, killed.task.id);
    r.retry = { task: slim(w.task), wallMs: Date.now() - t0, phases: phases([...w.timeline, { at: Date.now() }]) };
    const final = await manifest(path.join(d, "large"));
    r.final = saveManifest("s5-final", final);
    r.finalCompare = compare(mLarge, final);
    r.leftoverAfterRetry = r.finalCompare.extra;
    r.processesLeft = await rcloneMentioning(d);
    r.sources = await checkSources("s5");
    // D2 (fixed in 9c2e507): no item may still say "running" after the restart.
    const restartItems = shown.itemResults || [];
    r.d2 = { runningAfterRestart: restartItems.filter((i) => i.status === "running").length, interruptedItems: restartItems.filter((i) => i.status === "failed" && i.errorCode === "INTERRUPTED").length };
    const pass = shown.status === "interrupted" && r.d2.runningAfterRestart === 0 && r.d2.interruptedItems >= 1 && w.task.status === "completed" && r.finalCompare.equal && !r.survivorsAfterKill.length && !r.processesLeft.length && r.sources.large.unchanged && r.sources.small.unchanged;
    r.verdict = `after restart: ${shown.status}, items ${restartItems.map((i) => i.status + (i.errorCode ? "/" + i.errorCode : "")).join(",")}; retry: ${w.task.status}; extra files: ${r.finalCompare.extra.count}`;
    await rmOut(d);
    return { pass, ...r };
  });

  await srvClone.stop();
  await srvBytes.stop();
  evidence.processesLeft = await leftovers();
}

function summarizeRemote(rows, label) {
  const file = path.join(EVD, `pi-samples-${label}.json`);
  fs.writeFileSync(file, JSON.stringify(rows));
  const kinds = {},
    sys = [];
  let minMem = Infinity;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1],
      b = rows[i],
      dt = b.t - a.t;
    const prev = new Map(a.ps.map((p) => [p[0], p]));
    const by = {};
    for (const p of b.ps) {
      const q = prev.get(p[0]);
      const g = (by[p[1]] ||= { cpu: 0, rss: 0 });
      g.cpu += q ? Math.max(0, ((p[2] - q[2]) / dt) * 100) : 0;
      g.rss += p[3];
    }
    for (const [k, g] of Object.entries(by)) {
      const x = (kinds[k] ||= { cpu: [], rss: [] });
      x.cpu.push(g.cpu);
      x.rss.push(g.rss);
    }
    const sum = (v) => v.reduce((x, y) => x + y, 0);
    const total = sum(b.cpu) - sum(a.cpu),
      idle = b.cpu[3] + b.cpu[4] - (a.cpu[3] + a.cpu[4]);
    if (total > 0) sys.push((1 - idle / total) * 100);
    minMem = Math.min(minMem, b.memAvailMiB);
  }
  const byProcess = {};
  for (const [k, x] of Object.entries(kinds))
    byProcess[k] = { cpuPeakPct: +Math.max(...x.cpu).toFixed(0), cpuP50Pct: pct(x.cpu, 0.5), rssPeakMiB: +Math.max(...x.rss).toFixed(0) };
  return {
    samplesFile: file,
    samples: rows.length,
    ncpu: rows[0]?.ncpu,
    systemBusyPctOfAllCores: { p50: pct(sys, 0.5), p95: pct(sys, 0.95), max: sys.length ? +Math.max(...sys).toFixed(1) : null },
    memAvailableMinMiB: Number.isFinite(minMem) ? minMem : null,
    byProcess,
  };
}

// ======================================================================== PI (prepared)
async function pi() {
  const c = { host: "192.168.2.16", user: "piadmin", port: 22 };
  // Local fixtures first, so a missing fixture set never costs an SSH attempt.
  const marker = path.join(W, "fixtures.json");
  if (!fs.existsSync(marker)) throw Error("no fixtures in " + W + "; run --local first or pass --work");
  // Single preflight; abort cleanly without touching anything if unreachable.
  try {
    await exec("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", `${c.user}@${c.host}`, "true"], { timeout: 20000 });
  } catch (e) {
    evidence.aborted = "preflight";
    evidence.preflightError = (e.stderr || e.message || "").toString().trim().slice(0, 500);
    evidence.endedAt = new Date().toISOString();
    fs.writeFileSync(path.join(EVD, "pi-preflight.json"), JSON.stringify(evidence, null, 2));
    console.error("Pi unreachable at preflight; nothing executed:", evidence.preflightError);
    process.exit(2);
  }
  if (flag("--preflight-only")) {
    evidence.preflight = "reachable";
    evidence.endedAt = new Date().toISOString();
    fs.writeFileSync(path.join(EVD, "pi-preflight.json"), JSON.stringify(evidence, null, 2));
    log("Pi reachable at preflight; --preflight-only, nothing else executed");
    process.exit(0);
  }
  const fixtures = JSON.parse(fs.readFileSync(marker, "utf8"));
  evidence.fixtures = fixtures;
  const mLarge = JSON.parse(fs.readFileSync(fixtures.large.file, "utf8")),
    mSmall = JSON.parse(fs.readFileSync(fixtures.small.file, "utf8"));
  const srcLarge = path.join(SRC, "large"),
    srcSmall = path.join(SRC, "small");
  const runtime = "/srv/pi5-data/private/dockyard-runtime";
  const R = `/srv/pi5-data/private/dockyard-validation/${path.basename(W)}`;
  const sshBase = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-p", String(c.port), `${c.user}@${c.host}`];
  const transient = (e) => /^ssh: |Connection (closed|reset|refused|timed out)|Operation timed out|No route to host|Broken pipe|kex_exchange|Network is unreachable|Host is down/im.test(e.message);
  // Retry only transport failures (Wi-Fi blips) twice; then mark the run as lost and stop cleanly.
  const sh = async (cmd, o = {}) => {
    for (let i = 0; ; i++) {
      try {
        return await run("ssh", [...sshBase, cmd], o);
      } catch (e) {
        if (!transient(e)) throw e;
        if (i >= 2) {
          connectionLost = e.message;
          throw e;
        }
        log("ssh transient failure, retrying:", e.message.slice(0, 120));
        await sleep(10000);
      }
    }
  };
  const samplerScript = `import os,time,json
me={os.getpid(),os.getppid()}
hz=os.sysconf('SC_CLK_TCK'); pg=os.sysconf('SC_PAGE_SIZE')
def kind(c):
  if 'SC_CLK_TCK' in c: return None
  if 'worker.py' in c: return 'worker'
  if 'sftp-server' in c: return 'sftp-server'
  if 'rclone' in c:
    for k in ('copyto','copy','check'):
      if ' '+k+' ' in c: return 'rclone:'+k
    return 'rclone:other'
  return None
while True:
  ps=[]
  for p in os.listdir('/proc'):
    if not p.isdigit() or int(p) in me: continue
    try:
      c=open('/proc/'+p+'/cmdline','rb').read().replace(b'\\0',b' ').decode('utf8','replace')
      k=kind(c)
      if not k: continue
      s=open('/proc/'+p+'/stat').read(); f=s[s.rindex(')')+2:].split()
      ps.append([int(p),k,(int(f[11])+int(f[12]))/hz,int(f[21])*pg/1048576])
    except Exception: pass
  cpu=[int(x) for x in open('/proc/stat').readline().split()[1:]]
  mem=dict((l.split(':')[0],int(l.split()[1])) for l in open('/proc/meminfo'))
  print(json.dumps(dict(t=time.time(),ps=ps,cpu=cpu,memAvailMiB=mem['MemAvailable']//1024,ncpu=os.cpu_count())),flush=True)
  time.sleep(1)`;
  remoteSampler = (label) => {
    const child = spawn("ssh", [...sshBase, "python3 -u -c " + quote(samplerScript)], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    children.add(child);
    const exited = new Promise((r) => child.once("exit", () => (children.delete(child), r())));
    const rows = [];
    let buf = "";
    child.stdout.on("data", (b) => {
      buf += b;
      const ls = buf.split("\n");
      buf = ls.pop();
      for (const l of ls) try { rows.push(JSON.parse(l)); } catch {}
    });
    return {
      async stop() {
        try { process.kill(-child.pid, "SIGTERM"); } catch {}
        await Promise.race([exited, sleep(5000)]);
        return summarizeRemote(rows, label);
      },
    };
  };
  if ((await sh(`test -e ${quote(R)} && echo exists || echo new`)).trim() === "exists" && !flag("--resume"))
    throw Error(R + " already exists; pass --resume to reuse it");
  await sh(`mkdir -p ${quote(R)}`);
  const free = Number((await sh(`df -Pk ${quote(R)} | tail -1 | awk '{print $4}'`)).trim()) * KiB;
  const need = 4.5 * (fixtures.large.bytes + fixtures.small.bytes) + 10 * GiB;
  evidence.remote = { base: R, freeBytes: free, needBytes: need };
  if (free < need) throw Error(`Pi free ${free} < needed ${need}`);
  const proto = await sh(`python3 ${quote(runtime + "/worker.py")} protocol ${quote(runtime)} ${quote(runtime + "/rclone")}`).catch((e) => e.message);
  evidence.remote.workerProtocol = proto.trim().slice(0, 300);
  evidence.rclone = (await run(rclone, ["version"])).split("\n")[0];
  // Same tree walk as manifest(): path/type/size/sha256/mtime/ctime/ino/mode.
  const remoteManifestScript = `import os,sys,json,hashlib,stat,time
root=sys.argv[1]; out=[]; t0=time.time()
def walk(d,rel):
  for n in sorted(os.listdir(d)):
    p=os.path.join(d,n); r=(rel+'/'+n) if rel else n; s=os.lstat(p)
    e=dict(path=r,mtimeMs=s.st_mtime*1000,ctimeMs=s.st_ctime*1000,ino=s.st_ino,mode=s.st_mode&0o777)
    if stat.S_ISDIR(s.st_mode):
      e['type']='dir'; out.append(e); walk(p,r)
    elif stat.S_ISREG(s.st_mode):
      h=hashlib.sha256()
      with open(p,'rb') as f:
        for b in iter(lambda:f.read(4<<20),b''): h.update(b)
      e.update(type='file',size=s.st_size,sha256=h.hexdigest()); out.append(e)
    else:
      e['type']='other'; out.append(e)
walk(root,'')
fs=[e for e in out if e['type']=='file']
print(json.dumps(dict(root=root,hashMs=int((time.time()-t0)*1000),files=len(fs),dirs=sum(e['type']=='dir' for e in out),bytes=sum(e['size'] for e in fs),entries=out)))`;
  const rmanifest = async (p) => JSON.parse(await sh(`python3 -c ${quote(remoteManifestScript)} ${quote(p)}`, { limit: 256 * MiB }));
  const stateDir = path.join(W, "state-pi");
  fs.mkdirSync(stateDir, { recursive: true });
  const cfg = path.join(stateDir, "config.json");
  if (!fs.existsSync(cfg))
    fs.writeFileSync(cfg, JSON.stringify({ ...c, remoteRoot: R, localRoot: W, repository: "", password: "", apps: [] }, null, 2));
  let srv = await startServer(stateDir, { label: "pi" });
  const filesDir = path.join(srcSmall, "层1 #0");
  const env = environment(c);
  const remoteBaseline = async (label, src, dst) => {
    // On-Pi rclone (Pi→Pi baseline) with identical flags; timed from the Mac.
    const rs = remoteSampler(label);
    const a = Date.now();
    await sh([quote(runtime + "/rclone"), "copy", quote(src), quote(dst), ...copyArgs(true).filter((x) => x !== "--use-json-log")].join(" "), { limit: 64 * MiB });
    const b = Date.now();
    await sh([quote(runtime + "/rclone"), "check", quote(src), quote(dst), ...checkArgs].join(" "));
    const end = Date.now();
    return { copyMs: b - a, checkMs: end - b, totalMs: end - a, piResources: await rs.stop() };
  };
  const killAt = (fraction, bytes, action) => async (t) => {
    const done = t.progress?.bytes || 0;
    if (t.progress?.phase === "copying" && done >= fraction * bytes) {
      await action(t);
      return true;
    }
  };
  const verifyRemote = async (label, srcM, p) => {
    const m = await rmanifest(p);
    fs.writeFileSync(path.join(MAN, label + ".json"), JSON.stringify(m));
    return { manifest: path.join(MAN, label + ".json"), files: m.files, bytes: m.bytes, compare: compare(srcM, m), m };
  };
  const strip = (v) => {
    const { m, ...rest } = v;
    return rest;
  };

  await scenario("p1", "Mac→Pi 选中复制（大+小），采样资源与响应", async () => {
    const up = R + "/up";
    await sh(`mkdir -p ${quote(up)}`);
    const large = await dockyardCopy(srv, "p1-large", [L(srcLarge)], P(up), { sample: true, filesDir });
    const small = await dockyardCopy(srv, "p1-small", [L(srcSmall)], P(up), { sample: true, filesDir });
    const vl = await verifyRemote("p1-large-remote", mLarge, up + "/large"),
      vs = await verifyRemote("p1-small-remote", mSmall, up + "/small");
    return { pass: large.task.status === "completed" && small.task.status === "completed" && vl.compare.equal && vs.compare.equal && !vl.compare.extra.count, large, small, remoteLarge: strip(vl), remoteSmall: strip(vs) };
  });
  await scenario("p2", "Mac→Pi 直接 rclone 基线", async () => {
    const d = R + "/baseline-up";
    const large = await rcloneBaseline("p2-large", srcLarge, endpoint(P(d + "/large")), { env });
    const small = await rcloneBaseline("p2-small", srcSmall, endpoint(P(d + "/small")), { env });
    return { pass: true, large, small, note: "remote baseline copy kept under " + d };
  });
  await scenario("p3", "Pi→Mac 选中复制与直接 rclone 基线", async () => {
    const d = path.join(OUT, "pi-down"),
      b = path.join(OUT, "pi-down-baseline");
    await fsp.mkdir(d, { recursive: true });
    const large = await dockyardCopy(srv, "p3-large", [P(R + "/up/large")], L(d), { sample: true, filesDir });
    const small = await dockyardCopy(srv, "p3-small", [P(R + "/up/small")], L(d), { sample: true, filesDir });
    const cl = compare(mLarge, await manifest(path.join(d, "large"))),
      cs = compare(mSmall, await manifest(path.join(d, "small")));
    await rmOut(d); // keep Pi→Mac extra local usage ≤ one copy (~10.4 GiB)
    const baseLarge = await rcloneBaseline("p3-base-large", endpoint(P(R + "/up/large")), path.join(b, "large"), { env });
    const baseSmall = await rcloneBaseline("p3-base-small", endpoint(P(R + "/up/small")), path.join(b, "small"), { env });
    const bl = compare(mLarge, await manifest(path.join(b, "large"))).equal,
      bs = compare(mSmall, await manifest(path.join(b, "small"))).equal;
    await rmOut(b);
    return { pass: large.task.status === "completed" && small.task.status === "completed" && cl.equal && cs.equal && bl && bs, large, small, compareLarge: cl, compareSmall: cs, baseLarge, baseSmall, baselineEqual: { large: bl, small: bs } };
  });
  await scenario("p4", "Pi→Pi 远端执行（吞吐）+ 中途关闭 Mac 服务 → 远端继续 → 重启对账", async () => {
    const d = R + "/pipi",
      k = R + "/pipi-kill";
    await sh(`mkdir -p ${quote(d)} ${quote(k)}`);
    const r = {};
    r.large = await dockyardCopy(srv, "p4-large", [P(R + "/up/large")], P(d), { finals: FINAL_REMOTE, sample: true, filesDir });
    r.small = await dockyardCopy(srv, "p4-small", [P(R + "/up/small")], P(d), { finals: FINAL_REMOTE, sample: true, filesDir });
    const vl = await verifyRemote("p4-large-remote", mLarge, d + "/large"),
      vs = await verifyRemote("p4-small-remote", mSmall, d + "/small");
    r.remoteLarge = strip(vl);
    r.remoteSmall = strip(vs);
    // Observer kill: a second large Pi→Pi copy; SIGKILL the Mac server group at ~30%.
    let killed;
    const first = await dockyardCopy(srv, "p4-kill", [P(R + "/up/large")], P(k), {
      finals: FINAL_REMOTE,
      onTick: async (t) => {
        if (!killed && t.status === "running" && (t.progress?.bytes || 0) >= 0.3 * fixtures.large.bytes) {
          killed = { bytes: t.progress.bytes, executionId: t.executionId };
          await srv.killGroup();
          return true;
        }
      },
    });
    r.killRun = { task: first.task, timeline: first.timeline };
    if (killed) {
      r.killed = killed;
      await sleep(5000);
      const st = await sh(`python3 ${quote(runtime + "/worker.py")} status ${quote(runtime)} ${quote(runtime + "/rclone")} ${quote(killed.executionId)}`).catch((e) => e.message);
      r.workerStatusAfterKill = st.slice(0, 2000);
      try { r.workerStateAfterKill = JSON.parse(st).status; } catch {}
      r.macSurvivors = (await psSnapshot()).filter((p) => p.pgid === srv.pid).map((p) => p.command.slice(0, 120));
      srv = await startServer(stateDir, { label: "pi-restart" });
      r.afterRestart = slim((await srv.api("GET", "/api/tasks")).body.find((t) => t.id === first.task.id));
      const w = await waitTask(srv, first.task.id, { finals: FINAL_REMOTE, interval: 2000 });
      r.final = slim(w.task);
      r.attemptsFinal = w.task.attempts;
    }
    const vk = await verifyRemote("p4-kill-remote", mLarge, k + "/large");
    r.remoteKill = strip(vk);
    r.baseline = {
      large: await remoteBaseline("p4-base-large", R + "/up/large", R + "/baseline-pipi/large"),
      small: await remoteBaseline("p4-base-small", R + "/up/small", R + "/baseline-pipi/small"),
    };
    r.remoteProcesses = (await sh(`pgrep -af ${quote(R)} || true`)).trim();
    const pass = r.large.task.status === "completed" && r.small.task.status === "completed" && vl.compare.equal && vs.compare.equal && !!killed && ["running", "verifying"].includes(r.workerStateAfterKill) && r.final?.status === "completed" && vk.compare.equal;
    return { pass, verdict: `worker after kill: ${r.workerStateAfterKill}; after restart: ${r.afterRestart?.status}/${r.afterRestart?.remoteState}; final: ${r.final?.status}`, ...r };
  });
  const abortScenario = async (id, title, dir, action) =>
    scenario(id, title, async () => {
      const d = R + "/" + dir;
      await sh(`mkdir -p ${quote(d)}`);
      const gib = JSON.parse(JSON.stringify(mLarge));
      gib.entries = gib.entries.filter((e) => e.path === "GiB 组" || e.path.startsWith("GiB 组/")).map((e) => ({ ...e, path: e.path.replace(/^GiB 组\/?/, "") })).filter((e) => e.path);
      const gibBytes = gib.entries.reduce((a, e) => a + (e.size || 0), 0);
      const r = {};
      const first = await dockyardCopy(srv, id + "-first", [L(gibDir())], P(d), { onTick: killAt(0.3, gibBytes, async (t) => (r.cut = await action(t))) });
      r.first = first;
      await sleep(3000);
      r.localSurvivors = await rcloneMentioning(d);
      if (r.cut?.restart) srv = await startServer(stateDir, { label: id + "-restart" });
      const shown = (await srv.api("GET", "/api/tasks")).body.find((t) => t.id === first.task.id);
      r.shownAfter = slim(shown);
      const pre = await rmanifest(d);
      r.remoteBeforeRetry = pre.entries.filter((e) => e.type === "file").map((e) => ({ path: e.path, size: e.size }));
      if (shown.status !== "completed") {
        if (!FINAL_LOCAL.has(shown.status)) await waitTask(srv, first.task.id);
        const rr = await srv.api("POST", "/api/retry", { id: first.task.id });
        r.retryResponse = { status: rr.status, error: rr.body.error };
        r.retry = slim((await waitTask(srv, first.task.id)).task);
      }
      const v = await verifyRemote(id + "-remote-final", gib, d + "/GiB 组");
      r.final = strip(v);
      return { pass: (r.retry?.status || shown.status) === "completed" && v.compare.equal, verdict: `shown ${shown.status}; extra ${v.compare.extra.count}`, ...r };
    });
  await abortScenario("p5", "Mac→Pi 进程中止 → 重启显示中断 → 重试", "abort", async () => {
    await srv.killGroup();
    return { killed: "server process group", restart: true };
  });
  await scenario("p6", "Mac→Pi 传输连接中断（仅杀本任务 rclone 的 ssh 子进程）", async () => {
    const d = R + "/drop";
    await sh(`mkdir -p ${quote(d)}`);
    const r = {};
    const first = await dockyardCopy(srv, "p6-first", [L(gibDir())], P(d), {
      onTick: async (t) => {
        if (!r.killedSsh && t.progress?.phase === "copying" && (t.progress?.bytes || 0) >= 0.3 * 3 * GiB) {
          const sshs = (await groupProcs(srv.pid)).filter((p) => kind(p) === "ssh");
          for (const p of sshs) process.kill(p.pid, "SIGKILL");
          r.killedSsh = sshs.map((p) => p.pid);
        }
      },
    });
    r.first = first;
    if (first.task.status !== "completed") {
      const rr = await srv.api("POST", "/api/retry", { id: first.task.id });
      r.retryResponse = { status: rr.status, error: rr.body.error };
      r.retry = slim((await waitTask(srv, first.task.id)).task);
    }
    const gib = { entries: mLarge.entries.filter((e) => e.path.startsWith("GiB 组/")).map((e) => ({ ...e, path: e.path.slice("GiB 组/".length) })) };
    const v = await verifyRemote("p6-remote-final", gib, d + "/GiB 组");
    r.final = strip(v);
    return { pass: !!r.killedSsh?.length && (r.retry?.status || first.task.status) === "completed" && v.compare.equal, ...r };
  });
  await scenario("p7", "重复 Mac→Pi 到同一目标：远端不重写", async () => {
    const up = R + "/up";
    const before = await rmanifest(up);
    const large = await dockyardCopy(srv, "p7-large", [L(srcLarge)], P(up));
    const small = await dockyardCopy(srv, "p7-small", [L(srcSmall)], P(up));
    const after = await rmanifest(up);
    const u = unchanged(before, after);
    return { pass: large.task.status === "completed" && small.task.status === "completed" && u.identical, large, small, unchanged: u };
  });
  await scenario("p8", "Pi 上同名冲突与不可写目标", async () => {
    const d = R + "/conflict",
      ro = R + "/readonly";
    const name = path.basename(hundred(2));
    await sh(`mkdir -p ${quote(d)} ${quote(ro)} && head -c 1048576 /dev/urandom > ${quote(d + "/" + name)} && chmod 555 ${quote(ro)}`);
    const before = await rmanifest(d);
    const conflict = await dockyardCopy(srv, "p8-conflict", [hundred(1), hundred(2), hundred(3)].map(L), P(d));
    const after = await rmanifest(d);
    let unwritable;
    try {
      unwritable = await dockyardCopy(srv, "p8-ro", [L(hundred(4))], P(ro));
    } finally {
      await sh(`chmod 755 ${quote(ro)}`);
    }
    const roAfter = await rmanifest(ro);
    const o = before.entries.find((e) => e.path === name),
      n = after.entries.find((e) => e.path === name);
    return {
      pass: conflict.task.status === "failed" && conflict.task.itemResults.map((i) => i.status).join() === "completed,failed,not-started" && JSON.stringify(pick(o)) === JSON.stringify(pick(n)) && unwritable.task.status === "failed" && roAfter.entries.length === 0,
      conflict, unwritable, originalBefore: pick(o), originalAfter: pick(n), roEntries: roAfter.entries.length,
    };
  });
  await srv.stop();
  evidence.remote.du = (await sh(`du -sh ${quote(R)}`).catch((e) => e.message)).trim();
  evidence.remote.note = "remote fixtures and copies are kept under base for review; nothing deleted on the Pi";
  evidence.processesLeft = await leftovers();
}

const cleanup = () => {
  for (const c of children) try { process.kill(-c.pid, "SIGKILL"); } catch {}
};
process.on("exit", cleanup);
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { cleanup(); process.exit(130); });
try {
  await (mode === "local" ? local() : pi());
} finally {
  evidence.endedAt = new Date().toISOString();
  try {
    evidence.workDu = (await exec("du", ["-sh", W])).stdout.trim();
  } catch {}
  saveEvidence();
  log("evidence:", evidenceFile);
}
