// B1-local step 2: recycle / recycle-restore through the API and TaskManager.
// Uses the fake Trash helper (a work/ folder stands in for ~/.Trash) and an
// isolated DOCKYARD_DATA under work/b1-local-api-*; the real Trash is only
// exercised by `npm run test:mac-trash`.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { startServer } from "../src/server.js";
import { trash, openEntryStore } from "../src/mac-trash.js";
import { makeWork, file, folder, snapshot, repo } from "./mac-trash-util.mjs";

const fakeHelper = [
  process.execPath,
  path.join(repo, "tests/mac-trash-fake-helper.mjs"),
];
const works = [];
after(async () => {
  for (const w of works) await rm(w, { recursive: true, force: true });
});

async function setup(label) {
  const { dir, tag } = await makeWork("api-" + label);
  works.push(dir);
  const fakeTrash = path.join(dir, "fake-trash");
  await mkdir(fakeTrash);
  process.env.FAKE_TRASH_DIR = fakeTrash;
  process.env.FAKE_TRASH_MODE = "ok";
  delete process.env.FAKE_TRASH_DELAY_MS;
  const state = path.join(dir, "state");
  return { dir, tag, fakeTrash, state };
}

async function start(state, extra = {}) {
  const app = await startServer({
    dir: state,
    trashHelper: fakeHelper,
    trashDirs: [process.env.FAKE_TRASH_DIR],
    ...extra,
  });
  const headers = {
    "X-Dockyard-Token": app.token,
    "Content-Type": "application/json",
  };
  const call = async (route, body) => {
    const r = await fetch(app.url + "/api/" + route, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  return { app, call };
}
const local = (p) => ({ device: "local", path: p });
const exists = (p) =>
  lstat(p).then(
    () => true,
    () => false,
  );

test("trash 3 items incl. a folder, restart, restore with keep-both; bytes/mode/mtime intact", async () => {
  const { dir, tag, fakeTrash, state } = await setup("flow");
  const home = path.join(dir, "home");
  const a = await file(path.join(home, `a-${tag}.txt`), "alpha", 0o640);
  const b = await file(
    path.join(home, `b-${tag}.bin`),
    Buffer.alloc(5000, 3),
    0o600,
  );
  const photos = await folder(path.join(home, `Photos-${tag}`), tag);
  const before = {
    a: await snapshot(a),
    b: await snapshot(b),
    photos: await snapshot(photos),
  };
  let { app, call } = await start(state);
  try {
    const created = await call("trash", {
      requestId: "trash-" + tag,
      sources: [local(a), local(b), local(photos + "/")],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.kind, "recycle");
    const t = await app.tasks.wait(created.body.id);
    assert.equal(t.status, "completed", t.error);
    assert.deepEqual(
      t.itemResults.map((i) => [i.status, i.entryState]),
      Array(3).fill(["completed", "trashed"]),
    );
    for (const p of [a, b, photos]) assert.equal(await exists(p), false);
    // Replaying the same request returns the same task, no second trash.
    const replay = await call("trash", {
      requestId: "trash-" + tag,
      sources: [local(a), local(b), local(photos)],
    });
    assert.equal(replay.body.id, created.body.id);
  } finally {
    await app.close();
  }
  // Restart: a new server reads the entries from DOCKYARD_DATA.
  ({ app, call } = await start(state));
  try {
    const listing = await call("trash");
    assert.equal(listing.body.count, 3);
    assert.equal(
      listing.body.totalSize,
      5 + 5000 + listing.body.entries.find((e) => e.kind === "directory").size,
    );
    // The original name of `a` is taken meanwhile -> restored as "a-… 2.txt".
    const occupant = await file(a, "someone else", 0o600);
    const occBefore = await snapshot(occupant);
    const ids = listing.body.entries.map((e) => e.entryId);
    const restoreReq = await call("trash/restore", {
      requestId: "restore-" + tag,
      entryIds: ids,
    });
    assert.equal(restoreReq.status, 201, JSON.stringify(restoreReq.body));
    const r = await app.tasks.wait(restoreReq.body.id);
    assert.equal(r.status, "completed", r.error);
    const renamed = r.itemResults.filter((i) => i.renamed);
    assert.deepEqual(
      renamed.map((i) => i.renamed),
      [{ from: `a-${tag}.txt`, to: `a-${tag} 2.txt` }],
    );
    assert.deepEqual(
      await snapshot(path.join(home, `a-${tag} 2.txt`)),
      before.a,
    );
    assert.deepEqual(await snapshot(occupant), occBefore);
    assert.deepEqual(await snapshot(b), before.b);
    assert.deepEqual(await snapshot(photos), before.photos);
    assert.deepEqual(await readdir(fakeTrash), []);
    assert.equal((await call("trash")).body.count, 0);
    // Restoring the same entries again is refused (no longer in the Trash).
    const again = await call("trash/restore", {
      requestId: "restore-again-" + tag,
      entryIds: ids,
    });
    assert.equal(again.status, 400);
  } finally {
    await app.close();
  }
});

test("stop between items leaves the rest untouched; retry never trashes twice", async () => {
  const { dir, tag, fakeTrash, state } = await setup("stop");
  const paths = [];
  for (const n of [1, 2, 3, 4])
    paths.push(await file(path.join(dir, "src", `s${n}-${tag}.txt`), "s" + n));
  process.env.FAKE_TRASH_DELAY_MS = "300";
  const { app, call } = await start(state);
  try {
    const created = await call("trash", {
      requestId: "stop-" + tag,
      sources: paths.map(local),
    });
    // Stop once the first item is done.
    for (;;) {
      const t = app.tasks.get(created.body.id);
      if (t.itemResults[0]?.status === "completed") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await call("stop", { id: created.body.id });
    const stopped = await app.tasks.wait(created.body.id);
    assert.equal(stopped.status, "stopped");
    const done = stopped.itemResults.filter((i) => i.status === "completed");
    const untouched = stopped.itemResults.filter(
      (i) => i.status === "not-started",
    );
    assert.ok(
      done.length >= 1 && done.length <= 2,
      JSON.stringify(stopped.itemResults),
    );
    assert.ok(untouched.length >= 2);
    for (const i of untouched)
      assert.equal(
        await readFile(i.source.path, "utf8"),
        path.basename(i.source.path).slice(0, 2),
      );
    assert.equal((await readdir(fakeTrash)).length, done.length);

    delete process.env.FAKE_TRASH_DELAY_MS;
    await call("retry", { id: created.body.id });
    const retried = await app.tasks.wait(created.body.id);
    assert.equal(retried.status, "completed", retried.error);
    assert.equal(
      retried.itemResults.filter((i) => i.alreadyDone).length,
      done.length,
    );
    const trashed = await readdir(fakeTrash);
    assert.equal(trashed.length, 4, "each item exactly once: " + trashed);
    assert.ok(
      trashed.every((n) => !/ \d+$/.test(n)),
      "no clash copies",
    );
    const entries = openEntryStore(
      path.join(state, "trash-entries.json"),
    ).list();
    assert.equal(entries.filter((e) => e.state === "trashed").length, 4);
  } finally {
    await app.close();
  }
});

test("Pi paths, nested and missing selections are refused before any task", async () => {
  const { dir, tag, state } = await setup("reject");
  const f = await file(path.join(dir, "src", `keep-${tag}.txt`), "keep");
  const { app, call } = await start(state);
  try {
    const pi = await call("trash", {
      sources: [local(f), { device: "pi", path: "/srv/pi5-data/private/x" }],
    });
    assert.equal(pi.status, 400);
    assert.match(pi.body.error, /Pi.*B1-remote/);
    const nested = await call("trash", {
      sources: [local(path.dirname(f)), local(f)],
    });
    assert.match(nested.body.error, /互相包含/);
    const missing = await call("trash", {
      sources: [local(path.join(dir, "nope"))],
    });
    assert.match(missing.body.error, /不存在/);
    assert.equal(app.tasks.list().length, 0);
    assert.equal(await readFile(f, "utf8"), "keep");
  } finally {
    await app.close();
  }
});

test("missing helper fails clearly and leaves every original in place", async () => {
  const { dir, tag, state } = await setup("nohelper");
  const a = await file(path.join(dir, "src", `x-${tag}.txt`), "x");
  const b = await folder(path.join(dir, "src", `Dir-${tag}`), tag);
  const before = [await snapshot(a), await snapshot(b)];
  const { app, call } = await start(state, {
    trashHelper: path.join(dir, "no-such-helper"),
  });
  try {
    const created = await call("trash", { sources: [local(a), local(b)] });
    const t = await app.tasks.wait(created.body.id);
    assert.equal(t.status, "failed");
    assert.equal(t.errorCode, "RECYCLE_PARTIAL");
    assert.deepEqual(
      t.itemResults.map((i) => i.errorCode),
      ["helper-unavailable", "helper-unavailable"],
    );
    assert.match(t.itemResults[0].error, /回收助手不可用.*原件未改动/);
    assert.deepEqual([await snapshot(a), await snapshot(b)], before);
    assert.equal((await call("trash")).body.count, 0);
  } finally {
    await app.close();
  }
});

test("startup reconciles an entry left in `trashing` by a crash", async () => {
  const { dir, tag, fakeTrash, state } = await setup("startup");
  const f = await file(path.join(dir, "src", `crash-${tag}.txt`), "c", 0o604);
  const before = await snapshot(f);
  const store = openEntryStore(path.join(state, "trash-entries.json"));
  // The final entry write fails as if the app died: receipt stays behind.
  const [entry] = await trash([f], {
    receiptDir: path.join(state, "trash-receipts"),
    helper: fakeHelper,
    onEntry: (e) => {
      if (e.state !== "trashing") throw new Error("simulated crash");
      store.put(e);
    },
  });
  assert.ok(entry.persistError);
  assert.equal(openEntryStore(store.file).get(entry.entryId).state, "trashing");
  const { app, call } = await start(state);
  try {
    const listing = await call("trash");
    assert.deepEqual(
      listing.body.entries.map((e) => [e.state, e.reconciledBy, e.trashPath]),
      [["trashed", "receipt", path.join(fakeTrash, `crash-${tag}.txt`)]],
    );
    const r = await call("trash/restore", { entryIds: [entry.entryId] });
    assert.equal((await app.tasks.wait(r.body.id)).status, "completed");
    assert.deepEqual(await snapshot(f), before);
  } finally {
    await app.close();
  }
});

test("restore failure: Trash item removed externally -> missing, nothing else touched", async () => {
  const { dir, tag, fakeTrash, state } = await setup("missing");
  const f = await file(path.join(dir, "src", `gone-${tag}.txt`), "g");
  const { app, call } = await start(state);
  try {
    const c = await call("trash", { sources: [local(f)] });
    await app.tasks.wait(c.body.id);
    const [e] = (await call("trash")).body.entries;
    // "Emptied in Finder": move it out of the fake Trash into work/.
    const { renameExcl } = await import("./mac-trash-util.mjs");
    assert.ok(renameExcl(e.trashPath, path.join(dir, "emptied")).ok);
    const r = await call("trash/restore", { entryIds: [e.entryId] });
    const t = await app.tasks.wait(r.body.id);
    assert.equal(t.status, "failed");
    assert.equal(t.itemResults[0].errorCode, "missing");
    assert.equal((await call("trash")).body.entries[0].state, "missing");
    assert.equal(await exists(f), false);
    assert.deepEqual(await readdir(fakeTrash), []);
  } finally {
    await app.close();
  }
});
