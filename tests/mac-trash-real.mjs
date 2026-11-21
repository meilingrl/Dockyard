// Manual acceptance against the REAL macOS Trash (npm run test:mac-trash).
// Not part of `npm test`: it moves generated fixtures through ~/.Trash.
// Only fixtures under work/b1-local-real-<tag>/ are used; every entry is
// tracked by the trashPath the helper returned and restored back. Nothing
// else in the Trash is listed (TCC forbids it anyway), touched or emptied.
// On failure, every tracked item still in the Trash is rescued into
// <work>/rescued/ and the work dir is kept for inspection.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, lstat, readdir, readFile, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { trash, restore, reconcile, openEntryStore } from "../src/mac-trash.js";
import {
  makeWork,
  file,
  folder,
  snapshot,
  renameExcl,
  repo,
} from "./mac-trash-util.mjs";

const { dir, tag } = await makeWork("real");
const statePath = path.join(dir, "state", "trash-entries.json");
const receiptDir = path.join(dir, "state", "trash-receipts");
const store = openEntryStore(statePath);
const tracked = new Set();
const opts = {
  receiptDir,
  onEntry: (e) => {
    if (e.trashPath) tracked.add(e.trashPath);
    store.put(e);
  },
};
const exists = (p) =>
  lstat(p).then(
    () => true,
    () => false,
  );
const log = (...a) => console.log("•", ...a);

async function check() {
  // 1. file: trash, restore in a NEW process; bytes, mode, mtime.
  const f = await file(
    path.join(dir, "docs", `dockyard-b1-${tag}.txt`),
    `real ${tag}\n`,
    0o604,
  );
  const fSnap = await snapshot(f);
  const [fe] = await trash([f], opts);
  assert.equal(fe.state, "trashed", fe.error);
  assert.ok(
    fe.trashPath.startsWith(path.join(process.env.HOME, ".Trash") + "/"),
    fe.trashPath,
  );
  log("file ->", fe.trashPath, "volume", JSON.stringify(fe.volume));
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { restore, openEntryStore } from ${JSON.stringify(path.join(repo, "src/mac-trash.js"))};
    const store = openEntryStore(${JSON.stringify(statePath)});
    const done = await restore(store.get(${JSON.stringify(fe.entryId)}), { onEntry: (e) => store.put(e) });
    console.log(JSON.stringify(done));`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.equal(JSON.parse(child.stdout).restoredAs, f);
  assert.deepEqual(await snapshot(f), fSnap);
  assert.equal(await exists(fe.trashPath), false);

  // 2. folder with nested and empty dirs.
  const p = await folder(path.join(dir, "home", `Photos-${tag}`), tag);
  const pSnap = await snapshot(p);
  const [pe] = await trash([p], opts);
  assert.equal(pe.state, "trashed", pe.error);
  log("folder ->", pe.trashPath, "size", pe.size);
  // 4. clash: a new folder takes the name -> restored as "Photos-<tag> 2".
  const occupant = await folder(p, tag + "occ");
  const occSnap = await snapshot(occupant);
  const pr = await restore(pe, opts);
  assert.equal(pr.restoredAs, p + " 2");
  assert.deepEqual(await snapshot(pr.restoredAs), pSnap);
  assert.deepEqual(await snapshot(occupant), occSnap);
  log(
    "folder restored as",
    path.basename(pr.restoredAs),
    "; occupant untouched",
  );

  // 3. name clash inside the Trash, then name 2.ext and name 3.ext.
  const name = `clash-${tag}.txt`;
  const [c1, c2, c3] = await trash(
    [
      await file(path.join(dir, "x", name), "first"),
      await file(path.join(dir, "y", name), "second"),
      await file(path.join(dir, "z", name), "third"),
    ],
    opts,
  );
  for (const c of [c1, c2, c3]) assert.equal(c.state, "trashed", c.error);
  assert.equal(new Set([c1.trashPath, c2.trashPath, c3.trashPath]).size, 3);
  log(
    "same name in Trash ->",
    [c1, c2, c3].map((c) => path.basename(c.trashPath)).join(" | "),
  );
  const r1 = await restore(c1, opts);
  const r2 = await restore(c2, { ...opts, targetDir: path.join(dir, "x") });
  const r3 = await restore(c3, { ...opts, targetDir: path.join(dir, "x") });
  assert.deepEqual(
    [r1, r2, r3].map((r) => path.basename(r.restoredAs)),
    [name, `clash-${tag} 2.txt`, `clash-${tag} 3.txt`],
  );
  assert.deepEqual(
    await Promise.all([r1, r2, r3].map((r) => readFile(r.restoredAs, "utf8"))),
    ["first", "second", "third"],
  );
  // Repeat restore of the stored entry: no 4th copy.
  const again = await restore(store.get(c3.entryId), opts);
  assert.equal(again.restoredAs, r3.restoredAs);
  assert.equal(await exists(path.join(dir, "x", `clash-${tag} 4.txt`)), false);

  // 5. crash after the helper answered, before the entry write.
  const crashOne = async (src) => {
    const r = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { trash, openEntryStore } from ${JSON.stringify(path.join(repo, "src/mac-trash.js"))};
      const store = openEntryStore(${JSON.stringify(statePath)});
      await trash([${JSON.stringify(src)}], { receiptDir: ${JSON.stringify(receiptDir)},
        onEntry: (e) => { if (e.state !== "trashing") process.exit(3); store.put(e); } });`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 3, r.stderr);
  };
  const k1 = await file(
    path.join(dir, "crash", `crash-a-${tag}.bin`),
    Buffer.alloc(1000, 7),
    0o600,
  );
  const k2 = await file(
    path.join(dir, "crash", `crash-b-${tag}.bin`),
    Buffer.alloc(10, 8),
    0o600,
  );
  const kSnap = [await snapshot(k1), await snapshot(k2)];
  await crashOne(k1);
  await crashOne(k2);
  let fresh = openEntryStore(statePath);
  const pending = fresh.list().filter((e) => e.state === "trashing");
  assert.equal(pending.length, 2);
  // Lose k2's receipt (our own file) to exercise the ~/.Trash/<name> fallback.
  await unlink(path.join(receiptDir, `${pending[1].entryId}.json`));
  const settled = await reconcile(fresh.list(), {
    receiptDir,
    onEntry: opts.onEntry,
  });
  const [s1, s2] = settled.filter((e) =>
    pending.some((p) => p.entryId === e.entryId),
  );
  assert.deepEqual(
    [s1.state, s1.reconciledBy, s2.state, s2.reconciledBy],
    ["trashed", "receipt", "trashed", "trash-name"],
  );
  log(
    "crash reconcile ->",
    s1.reconciledBy,
    path.basename(s1.trashPath),
    "|",
    s2.reconciledBy,
    path.basename(s2.trashPath),
  );
  for (const [i, s] of [s1, s2].entries()) {
    const r = await restore(s, opts);
    assert.deepEqual(await snapshot(r.restoredAs), kSnap[i]);
  }

  // 6. real system refusal: parent not writable -> not trashed, untouched.
  const ro = await file(path.join(dir, "locked", `locked-${tag}.txt`), "stay");
  await chmod(path.dirname(ro), 0o555);
  try {
    const [le] = await trash([ro], opts);
    assert.equal(le.state, "not-trashed");
    log("locked parent ->", le.errorCode, le.nsCode ?? "");
    assert.equal(await readFile(ro, "utf8"), "stay");
  } finally {
    await chmod(path.dirname(ro), 0o755);
  }
}

let failed = null;
try {
  await check();
} catch (e) {
  failed = e;
}
// Rescue anything of ours still in the Trash, then prove none remains.
for (const e of openEntryStore(statePath).list())
  if (e.trashPath) tracked.add(e.trashPath);
for (const r of await readdir(receiptDir).catch(() => []))
  if (r.endsWith(".json"))
    tracked.add(
      JSON.parse(await readFile(path.join(receiptDir, r), "utf8")).trashPath,
    );
for (const t of tracked) {
  if (await exists(t)) {
    const r = renameExcl(t, path.join(dir, "rescued-" + path.basename(t)));
    console.error("rescued", t, JSON.stringify(r));
  }
}
const left = [];
for (const t of tracked) if (await exists(t)) left.push(t);
console.log(
  `tracked Trash entries: ${tracked.size}; still in Trash: ${left.length}`,
);
if (left.length) console.error("STILL IN TRASH:", left);
if (failed || left.length) {
  console.error(failed);
  console.error("work dir kept:", dir);
  process.exit(1);
}
await rm(dir, { recursive: true, force: true });
console.log("PASS; removed", dir);
