import { access, lstat, readdir, realpath, statfs } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { binary, endpoint, environment, run, ssh, quote } from "./engine.js";

function validName(name) {
  if (
    typeof name !== "string" ||
    !name ||
    name === "." ||
    name === ".." ||
    /[/\\\x00-\x1f\x7f]/.test(name)
  )
    throw new Error("名称不能包含路径分隔符、控制字符或 . / ..");
  return name;
}
function normalized(e) {
  endpoint(e);
  const p = path.posix.normalize(e.path);
  validName(path.posix.basename(p));
  return { device: e.device, path: p };
}
async function inspect(c, e) {
  endpoint(e);
  if (e.device === "local") {
    const s = await lstat(e.path);
    return {
      path: s.isSymbolicLink() ? e.path : await realpath(e.path),
      directory: s.isDirectory(),
      file: s.isFile(),
      link: s.isSymbolicLink(),
    };
  }
  const script =
    "import os,sys,json,stat; p=sys.argv[1]; s=os.lstat(p); print(json.dumps(dict(path=os.path.realpath(p),directory=stat.S_ISDIR(s.st_mode),file=stat.S_ISREG(s.st_mode),link=stat.S_ISLNK(s.st_mode))))";
  return JSON.parse(
    await ssh(c, "python3 -c " + quote(script) + " " + quote(e.path)),
  );
}
const contains = (a, b) => a === b || b.startsWith(a.replace(/\/$/, "") + "/");
export async function validateSelection(c, t) {
  if (!Array.isArray(t.sources) || !t.sources.length || t.sources.length > 1000)
    throw new Error("请选择 1–1000 个文件或目录");
  endpoint(t.destination);
  const destination = {
    device: t.destination.device,
    path: path.posix.normalize(t.destination.path),
  };
  const dest = await inspect(c, destination);
  if (!dest.directory || dest.link) throw new Error("目标必须是实际目录");
  const names = new Set(),
    items = [];
  for (const raw of t.sources) {
    const source = normalized(raw),
      name = path.posix.basename(source.path);
    if (names.has(name))
      throw new Error("所选项目存在重名，无法粘贴到同一目录");
    names.add(name);
    const info = await inspect(c, source);
    if (info.link || (!info.file && !info.directory))
      throw new Error("暂不支持所选符号链接或特殊文件");
    const target = {
      device: destination.device,
      path: path.posix.join(destination.path, name),
    };
    if (source.device === destination.device) {
      const targetPath = path.posix.join(dest.path, name);
      if (
        contains(info.path, targetPath) ||
        contains(targetPath, info.path) ||
        (info.directory && contains(info.path, dest.path))
      )
        throw new Error("源与目标不能相同或互相包含");
      // An existing target may itself be a symlink to the source or elsewhere.
    }
    try {
      const existing = await inspect(c, target);
      if (
        existing.link ||
        existing.directory !== info.directory ||
        existing.file !== info.file
      )
        throw new Error("目标存在不同类型项目或符号链接，拒绝覆盖");
      if (
        source.device === destination.device &&
        (contains(info.path, existing.path) ||
          contains(existing.path, info.path))
      )
        throw new Error("源与目标不能相同或互相包含");
    } catch (error) {
      // Only an actual missing-path result may be ignored; remote Python reports ENOENT by exception class.
      if (error.code !== "ENOENT" && !/FileNotFoundError:/.test(error.message))
        throw error;
    }
    items.push({ source, target, directory: info.directory });
  }
  return { sources: items.map((x) => x.source), destination, items };
}

const BLOCK = 4096;
// Bytes under a local path (no symlink following), each file rounded up to a 4 KiB
// allocation block; null when too large to walk cheaply.
async function localSize(p, budget = { entries: 20000 }) {
  const s = await lstat(p);
  if (!s.isDirectory())
    return s.isFile() ? Math.ceil(s.size / BLOCK) * BLOCK : 0;
  let total = 0;
  for (const name of await readdir(p)) {
    if (--budget.entries < 0) return null;
    const child = await localSize(path.join(p, name), budget);
    if (child === null) return null;
    total += child;
  }
  return total;
}
// statfs free space overstates what APFS lets an ordinary write use. Measured on
// fresh APFS images by writing until ENOSPC: 7 MiB of the reported free space was
// unwritable on 300 MiB, 21 MiB on 1 GiB, 32 MiB on 4 GiB and 32 MiB on 16 GiB
// (plain write, cp, rclone without clone and rclone's clone path all stop there).
// So a 100 MiB item fails with ~121 MiB "free" on a 1 GiB volume (A4 s8). The
// margin is twice the largest reserve seen, plus the per-file block rounding in
// localSize; it stays small enough not to blame space on a disk with room to spare.
export const NO_SPACE_MARGIN = 64 * 1024 * 1024;
export function lacksSpace({ free, needed, present = 0 }) {
  return free < needed - present + NO_SPACE_MARGIN;
}
// rclone's same-volume clone path on APFS reports permission/space failures as
// "errno -1". Only a positive local check replaces the raw message.
async function diagnoseLocalFailure(item) {
  if (item.target.device !== "local") return null;
  try {
    const parent = path.posix.dirname(item.target.path);
    const dirs = [parent];
    const existing = await lstat(item.target.path).catch(() => null);
    if (existing?.isDirectory()) dirs.push(item.target.path);
    for (const dir of dirs)
      try {
        await access(dir, constants.W_OK);
      } catch (e) {
        if (e.code === "EACCES" || e.code === "EPERM" || e.code === "EROFS")
          return {
            errorCode: "DESTINATION_NOT_WRITABLE",
            error: "目标文件夹不可写，未能写入此项目；已完成的项目保留",
            errorPath: dir,
          };
      }
    if (item.source.device !== "local") return null;
    const needed = await localSize(item.source.path);
    if (needed === null) return null;
    const present = existing ? ((await localSize(item.target.path)) ?? 0) : 0;
    const fs = await statfs(parent);
    const free = Number(fs.bavail) * Number(fs.bsize);
    if (lacksSpace({ free, needed, present }))
      return {
        errorCode: "DESTINATION_NO_SPACE",
        error: "目标磁盘空间不足，未能写入此项目；已完成的项目保留",
        errorPath: parent,
      };
  } catch {
    /* Diagnosis is best effort; fall back to the original error. */
  }
  return null;
}

// Selected-copy is client-attached, including Pi → Pi. TaskManager persists it;
// stop/quit terminates this rclone process and retry rechecks all selected content.
export async function copySelection(
  c,
  t,
  {
    signal,
    onProgress = () => {},
    onLog = () => {},
    onItemResult = () => {},
  } = {},
) {
  if (!Array.isArray(t.sources) || !t.sources.length || t.sources.length > 1000)
    throw new Error("请选择 1–1000 个文件或目录");
  endpoint(t.destination);
  const names = new Set();
  const items = t.sources.map((raw, index) => {
    const source = normalized(raw),
      name = path.posix.basename(source.path);
    if (names.has(name))
      throw new Error("所选项目存在重名，无法粘贴到同一目录");
    names.add(name);
    return {
      index,
      source,
      target: {
        device: t.destination.device,
        path: path.posix.join(t.destination.path, name),
      },
      status: "not-started",
    };
  });
  for (const item of items) onItemResult({ ...item });
  const env = environment(c);
  const log = (line) => {
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      onLog(line);
      return;
    }
    if (j.stats) onProgress({ phase: "copying", ...j.stats });
    if (j.level === "error" || j.level === "warning") onLog(j.msg || line);
  };
  for (let index = 0; index < items.length; index++) {
    if (signal?.aborted) throw new Error("任务已停止");
    const item = items[index];
    item.status = "running";
    onItemResult({ ...item });
    try {
      const { items: validated } = await validateSelection(c, {
        sources: [item.source],
        destination: t.destination,
      });
      const { source, target, directory } = validated[0];
      onProgress({
        phase: "copying",
        item: index + 1,
        items: items.length,
        name: path.posix.basename(source.path),
      });
      // Existing destination objects are never deliberately replaced. Verification
      // below rejects differing content even if size/mtime or remote hashes agree.
      await run(
        binary("rclone"),
        [
          directory ? "copy" : "copyto",
          endpoint(source),
          endpoint(target),
          "--ignore-existing",
          "--links",
          ...(directory ? ["--create-empty-src-dirs"] : []),
          "--transfers",
          "2",
          "--checkers",
          "4",
          "--retries",
          "2",
          "--stats",
          "1s",
          "--stats-log-level",
          "NOTICE",
          "--use-json-log",
        ],
        { env, signal, onLine: log },
      );
      onProgress({ phase: "verifying" });
      const args = [
        "check",
        endpoint(
          directory
            ? source
            : { ...source, path: path.posix.dirname(source.path) },
        ),
        endpoint(
          directory
            ? target
            : { ...target, path: path.posix.dirname(target.path) },
        ),
        "--one-way",
        "--download",
        "--links",
        "--checkers",
        "2",
      ];
      // raw list treats whitespace and # literally, without selecting siblings.
      if (!directory) args.push("--files-from-raw", "-");
      await run(binary("rclone"), args, {
        env,
        signal,
        onLine: onLog,
        ...(!directory
          ? { input: path.posix.basename(source.path) + "\n" }
          : {}),
      });
      item.status = "completed";
      onItemResult({ ...item });
    } catch (caught) {
      let error = caught;
      const diagnosis = signal?.aborted
        ? null
        : await diagnoseLocalFailure(item);
      if (diagnosis) {
        // Keep rclone's raw output in the task log; the main message names the cause.
        onLog("原始错误：" + String(caught.message).slice(0, 4000));
        error = Object.assign(new Error(diagnosis.error), {
          code: diagnosis.errorCode,
          errorPath: diagnosis.errorPath,
          cause: caught,
        });
      }
      item.status = "failed";
      item.error = error.message;
      if (error.code) item.errorCode = error.code;
      if (error.errorPath) item.errorPath = error.errorPath;
      onItemResult({ ...item });
      throw error;
    }
  }
  return {
    verified: true,
    count: items.length,
    clientAttached: true,
    itemResults: items,
  };
}

// Both platforms expose atomic no-replace rename; no check-then-rename fallback.
const renameScript = `import os,sys,ctypes
src,dst=sys.argv[1:]
lib=ctypes.CDLL(None,use_errno=True)
if sys.platform == 'darwin':
 fn=lib.renamex_np
 fn.argtypes=[ctypes.c_char_p,ctypes.c_char_p,ctypes.c_uint]
 result=fn(os.fsencode(src),os.fsencode(dst),4)
elif sys.platform.startswith('linux'):
 fn=lib.renameat2
 fn.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]
 result=fn(-100,os.fsencode(src),-100,os.fsencode(dst),1)
else:
 raise RuntimeError('Atomic no-replace rename is unsupported')
if result != 0:
 error=ctypes.get_errno()
 raise OSError(error,os.strerror(error),dst)
`;
export async function renameItem(c, { source: raw, newName }) {
  const source = normalized(raw);
  validName(newName);
  const target = {
    device: source.device,
    path: path.posix.join(path.posix.dirname(source.path), newName),
  };
  await inspect(c, source);
  if (target.path === source.path) return { ok: true, source: target };
  if (source.device === "local")
    await run("python3", ["-c", renameScript, source.path, target.path]);
  else
    await ssh(
      c,
      "python3 -c " +
        quote(renameScript) +
        " " +
        quote(source.path) +
        " " +
        quote(target.path),
    );
  return { ok: true, source: target };
}
