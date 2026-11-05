import { ssh, quote, validateTransfer } from "./engine.js";
const runtime = "/srv/pi5-data/private/dockyard-runtime";
const terminal = new Set(["completed", "failed", "stopped", "interrupted"]);
function command(mode, t) {
  const id = t.executionId || t.id;
  if (!/^[a-zA-Z0-9-]+$/.test(id || "")) throw Error("远端执行标识无效");
  return `python3 ${quote(runtime + "/worker.py")} ${mode} ${quote(runtime)} ${quote(runtime + "/rclone")} ${quote(id)}`;
}
function confirmed(state) {
  if (state.status === "completed")
    return { verified: true, remote: true, remoteStatus: "completed" };
  const error = new Error(state.error || "远端任务：" + state.status);
  if (terminal.has(state.status)) error.remoteStatus = state.status;
  throw error;
}
// Reconciliation observes an existing execution; it must never launch a job.
export async function remoteStatus(c, t, { transport = ssh } = {}) {
  if (!t.connection) throw Error("旧任务缺少连接快照，不能使用当前设备查询");
  const state = JSON.parse(await transport(c, command("status", t)));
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
export async function remoteTransfer(
  c,
  t,
  {
    signal,
    onProgress = () => {},
    transport = ssh,
    validate = validateTransfer,
    pollDelayMs = 1500,
  } = {},
) {
  if (!t.connection) throw Error("旧任务缺少连接快照，不能使用当前设备执行");
  try {
    await validate(c, t);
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
      source: t.source.path,
      destination: t.destination.path,
    }),
  });
  while (true) {
    if (signal?.aborted) {
      if (signal.reason === "detach")
        throw Error("已断开查看，远端执行状态待查询");
      const state = JSON.parse(await transport(c, command("cancel", t)));
      if (!terminal.has(state.status))
        throw Error("远端尚未确认停止，请查询执行状态");
      return confirmed(state);
    }
    const state = await remoteStatus(c, t, { transport });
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
