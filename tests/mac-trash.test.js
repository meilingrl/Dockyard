// Mac Trash adapter logic. Runs in `npm test` against a FAKE Trash folder
// under work/ (tests/mac-trash-fake-helper.mjs) so it never touches the real
// ~/.Trash; restores use the real helper's renamex_np(RENAME_EXCL). The same
// flows against the real system Trash: `npm run test:mac-trash`.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
  lstat,
  readdir,
} from "node:fs/promises";
import path from "node:path";
import {
  keepBothName,
  trash,
  restore,
  reconcile,
  openEntryStore,
  TrashError,
} from "../src/mac-trash.js";
import {
  makeWork,
  file,
  folder,
  snapshot,
  renameExcl,
  repo,
} from "./mac-trash-util.mjs";

const fakeHelper = [
  process.execPath,
  path.join(repo, "tests/mac-trash-fake-helper.mjs"),
];
const works = [];
after(async () => {
  for (const w of works) await rm(w, { recursive: true, force: true });
});

async function setup(label, mode = "ok") {
  const { dir, tag } = await makeWork(label);
  works.push(dir);
  const fakeTrash = path.join(dir, "fake-trash");
  await mkdir(fakeTrash);
  process.env.FAKE_TRASH_DIR = fakeTrash;
  process.env.FAKE_TRASH_MODE = mode;
  const store = openEntryStore(path.join(dir, "state", "trash-entries.json"));
  const opts = {
    receiptDir: path.join(dir, "state", "trash-receipts"),
    helper: fakeHelper,
    onEntry: (e) => store.put(e),
    trashDirs: [fakeTrash],
  };
  return { dir, tag, fakeTrash, store, opts };
}

test("keep-both names follow contract §4.1", () => {
  assert.equal(keepBothName("name.ext", 2), "name 2.ext");
  assert.equal(keepBothName("name.ext", 3), "name 3.ext");
  assert.equal(keepBothName("a.tar.gz", 2), "a.tar 2.gz");
  assert.equal(keepBothName(".env", 2), ".env 2");
  assert.equal(keepBothName(".config.json", 2), ".config 2.json");
  assert.equal(keepBothName("IMG 2.jpg", 2), "IMG 2 2.jpg");
  assert.equal(keepBothName("README", 2), "README 2");
  assert.equal(keepBothName("Photos", 2, "directory"), "Photos 2");
  assert.equal(keepBothName("my.app", 2, "directory"), "my.app 2");
  assert.equal(keepBothName("x.txt", 1), "x.txt");
});

test("file: trash, reopen store, restore; bytes, mode and mtime survive", async () => {
  const { dir, tag, store, opts } = await setup("file");
  const src = await file(
    path.join(dir, "src", `doc-${tag}.txt`),
    `hello ${tag}\n`,
    0o604,
  );
  const before = await snapshot(src);
  const [entry] = await trash([src], opts);
  assert.equal(entry.state, "trashed");
  assert.equal(entry.kind, "file");
  assert.equal(entry.size, before["."] && Buffer.byteLength(`hello ${tag}\n`));
  assert.equal(entry.originalName, `doc-${tag}.txt`);
  await assert.rejects(lstat(src), { code: "ENOENT" });
  assert.deepEqual(await snapshot(entry.trashPath), before);
  assert.deepEqual(
    await readdir(opts.receiptDir),
    [],
    "receipt dropped once persisted",
  );
  const reopened = openEntryStore(store.file).get(entry.entryId);
  assert.equal(reopened.state, "trashed");
  const done = await restore(reopened, opts);
  assert.equal(done.state, "restored");
  assert.equal(done.restoredAs, src);
  assert.equal(done.renamed, undefined);
  assert.deepEqual(await snapshot(src), before);
  assert.equal(openEntryStore(store.file).get(entry.entryId).state, "restored");
  // Repeat with the stored entry: no extra copy.
  const again = await restore(
    openEntryStore(store.file).get(entry.entryId),
    opts,
  );
  assert.equal(again.restoredAs, src);
  assert.deepEqual(await readdir(path.dirname(src)), [`doc-${tag}.txt`]);
});

test("folder clash: restored as 'Photos 2', existing folder untouched, never merged", async () => {
  const { dir, tag, opts } = await setup("folder");
  const photos = await folder(path.join(dir, "home", "Photos"), tag);
  const before = await snapshot(photos);
  const [entry] = await trash([photos], opts);
  assert.equal(entry.state, "trashed");
  assert.equal(entry.kind, "directory");
  assert.ok(entry.size > 4096);
  const existing = await folder(path.join(dir, "home", "Photos"), tag + "x");
  await writeFile(path.join(existing, "newer.txt"), "keep me");
  const existingBefore = await snapshot(existing);
  const done = await restore(entry, opts);
  assert.equal(done.restoredAs, path.join(dir, "home", "Photos 2"));
  assert.deepEqual(done.renamed, { from: "Photos", to: "Photos 2" });
  assert.deepEqual(await snapshot(done.restoredAs), before);
  assert.deepEqual(await snapshot(existing), existingBefore);
});

test("name clash inside the Trash, then restore as name 2.ext and name 3.ext", async () => {
  const { dir, tag, opts } = await setup("clash");
  const name = `report-${tag}.txt`;
  const a = await file(path.join(dir, "one", name), "A");
  const b = await file(path.join(dir, "two", name), "B");
  const [ea, eb] = await trash([a, b], opts);
  assert.notEqual(ea.trashPath, eb.trashPath);
  const occupant = await file(path.join(dir, "one", name), "occupant", 0o600);
  const occBefore = await snapshot(occupant);
  const ra = await restore(ea, opts);
  assert.equal(path.basename(ra.restoredAs), `report-${tag} 2.txt`);
  assert.deepEqual(ra.renamed, { from: name, to: `report-${tag} 2.txt` });
  const rb = await restore(eb, { ...opts, targetDir: path.join(dir, "one") });
  assert.equal(path.basename(rb.restoredAs), `report-${tag} 3.txt`);
  assert.equal(await readFile(ra.restoredAs, "utf8"), "A");
  assert.equal(await readFile(rb.restoredAs, "utf8"), "B");
  assert.deepEqual(await snapshot(occupant), occBefore);
  assert.deepEqual(
    rb.restoreAttempts.map((p) => path.basename(p)),
    [name, `report-${tag} 2.txt`, `report-${tag} 3.txt`],
  );
});

test("name-exhausted after the try limit leaves the item in the Trash", async () => {
  const { dir, tag, opts } = await setup("exhaust");
  const src = await file(path.join(dir, "d", `x-${tag}`), "x");
  const [e] = await trash([src], opts);
  await file(src, "1");
  await file(path.join(dir, "d", `x-${tag} 2`), "2");
  await assert.rejects(restore(e, { ...opts, maxTries: 2 }), {
    code: "name-exhausted",
  });
  assert.ok(await lstat(e.trashPath));
  await restore(e, { ...opts, targetName: `x-${tag}-back` });
});

test("helper failure or missing helper: original untouched, nothing deleted", async () => {
  const { dir, tag, opts } = await setup("fail", "fail");
  const src = await file(path.join(dir, `f-${tag}.txt`), "keep");
  const before = await snapshot(src);
  const [e1] = await trash([src], opts);
  assert.equal(e1.state, "not-trashed");
  assert.equal(e1.errorCode, "permission-denied");
  const [e2] = await trash([src], {
    ...opts,
    helper: path.join(dir, "no-such-helper"),
  });
  assert.equal(e2.state, "not-trashed");
  assert.equal(e2.errorCode, "helper-unavailable");
  const [e3] = await trash([src], {
    ...opts,
    receiptDir: opts.receiptDir,
    onEntry: () => {
      throw new Error("disk full");
    },
  });
  assert.equal(e3.errorCode, "persist-failed");
  assert.deepEqual(await snapshot(src), before);
});

test("rejects relative paths, symlinks and missing sources before trashing", async () => {
  const { dir, tag, opts } = await setup("reject");
  const link = path.join(dir, `link-${tag}`);
  await symlink("/etc/hosts", link);
  const res = await trash(["relative/x", link, path.join(dir, "nope")], opts);
  assert.deepEqual(
    res.map((e) => e.errorCode),
    ["invalid-path", "unsupported-type", "not-found"],
  );
  assert.ok((await lstat(link)).isSymbolicLink());
});

test("restore errors: missing, identity-mismatch, parent-missing, not-restorable", async () => {
  const { dir, tag, opts } = await setup("restore-errors");
  const [a, b, c] = await trash(
    [
      await file(path.join(dir, "p", `a-${tag}`), "a"),
      await file(path.join(dir, "p", `b-${tag}`), "b"),
      await file(path.join(dir, "q", `c-${tag}`), "c"),
    ],
    opts,
  );
  // missing: moved out of the Trash by someone else (kept under work/).
  assert.ok(renameExcl(a.trashPath, path.join(dir, "elsewhere-a")).ok);
  const err = await restore(a, opts).catch((e) => e);
  assert.ok(err instanceof TrashError);
  assert.equal(err.code, "missing");
  assert.equal(err.entry.state, "missing");
  // identity-mismatch: a different object now sits at trashPath.
  assert.ok(renameExcl(b.trashPath, path.join(dir, "elsewhere-b")).ok);
  await file(b.trashPath, "b");
  await assert.rejects(restore(b, opts), { code: "identity-mismatch" });
  // parent-missing: no ancestors are created.
  await rm(path.join(dir, "q"), { recursive: true });
  await assert.rejects(restore(c, opts), { code: "parent-missing" });
  assert.ok(await lstat(c.trashPath));
  await assert.rejects(restore({ ...c, state: "located-unknown" }, opts), {
    code: "not-restorable",
  });
  // externally put back at the original path -> restored, no rename.
  await mkdir(path.join(dir, "q"));
  assert.ok(renameExcl(c.trashPath, c.originalPath).ok);
  const ext = await restore(c, opts);
  assert.equal(ext.restoredAs, c.originalPath);
});

// Main process dies after the helper answered but before the final entry
// write (contract §8.1 case 5). Runs in a child so the exit is real.
function crashAfterHelper(src, statePath, receiptDir, env) {
  const script = `
    import { trash, openEntryStore } from ${JSON.stringify(path.join(repo, "src/mac-trash.js"))};
    const store = openEntryStore(${JSON.stringify(statePath)});
    await trash([${JSON.stringify(src)}], { receiptDir: ${JSON.stringify(receiptDir)}, helper: ${JSON.stringify(env.helper)},
      onEntry: (e) => { if (e.state !== "trashing") process.exit(3); store.put(e); } });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, ...env.vars },
    encoding: "utf8",
  });
  assert.equal(r.status, 3, r.stderr);
}

test("crash recovery: receipt, original, Trash-name fallback, located-unknown", async () => {
  const { dir, tag, fakeTrash, opts } = await setup("crash");
  const statePath = path.join(dir, "state", "trash-entries.json");
  const vars = { FAKE_TRASH_DIR: fakeTrash, FAKE_TRASH_MODE: "ok" };
  // 1. receipt present
  const s1 = await file(path.join(dir, "c", `one-${tag}.txt`), "1");
  const snap1 = await snapshot(s1);
  crashAfterHelper(s1, statePath, opts.receiptDir, {
    helper: fakeHelper,
    vars,
  });
  // 2. helper never ran past trashing (original intact)
  const s2 = await file(path.join(dir, "c", `two-${tag}.txt`), "2");
  crashAfterHelper(s2, statePath, opts.receiptDir, {
    helper: fakeHelper,
    vars: { ...vars, FAKE_TRASH_MODE: "fail" },
  });
  // 3. helper killed after moving, before the receipt -> found by name
  const s3 = await file(path.join(dir, "c", `three-${tag}.txt`), "3");
  crashAfterHelper(s3, statePath, opts.receiptDir, {
    helper: fakeHelper,
    vars: { ...vars, FAKE_TRASH_MODE: "crash-before-receipt" },
  });
  // 4. same, but the system name differs (clash) -> located-unknown
  await file(
    path.join(fakeTrash, `four-${tag}.txt`),
    "occupies the plain name",
  );
  const s4 = await file(path.join(dir, "c", `four-${tag}.txt`), "4");
  crashAfterHelper(s4, statePath, opts.receiptDir, {
    helper: fakeHelper,
    vars: { ...vars, FAKE_TRASH_MODE: "crash-before-receipt" },
  });

  const store = openEntryStore(statePath);
  // The in-process trash() for 3/4 already reconciled helper-crashed, but the
  // child died before persisting; stored entries are all still `trashing`.
  assert.deepEqual(
    store.list().map((e) => e.state),
    ["trashing", "trashing", "trashing", "trashing"],
  );
  const out = await reconcile(store.list(), {
    receiptDir: opts.receiptDir,
    trashDirs: [fakeTrash],
    onEntry: (e) => store.put(e),
  });
  assert.deepEqual(
    out.map((e) => [e.state, e.reconciledBy]),
    [
      ["trashed", "receipt"],
      ["not-trashed", "original"],
      ["trashed", "trash-name"],
      ["located-unknown", undefined],
    ],
  );
  const reread = openEntryStore(statePath).list();
  assert.equal(reread[0].trashPath, path.join(fakeTrash, `one-${tag}.txt`));
  assert.deepEqual(
    await readdir(opts.receiptDir),
    [],
    "receipts of settled entries dropped",
  );
  const r1 = await restore(reread[0], opts);
  assert.deepEqual(await snapshot(r1.restoredAs), snap1);
  await restore(reread[2], opts);
  assert.equal(await readFile(s2, "utf8"), "2");
  assert.equal(await readFile(s3, "utf8"), "3");
  // located-unknown: the object exists (in the fake Trash as "four-… 2"), untouched.
  assert.equal(
    await readFile(path.join(fakeTrash, `four-${tag}.txt 2`), "utf8"),
    "4",
  );
});
