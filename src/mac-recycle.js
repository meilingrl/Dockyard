// Task executors and request validation for Mac recycle / recycle-restore
// (recovery contract v1 §5). Wraps src/mac-trash.js; never deletes anything.
import { lstat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  trash,
  restore,
  reconcile,
  openEntryStore,
  helperPath,
} from "./mac-trash.js";

const TRASH_MESSAGES = {
  "invalid-path": "路径无效",
  "not-found": "原位置已不存在此项目",
  "unsupported-type": "暂不支持符号链接或特殊文件",
  "unsupported-mountpoint": "这是一个卷的挂载点，不能整体移到废纸篓",
  "persist-failed": "回收记录无法保存，未移动此项目",
  "receipt-dir-unavailable": "回收记录目录不可写，未移动此项目",
  "permission-denied": "没有权限移动此项目（检查所在文件夹权限）",
  "read-only-volume": "所在卷为只读",
  "trash-unsupported":
    "此卷不支持废纸篓（如 exFAT、网络卷）；Dockyard 不会改为直接删除",
  "no-space": "空间不足，系统未能移到废纸篓",
  "helper-unavailable": "回收助手不可用（tools/dockyard-trash）",
  "helper-crashed": "回收助手异常退出",
  "located-unknown":
    "已不在原位置，应在系统废纸篓中，但 Dockyard 找不到它的位置",
};
const RESTORE_MESSAGES = {
  "entry-missing": "找不到这条回收记录",
  "not-restorable": "此条目当前状态不能恢复",
  missing: "已不在废纸篓（可能已在 Finder 中清空或移走），无法恢复",
  "identity-mismatch": "废纸篓中同名对象与回收记录不符，未改动",
  "parent-missing": "原文件夹已不存在；Dockyard 不会自动创建上级文件夹",
  "parent-not-directory": "原位置的上级不是文件夹",
  "cross-filesystem": "目标与废纸篓不在同一卷，Dockyard 不跨卷复制",
  "name-exhausted": "同名项目过多（已尝试 999 个名称），未恢复",
  "name-too-long": "自动改名后的名称过长，未恢复",
  "permission-denied": "没有权限写入原文件夹",
  "helper-unavailable": "回收助手不可用（tools/dockyard-trash）",
  "helper-crashed": "回收助手异常退出",
};

const contains = (a, b) => a === b || b.startsWith(a.replace(/\/$/, "") + "/");

export function createMacRecycle({ dir, helper = helperPath(), trashDirs }) {
  const store = openEntryStore(path.join(dir, "trash-entries.json"));
  const receiptDir = path.join(dir, "trash-receipts");
  const homeTrash = path.join(os.homedir(), ".Trash");

  async function reconcileAtStartup() {
    if (!store.list().some((e) => e.state === "trashing")) return [];
    const out = await reconcile(store.list(), {
      receiptDir,
      trashDirs,
      onEntry: (e) => store.put(e),
    });
    return out.filter((e) => e.reconciledBy || e.state === "located-unknown");
  }

  // Rejects the whole request before any task exists; nothing is touched.
  async function validateSources(sources) {
    if (!Array.isArray(sources) || !sources.length || sources.length > 1000)
      throw new Error("请选择 1–1000 个项目");
    if (sources.some((s) => s?.device === "pi"))
      throw new Error(
        "Pi 上的项目暂不能移到废纸篓（将在 B1-remote 提供）；本次未处理任何项目",
      );
    const out = [];
    for (const s of sources) {
      if (s?.device !== "local" || typeof s.path !== "string")
        throw new Error("只支持这台 Mac 上的项目");
      if (!path.isAbsolute(s.path)) throw new Error("需要绝对路径");
      const p = path.posix.normalize(s.path).replace(/(.)\/$/, "$1");
      if (p === "/") throw new Error("不能把根目录移到废纸篓");
      if (contains(homeTrash, p) || /\/\.Trashes(\/|$)/.test(p))
        throw new Error("项目已在废纸篓中：" + p);
      let st;
      try {
        st = await lstat(p);
      } catch (e) {
        if (e.code === "ENOENT") throw new Error("项目不存在：" + p);
        throw e;
      }
      if (!st.isFile() && !st.isDirectory())
        throw new Error("暂不支持符号链接或特殊文件：" + p);
      out.push({ device: "local", path: p });
    }
    for (const a of out)
      for (const b of out)
        if (a !== b && contains(a.path, b.path))
          throw new Error(
            a.path === b.path ? "所选项目重复" : "所选项目互相包含",
          );
    return out;
  }

  function validateEntryIds(entryIds) {
    if (!Array.isArray(entryIds) || !entryIds.length || entryIds.length > 1000)
      throw new Error("请选择 1–1000 个回收条目");
    if (new Set(entryIds).size !== entryIds.length)
      throw new Error("所选回收条目重复");
    for (const id of entryIds) {
      const e = store.get(id);
      if (!e) throw new Error("找不到回收条目：" + id);
      if (e.state !== "trashed")
        throw new Error(`“${e.originalName}”当前不在废纸篓中，不能恢复`);
    }
    return [...entryIds];
  }

  function listEntries({ all = false } = {}) {
    const entries = store
      .list()
      .filter((e) => all || !["restored", "not-trashed"].includes(e.state))
      .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
    const inTrash = entries.filter((e) => e.state === "trashed");
    return {
      entries,
      count: inTrash.length,
      totalSize: inTrash.reduce((s, e) => s + (e.size || 0), 0),
      sizeUnknown: inTrash.filter((e) => e.size == null).length,
      scope: "只包含 Dockyard 移到废纸篓的项目",
    };
  }

  async function runRecycle(
    t,
    {
      signal,
      onItemResult = () => {},
      onProgress = () => {},
      onLog = () => {},
    } = {},
  ) {
    const items = t.sources.map((s, index) => ({
      index,
      source: { device: "local", path: s.path },
      status: "not-started",
    }));
    for (const item of items) onItemResult({ ...item });
    let failed = 0;
    for (const item of items) {
      if (signal?.aborted)
        throw new Error("任务已停止，未处理的项目仍在原位置");
      onProgress({
        phase: "trashing",
        item: item.index + 1,
        items: items.length,
        name: path.basename(item.source.path),
      });
      // Retry never trashes twice: an entry of this task/index settles it.
      const previous = store
        .list()
        .find(
          (e) =>
            e.taskId === t.id &&
            e.index === item.index &&
            e.state !== "not-trashed",
        );
      if (previous) {
        Object.assign(item, settleTrash(previous, true));
        if (item.status === "failed") failed++;
        onItemResult({ ...item });
        continue;
      }
      item.status = "running";
      onItemResult({ ...item });
      const [entry] = await trash([item.source.path], {
        receiptDir,
        helper,
        trashDirs,
        onEntry: (e) => store.put({ ...e, taskId: t.id, index: item.index }),
      });
      if (entry.error && entry.state !== "trashed")
        onLog(`${item.source.path}: ${entry.errorCode} ${entry.error}`);
      Object.assign(item, settleTrash(entry, false));
      if (item.status === "failed") failed++;
      onItemResult({ ...item });
    }
    if (failed)
      throw Object.assign(
        new Error(
          `${failed} 项未移到废纸篓，仍在原位置；其余 ${items.length - failed} 项已在废纸篓，可在 Dockyard 中恢复`,
        ),
        { code: "RECYCLE_PARTIAL" },
      );
    return { count: items.length, trashed: items.length };
  }

  function settleTrash(entry, previous) {
    const base = { entryId: entry.entryId, entryState: entry.state };
    if (["trashed", "restored", "missing"].includes(entry.state))
      return {
        ...base,
        status: "completed",
        target: entry.trashPath
          ? { device: "local", path: entry.trashPath }
          : undefined,
        size: entry.size,
        ...(previous ? { alreadyDone: true } : {}),
        ...(entry.persistError
          ? { warning: "已在废纸篓，但记录写入失败；重启后按回执补记" }
          : {}),
      };
    return {
      ...base,
      status: "failed",
      errorCode: entry.errorCode || entry.state,
      error:
        (TRASH_MESSAGES[entry.errorCode] || "未能移到废纸篓") +
        (entry.state === "located-unknown" ? "" : "；原件未改动"),
    };
  }

  async function runRestore(
    t,
    {
      signal,
      onItemResult = () => {},
      onProgress = () => {},
      onLog = () => {},
    } = {},
  ) {
    const items = t.entryIds.map((entryId, index) => {
      const e = store.get(entryId);
      return {
        index,
        entryId,
        source: { device: "local", path: e?.trashPath || "" },
        originalPath: e?.originalPath,
        status: "not-started",
      };
    });
    for (const item of items) onItemResult({ ...item });
    let failed = 0;
    for (const item of items) {
      if (signal?.aborted)
        throw new Error("任务已停止，未恢复的项目仍在废纸篓");
      // Always the stored entry, never task memory (restoreAttempts matter).
      const entry = store.get(item.entryId);
      onProgress({
        phase: "restoring",
        item: item.index + 1,
        items: items.length,
        name: entry?.originalName,
      });
      item.status = "running";
      onItemResult({ ...item });
      try {
        if (!entry) throw Object.assign(new Error(), { code: "entry-missing" });
        let done;
        try {
          done = await restore(entry, {
            helper,
            onEntry: (e) => store.put(e),
          });
        } catch (e) {
          if (e.code !== "already-restored") throw e;
          done = entry;
        }
        Object.assign(item, {
          status: "completed",
          target: { device: "local", path: done.restoredAs },
          ...(done.renamed ? { renamed: done.renamed } : {}),
        });
      } catch (e) {
        if (!e.code || e instanceof TypeError) throw e;
        failed++;
        onLog(`${entry?.originalPath || item.entryId}: ${e.code} ${e.message}`);
        Object.assign(item, {
          status: "failed",
          errorCode: e.code,
          error:
            (RESTORE_MESSAGES[e.code] || "未能恢复") +
            (["missing", "entry-missing"].includes(e.code)
              ? ""
              : "；项目仍在废纸篓，未改动"),
          errorPath: entry?.originalPath,
        });
      }
      onItemResult({ ...item });
    }
    if (failed)
      throw Object.assign(
        new Error(`${failed} 项未恢复，仍在废纸篓或原处未改动`),
        { code: "RESTORE_PARTIAL" },
      );
    return { count: items.length, restored: items.length };
  }

  return {
    store,
    receiptDir,
    reconcileAtStartup,
    validateSources,
    validateEntryIds,
    listEntries,
    runRecycle,
    runRestore,
  };
}
