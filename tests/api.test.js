import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import * as s from "../src/server.js";
test("API requires session token and rejects malformed SSH config", async () => {
  assert.equal(typeof s.startServer, "function");
  const dir = await mkdtemp(path.join(tmpdir(), "dockyard-api-"));
  const app = await s.startServer({ dir, port: 0 });
  try {
    assert.equal((await fetch(app.url + "/api/config")).status, 401);
    const headers = {
      "X-Dockyard-Token": app.token,
      "Content-Type": "application/json",
    };
    const config = await (
      await fetch(app.url + "/api/config", { headers })
    ).json();
    assert.ok(!("password" in config));
    const response = await fetch(app.url + "/api/config", {
      method: "POST",
      headers,
      body: JSON.stringify({
        host: "host; touch /tmp/nope",
        user: "pi",
        port: 22,
      }),
    });
    assert.equal(response.status, 400);
    assert.equal(
      (
        await fetch(app.url + "/api/config", {
          headers: { ...headers, Origin: "https://evil.example" },
        })
      ).status,
      403,
    );
  } finally {
    await app.close();
  }
});

test("API queues generated copies, cancels waiting work and replays requests before filesystem preflight", async () => {
  const { mkdir, writeFile, readFile, unlink, access } =
    await import("node:fs/promises");
  const dir = await mkdtemp(path.join(tmpdir(), "dockyard-api-queue-"));
  await mkdir(path.join(dir, "source"));
  await mkdir(path.join(dir, "target"));
  for (const name of ["a", "b", "c"])
    await writeFile(path.join(dir, "source", name), "fixture-" + name);
  const app = await s.startServer({ dir: path.join(dir, "state") });
  const headers = {
    "X-Dockyard-Token": app.token,
    "Content-Type": "application/json",
  };
  const post = async (route, body) => {
    const response = await fetch(app.url + "/api/" + route, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const spec = (name) => ({
    requestId: "copy-" + name,
    sources: [{ device: "local", path: path.join(dir, "source", name) }],
    destination: { device: "local", path: path.join(dir, "target") },
  });
  try {
    const a = await post("paste", spec("a")),
      b = await post("paste", spec("b")),
      c = await post("paste", spec("c"));
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(c.status, 201);
    assert.equal(c.body.status, "queued");
    assert.equal((await post("config", { host: "fixture-host" })).status, 400);
    assert.equal(
      (
        await post("rename", {
          source: spec("a").sources[0],
          newName: "changed",
        })
      ).status,
      400,
    );
    assert.equal(
      (await post("stop", { id: c.body.id })).body.status,
      "stopped",
    );
    assert.equal((await app.tasks.wait(a.body.id)).status, "completed");
    assert.equal((await app.tasks.wait(b.body.id)).status, "completed");
    for (const name of ["a", "b"])
      assert.equal(
        await readFile(path.join(dir, "target", name), "utf8"),
        "fixture-" + name,
      );
    await assert.rejects(access(path.join(dir, "target", "c")));
    await unlink(path.join(dir, "source", "a"));
    const replay = await post("paste", spec("a"));
    assert.equal(replay.status, 201);
    assert.equal(replay.body.id, a.body.id);
    assert.equal(
      (await post("paste", { ...spec("b"), requestId: "copy-a" })).status,
      400,
    );
    assert.equal(app.tasks.list().length, 3);
  } finally {
    await app.close();
  }
});

test("API refuses old backup credentials and remote tasks without frozen connections", async () => {
  const { writeFile } = await import("node:fs/promises");
  const dir = await mkdtemp(path.join(tmpdir(), "dockyard-api-identity-"));
  await writeFile(
    path.join(dir, "config.json"),
    JSON.stringify({
      host: "fixture",
      user: "fixture",
      port: 22,
      localRoot: dir,
      remoteRoot: "/fixture",
      repository: dir + "/repository",
      password: "fixture-secret",
      credentialRevision: "old",
      apps: [],
    }),
  );
  await writeFile(
    path.join(dir, "tasks.json"),
    JSON.stringify([
      {
        id: "backup-old",
        kind: "backup",
        status: "failed",
        credentialRevision: "old",
        repository: dir + "/repository",
        source: { device: "local", path: dir + "/source" },
      },
    ]),
  );
  const app = await s.startServer({ dir });
  const headers = {
    "X-Dockyard-Token": app.token,
    "Content-Type": "application/json",
  };
  const post = async (route, body) =>
    fetch(app.url + "/api/" + route, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  try {
    assert.equal(
      (await post("config", { password: "replacement-secret" })).status,
      200,
    );
    const retry = await post("retry", { id: "backup-old" });
    assert.equal(retry.status, 400);
    assert.match((await retry.json()).error, /凭据/);
    const tasks = await (
      await fetch(app.url + "/api/tasks", { headers })
    ).text();
    assert.ok(
      !tasks.includes("fixture-secret") &&
        !tasks.includes("replacement-secret"),
    );
    app.tasks.tasks.push({
      id: "legacy",
      kind: "transfer",
      status: "awaiting-reconciliation",
      executionOwner: "remote",
      source: { device: "pi", path: "/source" },
      destination: { device: "pi", path: "/target" },
    });
    const state = await (await post("reconcile", { id: "legacy" })).json();
    assert.equal(state.status, "awaiting-reconciliation");
    assert.match(state.error, /连接/);
    assert.equal((await post("config", { host: "another-host" })).status, 400);
    app.tasks.storageError = Error("fixture storage failure");
    const storage = await (
      await fetch(app.url + "/api/task-state", { headers })
    ).json();
    assert.equal(storage.storageError, "fixture storage failure");
  } finally {
    await app.close();
  }
});

test("API dismiss hides finished records and refuses active ones with 400", async () => {
  const { writeFile, readFile } = await import("node:fs/promises");
  const dir = await mkdtemp(path.join(tmpdir(), "dockyard-api-dismiss-"));
  await writeFile(
    path.join(dir, "tasks.json"),
    JSON.stringify([
      { id: "done", kind: "transfer", status: "completed", schemaVersion: 1 },
    ]),
  );
  const app = await s.startServer({ dir });
  const headers = {
    "X-Dockyard-Token": app.token,
    "Content-Type": "application/json",
  };
  const post = async (route, body) => {
    const r = await fetch(app.url + "/api/" + route, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    app.tasks.tasks.push({
      id: "waiting",
      kind: "transfer",
      status: "queued",
      queueOrder: 99,
    });
    const refused = await post("dismiss", { id: "waiting" });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /取消排队/);
    const ok = await post("dismiss", { id: "done" });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.dismissedAt);
    const list = await (await fetch(app.url + "/api/tasks", { headers })).json();
    assert.deepEqual(
      list.map((t) => t.id),
      ["waiting"],
    );
    const stored = JSON.parse(
      await readFile(path.join(dir, "tasks.json"), "utf8"),
    );
    assert.ok(stored.find((t) => t.id === "done").dismissedAt);
    app.tasks.tasks.pop();
  } finally {
    await app.close();
  }
});
