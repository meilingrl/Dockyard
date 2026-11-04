import { ssh, quote, validateTransfer } from "./engine.js";
const runtime = "/srv/pi5-data/private/dockyard-runtime";
export async function remoteTransfer(
  c,
  t,
  { signal, onProgress = () => {}, onLog = () => {} } = {},
) {
  await validateTransfer(c, t);
  const spec = {
    id: t.id,
    source: t.source.path,
    destination: t.destination.path,
  };
  await ssh(
    c,
    `python3 ${quote(runtime + "/worker.py")} launch ${quote(runtime)} ${quote(runtime + "/rclone")}`,
    { input: JSON.stringify(spec) },
  );
  while (true) {
    if (signal?.aborted) {
      if (signal.reason !== "detach") {
        await ssh(
          c,
          `python3 ${quote(runtime + "/worker.py")} cancel ${quote(runtime)} ${quote(runtime + "/rclone")} ${quote(t.id)}`,
        );
      }
      throw new Error(
        signal.reason === "detach"
          ? "已断开查看，远端任务继续运行"
          : "任务已停止",
      );
    }
    const status = JSON.parse(
      await ssh(
        c,
        `python3 ${quote(runtime + "/worker.py")} status ${quote(runtime)} ${quote(runtime + "/rclone")} ${quote(t.id)}`,
      ),
    );
    onProgress({
      phase: status.status === "verifying" ? "verifying" : "copying",
      ...status.progress,
      remote: true,
    });
    if (status.status === "completed") return { verified: true, remote: true };
    if (["failed", "stopped", "interrupted"].includes(status.status))
      throw new Error(status.error || "远端任务已停止");
    await new Promise((r) => setTimeout(r, 1500));
  }
}
