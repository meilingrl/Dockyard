import { test } from "node:test";
import assert from "node:assert/strict";
import { remoteStatus, remoteTransfer } from "../src/remote.js";
const task = {
  id: "task-id",
  executionId: "attempt-id",
  connection: { host: "fixture", user: "fixture", port: 22 },
  source: { device: "pi", path: "/source" },
  destination: { device: "pi", path: "/target" },
};
test("reconciliation only observes frozen execution, including legacy identity", async () => {
  const calls = [];
  const transport = async (c, command) => {
    calls.push(command);
    return JSON.stringify({ status: "completed" });
  };
  assert.equal(
    (await remoteStatus(task.connection, task, { transport })).status,
    "completed",
  );
  await remoteStatus(
    task.connection,
    { ...task, executionId: undefined },
    { transport },
  );
  assert.match(calls[0], / status .*attempt-id/);
  assert.match(calls[1], / status .*task-id/);
  await assert.rejects(
    remoteStatus({}, { ...task, connection: undefined }, { transport }),
    /连接快照/,
  );
  assert.equal(calls.length, 2);
});
for (const status of ["stopped", "completed", "running", "unreachable"]) {
  test(`remote cancel requires confirmed terminal outcome: ${status}`, async () => {
    const controller = new AbortController(),
      calls = [];
    const transport = async (c, command, options) => {
      calls.push(command);
      if (command.includes(" launch ")) {
        assert.equal(JSON.parse(options.input).id, "attempt-id");
        controller.abort("cancel");
        return "{}";
      }
      assert.match(command, / cancel .*attempt-id/);
      if (status === "unreachable") throw Error("SSH disconnected");
      return JSON.stringify({ status });
    };
    const promise = remoteTransfer(task.connection, task, {
      transport,
      validate: async () => {},
      signal: controller.signal,
      pollDelayMs: 0,
    });
    if (status === "completed")
      assert.equal((await promise).remoteStatus, "completed");
    else
      await assert.rejects(promise, (e) => {
        assert.equal(
          e.remoteStatus,
          status === "stopped" ? "stopped" : undefined,
        );
        return true;
      });
    assert.equal(calls.length, 2);
  });
}
test("detach never sends cancel and a failed launch remains uncertain", async () => {
  const controller = new AbortController(),
    calls = [];
  await assert.rejects(
    remoteTransfer(task.connection, task, {
      validate: async () => {},
      signal: controller.signal,
      transport: async (c, command) => {
        calls.push(command);
        controller.abort("detach");
        return "{}";
      },
    }),
    (e) => !e.remoteStatus && /断开/.test(e.message),
  );
  assert.equal(calls.length, 1);
  await assert.rejects(
    remoteTransfer(task.connection, task, {
      validate: async () => {},
      transport: async () => {
        throw Error("reply lost");
      },
    }),
    (e) => !e.remoteStatus,
  );
});
test("validation failure before launch is definite failure, never uncertain execution", async () => {
  let sent = false;
  await assert.rejects(
    remoteTransfer(task.connection, task, {
      validate: async () => {
        throw Error("source missing");
      },
      transport: async () => {
        sent = true;
      },
    }),
    (error) =>
      error.remoteStatus === "failed" && /source missing/.test(error.message),
  );
  assert.equal(sent, false);
});
