// Shared fixture helpers for the Mac Trash tests. Fixtures live only under
// <repo>/work/b1-local-<label>-<random>/ and carry the random tag in their
// names so their Trash entries are unambiguous.
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  utimes,
  writeFile,
  chmod,
} from "node:fs/promises";
import path from "node:path";

export const repo = path.join(import.meta.dirname, "..");
export const realHelper = path.join(repo, "tools/dockyard-trash");

export async function makeWork(label) {
  const tag = randomBytes(4).toString("hex");
  const dir = path.join(repo, "work", `b1-local-${label}-${tag}`);
  await mkdir(dir, { recursive: true });
  return { dir, tag };
}

const OLD = new Date("2020-01-02T03:04:05.678Z");
export async function file(p, content, mode = 0o640, mtime = OLD) {
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, content);
  await chmod(p, mode);
  await utimes(p, mtime, mtime);
  return p;
}

// Folder with nested files, an empty dir and preset modes/mtimes.
export async function folder(p, tag) {
  await file(path.join(p, `a-${tag}.txt`), `alpha ${tag}\n`, 0o644);
  await file(path.join(p, "sub", "b.bin"), randomBytes(4096), 0o600);
  await file(path.join(p, "sub", "deeper", ".hidden"), "h", 0o400);
  await mkdir(path.join(p, "empty", "also-empty"), { recursive: true });
  for (const d of ["empty/also-empty", "empty", "sub/deeper", "sub", "."]) {
    const t = new Date("2021-05-06T07:08:09Z");
    await utimes(path.join(p, d), t, t);
  }
  return p;
}

// Relative path -> {type, mode, mtimeNs, sha256}; covers dirs (incl. empty).
export async function snapshot(root) {
  const out = {};
  async function walk(p, rel) {
    const st = await lstat(p, { bigint: true });
    const rec = {
      type: st.isDirectory() ? "dir" : "file",
      mode: Number(st.mode & 0o7777n),
      mtimeNs: String(st.mtimeNs),
    };
    if (!st.isDirectory())
      rec.sha256 = createHash("sha256")
        .update(await readFile(p))
        .digest("hex");
    out[rel] = rec;
    if (st.isDirectory())
      for (const n of (await readdir(p)).sort())
        await walk(path.join(p, n), rel === "." ? n : `${rel}/${n}`);
  }
  await walk(root, ".");
  return out;
}

export function renameExcl(source, target) {
  return JSON.parse(
    spawnSync(realHelper, ["rename-excl", source, target], { encoding: "utf8" })
      .stdout,
  );
}
