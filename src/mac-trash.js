// Mac system Trash adapter (recovery contract v1 §2, §4, §4.1).
//
// Trashing goes through tools/dockyard-trash, which calls
// NSFileManager trashItemAtURL:resultingItemURL:error: and durably writes a
// per-item receipt before answering. Restoring is a same-filesystem
// renamex_np(RENAME_EXCL) through the same helper, with Finder-style
// keep-both names. Nothing here deletes user data, copies across volumes or
// falls back to shell.trashItem; every failure is reported with a code.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readJSON, writeJSON } from "./store.js";

export const MAX_KEEP_BOTH_TRIES = 999;

// Codes callers may see (entry.errorCode on trash, TrashError.code on restore).
export const ERROR_CODES = [
  "invalid-path", // not absolute, or "/"
  "not-found", // source missing before trashing
  "unsupported-type", // symlink, socket, device...
  "unsupported-mountpoint", // source is itself a mount point
  "persist-failed", // onEntry rejected the `trashing` record: not trashed
  "receipt-dir-unavailable",
  "permission-denied",
  "read-only-volume",
  "trash-unsupported", // volume without a Trash (exFAT, network...)
  "no-space",
  "trash-failed", // other NSFileManager error (nsDomain/nsCode attached)
  "no-resulting-url",
  "helper-unavailable", // helper binary missing / not executable
  "helper-crashed", // no JSON answer; the entry was reconciled instead
  "located-unknown", // in the Trash per the system, but Dockyard cannot find it
  "not-restorable", // entry state does not allow restore
  "already-restored",
  "missing", // Trash location gone (emptied / put back elsewhere)
  "identity-mismatch", // object at trashPath is not the one we trashed
  "parent-missing",
  "parent-not-directory",
  "cross-filesystem",
  "invalid-name",
  "name-too-long",
  "name-exhausted", // 999 keep-both candidates all taken
  "rename-failed",
];

export class TrashError extends Error {
  constructor(code, message, extra = {}) {
    super(message || code);
    this.code = code;
    Object.assign(this, extra);
  }
}

export function helperPath() {
  return (
    process.env.DOCKYARD_TRASH_HELPER ||
    path
      .join(import.meta.dirname, "../tools/dockyard-trash")
      .replace(
        `${path.sep}app.asar${path.sep}`,
        `${path.sep}app.asar.unpacked${path.sep}`,
      )
  );
}

// Runs the helper; always resolves to its JSON answer or a synthetic error.
function callHelper(helper, args) {
  const [command, ...prefix] = Array.isArray(helper) ? helper : [helper];
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = spawn(command, [...prefix, ...args], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      resolve({ ok: false, code: "helper-unavailable", message: e.message });
      return;
    }
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) =>
      resolve({ ok: false, code: "helper-unavailable", message: e.message }),
    );
    child.on("close", (exitCode, signal) => {
      const line = stdout.trim().split("\n").pop();
      try {
        const answer = JSON.parse(line);
        if (answer && typeof answer.ok === "boolean") return resolve(answer);
      } catch {}
      resolve({
        ok: false,
        code: "helper-crashed",
        message: stderr.trim() || `helper exited ${exitCode ?? signal}`,
        exitCode,
        signal,
      });
    });
  });
}

// Finder-style keep-both name; n >= 2. Contract §4.1: split at the last dot,
// except folders and dot-files without another dot; never parse an existing
// number ("IMG 2.jpg" -> "IMG 2 2.jpg").
export function keepBothName(name, n, kind = "file") {
  if (n < 2) return name;
  const dot = name.lastIndexOf(".");
  if (kind === "directory" || dot <= 0 || dot === name.length - 1)
    return `${name} ${n}`;
  return `${name.slice(0, dot)} ${n}${name.slice(dot)}`;
}

async function lstatOrNull(p) {
  try {
    return await lstat(p, { bigint: true });
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
}

const kindOf = (st) =>
  st.isFile() ? "file" : st.isDirectory() ? "directory" : null;

function identityOf(st) {
  return {
    dev: String(st.dev),
    ino: String(st.ino),
    size: Number(st.size),
    mtimeMs: Number(st.mtimeNs / 1000n) / 1000,
    mtimeNs: String(st.mtimeNs),
  };
}

// Same object: dev+ino+kind; files also size and mtime (contract §2.3).
function sameObject(st, entry) {
  if (!st || kindOf(st) !== entry.kind) return false;
  const id = entry.identity;
  if (String(st.dev) !== id.dev || String(st.ino) !== id.ino) return false;
  if (entry.kind === "file")
    return Number(st.size) === id.size && String(st.mtimeNs) === id.mtimeNs;
  return true;
}
// After a rename only dev+ino are guaranteed stable for directories; for
// files size/mtime are also checked.
const sameInode = (st, entry) =>
  !!st &&
  String(st.dev) === entry.identity.dev &&
  String(st.ino) === entry.identity.ino;

async function treeSize(dir) {
  let total = 0;
  for (const d of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) total += await treeSize(p);
    else total += Number((await lstat(p)).size);
  }
  return total;
}

// Best-effort guess of the volume root by walking up until st_dev changes.
// Only used to add a reconcile candidate; never trusted on its own.
async function walkMount(p) {
  const dev = (await lstat(p)).dev;
  let cur = p;
  for (;;) {
    const parent = path.dirname(cur);
    if (parent === cur) return cur;
    if ((await lstat(parent)).dev !== dev) return cur;
    cur = parent;
  }
}

const receiptFile = (receiptDir, entry) =>
  path.join(receiptDir, `${entry.entryId}.json`);

async function dropReceipt(receiptDir, entry) {
  // Our own receipt only; it is redundant once the entry is persisted.
  try {
    await unlink(receiptFile(receiptDir, entry));
  } catch {}
}

function fail(entry, code, message, extra = {}) {
  return {
    ...entry,
    ...extra,
    state: "not-trashed",
    errorCode: code,
    error: message || code,
  };
}

/**
 * Moves each absolute path to the system Trash, one at a time.
 * Returns one entry per path (contract §2.3 fields); a failed item has
 * state "not-trashed" (or "located-unknown") plus errorCode/error. The
 * function itself only rejects on programming errors.
 *
 * opts.receiptDir  directory for per-item receipts (created 0700)
 * opts.onEntry     async (entry) => persist; called with state "trashing"
 *                  before the helper runs (rejection => item not trashed)
 *                  and again with the final state. If the final call
 *                  rejects, the receipt is kept and entry.persistError set.
 * opts.helper      override helper command (string or [cmd, ...args])
 */
export async function trash(paths, opts = {}) {
  if (!opts.receiptDir) throw new TypeError("receiptDir is required");
  await mkdir(opts.receiptDir, { recursive: true, mode: 0o700 });
  const results = [];
  for (const p of paths) results.push(await trashOne(p, opts));
  return results;
}

async function trashOne(
  raw,
  { receiptDir, onEntry, helper = helperPath(), trashDirs },
) {
  let entry = {
    entryId: randomUUID(),
    device: "local",
    originalPath: typeof raw === "string" ? raw : String(raw),
    originalName: null,
    kind: null,
    identity: null,
    size: null,
    volume: null,
    trashPath: null,
    deletedAt: null,
    state: "not-trashed",
  };
  if (typeof raw !== "string" || !path.isAbsolute(raw))
    return fail(entry, "invalid-path", "path must be absolute");
  const originalPath = path.resolve(raw);
  if (originalPath === path.sep)
    return fail(entry, "invalid-path", "refusing /");
  entry.originalPath = originalPath;
  entry.originalName = path.basename(originalPath);
  const st = await lstatOrNull(originalPath);
  if (!st) return fail(entry, "not-found", "source does not exist");
  entry.kind = kindOf(st);
  if (!entry.kind)
    return fail(
      entry,
      "unsupported-type",
      "only files and folders can be trashed",
    );
  const parent = await lstat(path.dirname(originalPath), { bigint: true });
  if (parent.dev !== st.dev)
    return fail(entry, "unsupported-mountpoint", "source is a mount point");
  entry.identity = identityOf(st);
  try {
    entry.size =
      entry.kind === "file" ? Number(st.size) : await treeSize(originalPath);
  } catch {
    entry.size = null; // "not calculated"
  }
  entry.volume = {
    mountGuess: await walkMount(originalPath).catch(() => null),
  };
  entry.deletedAt = new Date().toISOString();
  entry.state = "trashing";
  try {
    await onEntry?.({ ...entry });
  } catch (e) {
    return fail(entry, "persist-failed", e.message);
  }
  const answer = await callHelper(helper, [
    "trash",
    originalPath,
    receiptFile(receiptDir, entry),
  ]);
  if (answer.volume) entry.volume = { ...entry.volume, ...answer.volume };
  if (answer.trashPath) {
    const at = await lstatOrNull(answer.trashPath);
    if (sameObject(at, entry)) {
      entry.trashPath = answer.trashPath;
      entry.state = "trashed";
      if (!answer.ok) entry.receiptError = answer.message;
    } else {
      entry = {
        ...entry,
        state: "located-unknown",
        errorCode: "located-unknown",
        error: `system reported ${answer.trashPath} but the object there is not the trashed item`,
      };
    }
  } else if (answer.code === "helper-crashed") {
    entry = await reconcileEntry(entry, { receiptDir, trashDirs });
    entry.errorCode ??= answer.code;
    entry.error ??= answer.message;
  } else {
    const still = await lstatOrNull(originalPath);
    if (sameObject(still, entry))
      entry = fail(
        entry,
        answer.code || "trash-failed",
        answer.message,
        answer.nsCode !== undefined
          ? { nsDomain: answer.nsDomain, nsCode: answer.nsCode }
          : {},
      );
    else {
      entry = await reconcileEntry(entry, { receiptDir, trashDirs });
      entry.errorCode ??= answer.code;
    }
  }
  try {
    await onEntry?.({ ...entry });
    if (entry.state === "trashed") await dropReceipt(receiptDir, entry);
  } catch (e) {
    entry.persistError = e.message; // receipt kept for reconcile()
  }
  return entry;
}

// Contract §2.4 steps 1-4 for one `trashing` entry; pure (no persistence).
async function reconcileEntry(entry, { receiptDir, trashDirs }) {
  const next = { ...entry };
  let receipt = null;
  try {
    receipt = JSON.parse(
      await readFile(receiptFile(receiptDir, entry), "utf8"),
    );
  } catch {}
  if (
    receipt?.trashPath &&
    sameInode(await lstatOrNull(receipt.trashPath), entry)
  ) {
    next.volume = { ...next.volume, ...receipt.volume };
    return {
      ...next,
      trashPath: receipt.trashPath,
      state: "trashed",
      reconciledBy: "receipt",
    };
  }
  const original = await lstatOrNull(entry.originalPath);
  if (sameInode(original, entry))
    return { ...next, state: "not-trashed", reconciledBy: "original" };
  if (!original) {
    const dirs = trashDirs ?? defaultTrashDirs(entry);
    for (const dir of dirs) {
      const candidate = path.join(dir, entry.originalName);
      if (sameInode(await lstatOrNull(candidate), entry))
        return {
          ...next,
          trashPath: candidate,
          state: "trashed",
          reconciledBy: "trash-name",
        };
    }
  }
  return {
    ...next,
    state: "located-unknown",
    errorCode: "located-unknown",
    error:
      "no longer at its original path; it should be in the system Trash, but Dockyard cannot find its location",
  };
}

function defaultTrashDirs(entry) {
  const uid = process.getuid();
  const dirs = [path.join(os.homedir(), ".Trash")];
  for (const root of [entry.volume?.path, entry.volume?.mountGuess])
    if (root && root !== "/")
      dirs.push(path.join(root, ".Trashes", String(uid)));
  return [...new Set(dirs)];
}

/**
 * Reconciles every `trashing` entry after a crash (contract §2.4). Other
 * entries are returned unchanged. For each changed entry, onEntry(entry) is
 * awaited and the receipt is then removed.
 */
export async function reconcile(
  entries,
  { receiptDir, onEntry, trashDirs } = {},
) {
  if (!receiptDir) throw new TypeError("receiptDir is required");
  const out = [];
  for (const entry of entries) {
    if (entry.state !== "trashing") {
      out.push(entry);
      continue;
    }
    const next = await reconcileEntry(entry, { receiptDir, trashDirs });
    await onEntry?.({ ...next });
    if (next.state === "trashed" || next.state === "not-trashed")
      await dropReceipt(receiptDir, next);
    out.push(next);
  }
  return out;
}

function validName(name) {
  if (
    typeof name !== "string" ||
    !name ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\0")
  )
    throw new TrashError("invalid-name", `invalid name: ${name}`);
}

/**
 * Puts a trashed entry back. Resolves to the updated entry with state
 * "restored", restoredAs, and renamed {from, to} when keep-both applied.
 * Rejects with TrashError(code); err.entry carries an updated entry when the
 * state changed (e.g. "missing").
 *
 * opts.targetDir   default: the original parent directory
 * opts.targetName  default: originalName
 * opts.onEntry     async (entry) => persist; called with each keep-both
 *                  candidate recorded in entry.restoreAttempts BEFORE the
 *                  rename is tried, and with the final state.
 */
export async function restore(input, opts = {}) {
  const {
    onEntry,
    helper = helperPath(),
    maxTries = MAX_KEEP_BOTH_TRIES,
  } = opts;
  const entry = structuredClone(input);
  entry.restoreAttempts ??= [];
  const known = [
    entry.restoredAs,
    ...entry.restoreAttempts,
    entry.originalPath,
  ].filter(Boolean);
  if (entry.state === "restored") {
    if (sameInode(await lstatOrNull(entry.restoredAs), entry)) return entry;
    throw new TrashError(
      "already-restored",
      "entry was already restored and has since moved",
    );
  }
  if (entry.state !== "trashed" && entry.state !== "missing")
    throw new TrashError("not-restorable", `entry state is ${entry.state}`);
  const at = await lstatOrNull(entry.trashPath);
  if (!at) {
    // Put back externally, or a previous restore succeeded before persisting.
    for (const p of known) {
      if (sameInode(await lstatOrNull(p), entry)) {
        const done = finishRestore(entry, p);
        await onEntry?.({ ...done });
        return done;
      }
    }
    entry.state = "missing";
    await onEntry?.({ ...entry });
    throw new TrashError("missing", "no longer in the Trash; cannot restore", {
      entry,
    });
  }
  if (!sameObject(at, entry))
    throw new TrashError(
      "identity-mismatch",
      "object in the Trash is not the trashed item",
    );
  const targetDir = path.resolve(
    opts.targetDir ?? path.dirname(entry.originalPath),
  );
  const name = opts.targetName ?? entry.originalName;
  validName(name);
  const dir = await lstatOrNull(targetDir);
  if (!dir)
    throw new TrashError("parent-missing", `${targetDir} does not exist`);
  if (!dir.isDirectory())
    throw new TrashError(
      "parent-not-directory",
      `${targetDir} is not a folder`,
    );
  if (dir.dev !== at.dev)
    throw new TrashError(
      "cross-filesystem",
      "target is on another volume; not copying",
    );
  for (let n = 1; n <= maxTries; n++) {
    const candidate = path.join(targetDir, keepBothName(name, n, entry.kind));
    if (!entry.restoreAttempts.includes(candidate)) {
      entry.restoreAttempts.push(candidate);
      await onEntry?.({ ...entry });
    }
    const answer = await callHelper(helper, [
      "rename-excl",
      entry.trashPath,
      candidate,
    ]);
    if (
      answer.ok ||
      (answer.code === "helper-crashed" &&
        sameInode(await lstatOrNull(candidate), entry))
    ) {
      if (!sameInode(await lstatOrNull(candidate), entry))
        throw new TrashError(
          "rename-failed",
          `rename reported success but ${candidate} is not the item`,
        );
      const done = finishRestore(entry, candidate, name);
      await onEntry?.({ ...done });
      return done;
    }
    if (answer.code === "exists") continue;
    throw new TrashError(answer.code || "rename-failed", answer.message, {
      errno: answer.errno,
    });
  }
  throw new TrashError(
    "name-exhausted",
    `no free name after ${maxTries} tries`,
  );
}

function finishRestore(entry, restoredAs, name = entry.originalName) {
  const done = {
    ...entry,
    state: "restored",
    restoredAs,
    restoredAt: new Date().toISOString(),
  };
  delete done.errorCode;
  delete done.error;
  const finalName = path.basename(restoredAs);
  if (finalName !== name) done.renamed = { from: name, to: finalName };
  return done;
}

/**
 * Minimal durable store for trash-entries.json ({version, entries}) using
 * store.js writeJSON (temp + fsync + rename + dir fsync). Single process.
 */
export function openEntryStore(file) {
  const data = readJSON(file, { version: 1, entries: [] });
  return {
    file,
    list: () => structuredClone(data.entries),
    get: (id) => structuredClone(data.entries.find((e) => e.entryId === id)),
    put(entry) {
      const i = data.entries.findIndex((e) => e.entryId === entry.entryId);
      const next = structuredClone(entry);
      const before = i === -1 ? null : data.entries[i];
      if (i === -1) data.entries.push(next);
      else data.entries[i] = next;
      try {
        writeJSON(file, data);
      } catch (e) {
        if (i === -1) data.entries.pop();
        else data.entries[i] = before;
        throw e;
      }
    },
  };
}
