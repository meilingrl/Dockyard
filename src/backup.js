import { mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { binary, run } from "./engine.js";
export class Backup {
  constructor(dir, config) {
    this.dir = dir;
    this.config = config;
  }
  env() {
    if (!this.config.repository || !this.config.password)
      throw new Error("请先设置备份仓库和密码");
    return {
      ...process.env,
      RESTIC_REPOSITORY: this.config.repository,
      RESTIC_PASSWORD: this.config.password,
      RESTIC_CACHE_DIR: path.join(this.dir, "restic-cache"),
    };
  }
  call(args, options = {}) {
    return run(binary("restic"), ["--json", ...args], {
      env: this.env(),
      ...options,
    });
  }
  async init() {
    return JSON.parse(await this.call(["init"]));
  }
  async snapshots() {
    return JSON.parse(await this.call(["snapshots"]));
  }
  async backup(source, options = {}) {
    if (!path.isAbsolute(source)) throw new Error("备份源必须是本机绝对路径");
    const output = await this.call(["backup", "--", source], options);
    const rows = output
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    return rows.findLast((r) => r.message_type === "summary") || {};
  }
  async restore(id, target, options = {}) {
    if (!/^[a-f0-9]{8,64}$/.test(id) || !path.isAbsolute(target))
      throw new Error("恢复参数无效");
    try {
      await access(target);
      throw new Error("恢复目标已存在，请选择一个新目录");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    await mkdir(target, { recursive: true, mode: 0o700 });
    return this.call(["restore", id, "--target", target, "--verify"], options);
  }
}
