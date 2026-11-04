import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
export const quote = (s) => "'" + String(s).replaceAll("'", "'\\''") + "'";
export function binary(name) {
  const candidates = [
    process.env["DOCKYARD_" + name.toUpperCase()],
    path
      .join(import.meta.dirname, "../tools", name)
      .replace(
        `${path.sep}app.asar${path.sep}`,
        `${path.sep}app.asar.unpacked${path.sep}`,
      ),
    "/opt/homebrew/bin/" + name,
    "/usr/local/bin/" + name,
  ];
  return candidates.find((p) => p && existsSync(p)) || name;
}
export function validateConfig(c) {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(c.host) ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(c.user) ||
    !Number.isInteger(Number(c.port)) ||
    Number(c.port) < 1 ||
    Number(c.port) > 65535
  )
    throw new Error("主机、用户名或端口无效");
  return c;
}
export function sshArgs(c) {
  validateConfig(c);
  return [
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "ConnectTimeout=8",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-p",
    String(c.port),
    `${c.user}@${c.host}`,
  ];
}
export function endpoint(e) {
  if (
    !e ||
    !["local", "pi"].includes(e.device) ||
    typeof e.path !== "string" ||
    !e.path.startsWith("/") ||
    e.path.includes("\0")
  )
    throw new Error("请选择设备和绝对路径");
  return (e.device === "pi" ? "dockyard:" : "") + path.posix.normalize(e.path);
}
export function environment(c) {
  return {
    ...process.env,
    RCLONE_CONFIG_DOCKYARD_TYPE: "sftp",
    RCLONE_CONFIG_DOCKYARD_KNOWN_HOSTS_FILE: path.join(
      os.homedir(),
      ".ssh",
      "known_hosts",
    ),
    RCLONE_CONFIG_DOCKYARD_SSH: ["ssh", ...sshArgs(c)].join(" "),
  };
}
export function run(
  command,
  args,
  { env = process.env, signal, onLine, input, limit = 16 * 1024 * 1024 } = {},
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("任务已停止"));
    let output = "",
      err = "",
      pending = "",
      tooLarge = false,
      stdinError = null;
    const child = spawn(command, args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.on("error", (e) => {
      stdinError = e;
    });
    const abort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", abort, { once: true });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (b) => {
      output += b;
      if (output.length > limit) {
        tooLarge = true;
        child.kill();
      }
    });
    child.stderr.on("data", (b) => {
      err = (err + b).slice(-16000);
      pending += b;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) onLine?.(line);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      if (pending) onLine?.(pending);
      if (tooLarge) return reject(new Error("输出超过限制，请选择更小目录"));
      if (code === 0 && !signal?.aborted && !stdinError) resolve(output);
      else
        reject(
          new Error(
            signal?.aborted
              ? "任务已停止"
              : err.trim() ||
                  stdinError?.message ||
                  `${command} 退出码 ${code}`,
          ),
        );
    });
  });
}
export const ssh = (c, command, options = {}) =>
  run("ssh", [...sshArgs(c), command], options);
export async function listFiles(c, e) {
  return JSON.parse(
    await run(
      binary("rclone"),
      ["lsjson", endpoint(e), "--max-depth", "1", "--no-mimetype"],
      { env: environment(c) },
    ),
  );
}
async function canonical(c, e) {
  endpoint(e);
  if (e.device === "pi") {
    return (
      await ssh(
        c,
        "python3 -c " +
          quote("import os,sys; print(os.path.realpath(sys.argv[1]))") +
          " " +
          quote(e.path),
      )
    ).trim();
  }
  try {
    return await realpath(e.path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return path.join(
      await canonical(c, { device: "local", path: path.dirname(e.path) }),
      path.basename(e.path),
    );
  }
}
export async function validateTransfer(c, t) {
  endpoint(t.source);
  endpoint(t.destination);
  if (t.source.device === t.destination.device) {
    const a = await canonical(c, t.source),
      b = await canonical(c, t.destination);
    if (
      a === b ||
      b.startsWith(a.replace(/\/$/, "") + "/") ||
      a.startsWith(b.replace(/\/$/, "") + "/")
    )
      throw new Error("源目录与目标目录不能相同或互相包含");
  }
}
export async function transfer(
  c,
  t,
  { signal, onProgress = () => {}, onLog = () => {} } = {},
) {
  await validateTransfer(c, t);
  const env = environment(c);
  const log = (line) => {
    try {
      const j = JSON.parse(line);
      if (j.stats) onProgress({ phase: "copying", ...j.stats });
      if (j.level === "error" || j.level === "warning") onLog(j.msg || line);
    } catch {
      onLog(line);
    }
  };
  onProgress({ phase: "copying" });
  await run(
    binary("rclone"),
    [
      "copy",
      endpoint(t.source),
      endpoint(t.destination),
      "--immutable",
      "--checksum",
      "--links",
      "--create-empty-src-dirs",
      "--transfers",
      "2",
      "--checkers",
      "4",
      "--retries",
      "2",
      "--low-level-retries",
      "3",
      "--stats",
      "1s",
      "--stats-log-level",
      "NOTICE",
      "--use-json-log",
      ...(t.bandwidth ? ["--bwlimit", String(t.bandwidth)] : []),
    ],
    { env, signal, onLine: log },
  );
  onProgress({ phase: "verifying" });
  await run(
    binary("rclone"),
    [
      "check",
      endpoint(t.source),
      endpoint(t.destination),
      "--one-way",
      "--download",
      "--links",
      "--checkers",
      "2",
    ],
    { env, signal, onLine: onLog },
  );
  return { verified: true };
}
export async function makeDirectory(c, e) {
  endpoint(e);
  await run(binary("rclone"), ["mkdir", endpoint(e)], { env: environment(c) });
}
