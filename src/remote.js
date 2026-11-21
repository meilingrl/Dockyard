import { ssh, quote, validateTransfer } from "./engine.js";
import { validateSelection } from "./file-operations.js";
const runtime = "/srv/pi5-data/private/dockyard-runtime";
const terminal = new Set(["completed", "failed", "stopped", "interrupted"]);
function command(mode, t) {
  const id = t.executionId || t.id;
  if (!/^[a-zA-Z0-9-]+$/.test(id || "")) throw Error("远端执行标识无效");
  return `python3 ${quote(runtime + "/worker.py")} ${mode} ${quote(runtime)} ${quote(runtime + "/rclone")} ${quote(id)}`;
}
async function protocol(c, t, transport) {
  if (t.protocolVersion !== 2) return;
  let reply;
  try {
    reply = JSON.parse(await transport(c, command("protocol", t)));
  } catch (e) {
    if (/Unexpected|JSON|Unknown worker|IndexError/.test(e.message)) {
      e.code = "PROTOCOL_MISMATCH";
      e.message = "远端 worker 协议不兼容，需要升级至 v2";
    }
    throw e;
  }
  if (reply.protocolVersion !== 2) {
    const e = Error("远端 worker 协议不兼容，需要升级至 v2");
    e.code = "PROTOCOL_MISMATCH";
    throw e;
  }
}
function checkVersion(t, state) {
  if (t.protocolVersion === 2 && state.protocolVersion !== 2) {
    const e = Error("远端 worker 协议不兼容，需要升级至 v2");
    e.code = "PROTOCOL_MISMATCH";
    throw e;
  }
  return state;
}
function confirmed(state) {
  if (state.status === "completed")
    return {
      verified: true,
      remote: true,
      remoteStatus: "completed",
      itemResults: state.itemResults,
    };
  const error = new Error(state.error || "远端任务：" + state.status);
  if (terminal.has(state.status)) error.remoteStatus = state.status;
  error.code = state.errorCode;
  error.errorPath = state.errorPath;
  throw error;
}
// Reconciliation observes an existing execution; it must never launch a job.
export async function remoteStatus(c, t, { transport = ssh } = {}) {
  if (!t.connection) throw Error("旧任务缺少连接快照，不能使用当前设备查询");
  await protocol(c, t, transport);
  const state = checkVersion(
    t,
    JSON.parse(await transport(c, command("status", t))),
  );
  if (state.status === "absent" && t.protocolVersion === 2)
    return {
      status: "interrupted",
      error: "执行端确认此执行标识不存在，可以继续",
      errorCode: "EXECUTION_ABSENT",
    };
  if (!state || typeof state.status !== "string")
    throw Error("远端返回状态无效");
  return {
    ...state,
    phase: state.status === "verifying" ? "verifying" : "copying",
    status:
      state.status === "verifying" || state.status === "queued"
        ? "running"
        : state.status,
    ...(state.status === "completed"
      ? { result: { verified: true, remote: true } }
      : {}),
  };
}
export async function remoteCancel(c, t, { transport = ssh } = {}) {
  if (!t.connection) throw Error("旧任务缺少连接快照，不能使用当前设备停止");
  await protocol(c, t, transport);
  const state = checkVersion(
    t,
    JSON.parse(await transport(c, command("cancel", t))),
  );
  if (state.status === "absent" && t.protocolVersion === 2)
    return { status: "stopped", errorCode: "EXECUTION_ABSENT" };
  return state;
}
export async function remoteTransfer(
  c,
  t,
  {
    signal,
    onProgress = () => {},
    onItemResult = () => {},
    transport = ssh,
    validate,
    pollDelayMs = 1500,
  } = {},
) {
  if (!t.connection) throw Error("旧任务缺少连接快照，不能使用当前设备执行");
  try {
    await protocol(c, t, transport);
    await (
      validate ||
      (t.kind === "selected-copy" ? validateSelection : validateTransfer)
    )(c, t);
  } catch (error) {
    error.remoteStatus = "failed"; // No launch has been sent, so failure is definite.
    throw error;
  }
  // A stop before launch has a definite outcome: no remote execution was sent.
  if (signal?.aborted) {
    const error = new Error("启动前已停止");
    error.remoteStatus = "stopped";
    throw error;
  }
  await transport(c, command("launch", t), {
    input: JSON.stringify({
      id: t.executionId || t.id,
      ...(t.kind === "selected-copy"
        ? {
            kind: t.kind,
            protocolVersion: 2,
            sources: t.sources,
            destination: t.destination,
          }
        : { source: t.source.path, destination: t.destination.path }),
    }),
  });
  while (true) {
    if (signal?.aborted) {
      if (signal.reason === "detach")
        throw Error("已断开查看，远端执行状态待查询");
      const state = await remoteCancel(c, t, { transport });
      for (const item of state.itemResults || []) onItemResult(item);
      if (!terminal.has(state.status))
        throw Error("远端尚未确认停止，请查询执行状态");
      return confirmed(state);
    }
    const state = await remoteStatus(c, t, { transport });
    for (const item of state.itemResults || []) onItemResult(item);
    onProgress({
      phase: state.phase || "copying",
      ...state.progress,
      remote: true,
    });
    if (terminal.has(state.status)) return confirmed(state);
    if (state.status !== "running")
      throw Error("远端执行状态未知，请查询执行状态");
    await new Promise((resolve) => setTimeout(resolve, pollDelayMs));
  }
}
