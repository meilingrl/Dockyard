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
