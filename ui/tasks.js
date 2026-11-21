// Shared task language and incremental rendering for the task page and file tray.
const labels = {
  queued: "排队中",
  running: "进行中",
  cancelling: "停止中 · 等待执行端确认",
  completed: "已完成",
  failed: "未完成",
  stopped: "已停止",
  interrupted: "待继续",
  "awaiting-reconciliation": "远端状态待确认",
};
const path = (value) => value?.path || (typeof value === "string" ? value : "");
export const isRecycle = (t) =>
  ["recycle", "recycle-restore"].includes(t?.kind);
const recycleCount = (t) => t.sources?.length || t.entryIds?.length || 0;
// Where a task's items go, for cards and the file tray.
export function taskTarget(t) {
  if (t.kind === "recycle") return "这台 Mac 的废纸篓";
  if (t.kind === "recycle-restore") return "原位置（同名时自动保留两份）";
  return t.destination?.path || t.repository || "备份仓库";
}
export function taskSuccess(t) {
  if (t.kind === "recycle") return "已移到废纸篓，可在 Dockyard 废纸篓中恢复";
  if (t.kind === "recycle-restore") {
    const renamed = (t.itemResults || []).filter((i) => i.renamed).length;
    return renamed ? `已恢复，${renamed} 项因同名已改名` : "已恢复到原位置";
  }
  return ["selected-copy", "transfer"].includes(t.kind)
    ? "内容核验通过"
    : t.kind === "backup"
      ? "快照已保存"
      : "恢复并核验完成";
}
export function taskStatus(t) {
  if (t.status === "queued") return `排队第 ${t.queuePosition || "—"} 项`;
  if (t.status === "awaiting-reconciliation")
    return t.remoteState === "running"
      ? "远端仍在执行"
      : t.remoteState === "offline"
        ? "连接中断 · 远端结果待确认"
        : "远端状态待确认";
  return labels[t.status] || t.status;
}
export function taskAdvice(t) {
  const failed = t.itemResults?.find((i) => i.status === "failed");
  const code = t.errorCode || failed?.errorCode;
  if (isRecycle(t) && ["failed", "interrupted", "stopped"].includes(t.status)) {
    const itemCode = failed?.errorCode;
    if (itemCode === "helper-unavailable")
      return "回收助手不可用，项目未被移动或删除。重新安装 Dockyard 后重试。";
    if (itemCode === "located-unknown")
      return "该项目已不在原位置，应在系统废纸篓中，但 Dockyard 找不到它；可在 Finder 的废纸篓中查找。";
    if (itemCode === "missing")
      return "该项目已不在废纸篓（可能已在 Finder 中清空或移走），无法恢复。";
    if (itemCode === "parent-missing")
      return "原文件夹已不存在。Dockyard 不会自动创建上级文件夹；可先新建该文件夹再重试。";
    return t.kind === "recycle"
      ? "未处理的项目仍在原位置；已移到废纸篓的项目可在 Dockyard 废纸篓中恢复。继续会跳过已移入的项目，不会重复移动。"
      : "未恢复的项目仍在废纸篓；已恢复的项目不会再次恢复。检查原因后重试。";
  }
  if (code === "PROTOCOL_MISMATCH")
    return t.status === "awaiting-reconciliation"
      ? "远端执行器版本不兼容。更新 Dockyard 的 Pi 执行器后重新查询状态。"
      : "远端执行器版本不兼容。更新 Dockyard 的 Pi 执行器后重试任务。";
  if (code === "EXECUTION_ABSENT")
    return "远端已确认没有这次执行。可以重试，重新检查已有目标内容。";
  if (["EEXIST", "CONFLICT", "DESTINATION_CONFLICT"].includes(code))
    return "目标存在同名内容。检查下方路径；可在文件页改名，或选择其他目标重新复制，再重试。";
  if (["EACCES", "EPERM"].includes(code))
    return "目标无法访问。检查目录权限后重试，或选择可写目标重新复制。";
  if (code === "COPY_OR_VERIFY_FAILED")
    return "复制或内容核验未通过，目标可能已有部分内容。检查下方目标路径；如存在不同的同名内容，可改名或选择其他目标重新复制。重试会重新核验，不覆盖已有内容。";
  if (code === "STOPPED")
    return "该项目在停止时尚未核验完成。已有内容保留，继续时重新检查。";
  if (code === "INTERRUPTED")
    return "客户端在处理该项目时退出，目标可能有部分内容。已有内容保留，继续时重新检查，不覆盖不同内容。";
  if (code === "ENOSPC")
    return "目标空间不足。准备足够空间或选择其他目标后重新复制。";
  if (code === "DESTINATION_NOT_WRITABLE")
    return "目标文件夹不可写：检查权限后重试，或选择其他可写目标。已完成的项目保留。";
  if (code === "DESTINATION_NO_SPACE")
    return "目标磁盘空间不足：释放空间后继续，或选择其他目标。已完成的项目保留，继续时重新检查。";
  if (t.status === "awaiting-reconciliation")
    return t.remoteState === "running"
      ? "Pi 正在独立执行。可查询最新进度；关闭窗口不会停止任务。"
      : "连接恢复后查询原任务。确认执行端结果前不会重复启动，也不会显示已停止。";
  if (t.status === "cancelling")
    return "已请求停止，正在等待执行端确认。已经写入的内容会保留。";
  if (["failed", "interrupted", "stopped"].includes(t.status))
    return t.kind === "restore"
      ? "恢复需从备份页重新选择快照，并使用一个尚不存在的新目录。"
      : "检查失败项目和目标内容后重试。已有内容会重新核验，不覆盖不同内容；也可在文件页选择其他目标重新复制。";
  return "";
}
export function taskTitle(t) {
  if (t.kind === "recycle") return `移到废纸篓 · ${recycleCount(t)} 项`;
  if (t.kind === "recycle-restore")
    return `从废纸篓恢复 · ${recycleCount(t)} 项`;
  return t.kind === "backup"
    ? "版本备份"
    : t.kind === "restore"
      ? "恢复备份"
      : t.sources?.length
        ? `${t.sources.length} 项文件`
        : path(t.source).split("/").pop() || "文件传输";
}
export function taskProgress(t, bytes) {
  const p = t.progress || {};
  const phase =
    {
      copying: "正在复制",
      verifying: "正在核验",
      scanning: "正在检查",
      trashing: "正在移到废纸篓",
      restoring: "正在恢复",
    }[p.phase] || "正在执行";
  const current =
    p.name || path(t.itemResults?.find((i) => i.status === "running")?.source);
  return [
    phase,
    p.item ? `第 ${p.item}/${p.items || t.sources?.length || "—"} 项` : "",
    current,
    Number.isFinite(p.bytes)
      ? `${bytes(p.bytes)}${p.totalBytes ? " / " + bytes(p.totalBytes) : ""}`
      : "",
    p.speed ? bytes(p.speed) + "/s" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function taskActions(t, esc) {
  const button = (act, title, cls) =>
    `<button${cls ? ` class="${cls}"` : ""} data-task-action="${act}" data-task-id="${esc(t.id)}">${title}</button>`;
  const remoteAwaiting =
    t.executionOwner === "remote" && t.status === "awaiting-reconciliation";
  const canRequestStop =
    remoteAwaiting &&
    t.connection?.host &&
    t.connection?.user &&
    t.connection?.port;
  return `${["queued", "running"].includes(t.status) || canRequestStop ? button("stop", t.status === "queued" ? "取消排队" : remoteAwaiting && t.remoteState !== "running" ? "请求停止" : "停止") : ""}${t.executionOwner === "remote" && ["running", "cancelling", "awaiting-reconciliation"].includes(t.status) ? button("reconcile", t.remoteState === "offline" ? "重连并查询" : "查询远端状态") : ""}${["failed", "stopped", "interrupted"].includes(t.status) ? button(t.kind === "restore" ? "backup" : "retry", t.kind === "restore" ? "重新选择恢复目录" : "继续 / 重试") : ""}${["completed", "failed", "stopped", "interrupted"].includes(t.status) ? button("dismiss", "移出列表", "secondary") : ""}`;
}
export function taskHTML(t, { esc, bytes, date }) {
  const items = t.itemResults || [],
    done = items.filter((i) => i.status === "completed").length;
  const active =
    t.status === "running" ||
    (t.status === "awaiting-reconciliation" && t.remoteState === "running");
  const progress = t.progress || {},
    ratio = progress.totalBytes
      ? Math.max(
          0,
          Math.min(100, (100 * (progress.bytes || 0)) / progress.totalBytes),
        )
      : 0;
  const details = (key, title, body) =>
    `<details data-key="${key}" data-task-details="${esc(t.id)}:${key}"><summary>${title}</summary>${body}</details>`;
  const doneLabel =
    t.kind === "recycle"
      ? "已移到废纸篓"
      : t.kind === "recycle-restore"
        ? "已恢复"
        : "已核验";
  const itemHTML = (list) =>
    `<ul class="task-items">${list.map((i, index) => `<li data-key="item-${index}"><span class="status ${esc(i.status)}">${esc({ "not-started": isRecycle(t) ? "未处理" : "未执行", running: "处理中", completed: doneLabel, failed: "未完成" }[i.status] || i.status)}</span><div>${esc(t.kind === "recycle-restore" ? i.originalPath || path(i.source) : path(i.source))}${i.target ? `<br><span class="muted">→ ${esc(path(i.target))}</span>` : isRecycle(t) && i.status !== "completed" ? `<br><span class="muted">${t.kind === "recycle" ? "仍在原位置" : "仍在废纸篓"}</span>` : !isRecycle(t) ? `<br><span class="muted">→ ${esc(path(i.target))}</span>` : ""}${i.renamed ? `<p class="task-renamed">同名自动保留两份：${esc(i.renamed.from)} → ${esc(i.renamed.to)}</p>` : ""}${i.status === "failed" ? `<p>${esc(isRecycle(t) && i.error ? i.error : taskAdvice({ ...t, itemResults: [i], errorCode: i.errorCode, status: "failed" }))}</p>` : ""}</div></li>`).join("")}</ul>`;
  const logs = (record) =>
    `<pre>${esc([record.error, ...(record.logs || []), ...(record.itemResults || []).filter((i) => i.error).map((i) => path(i.target) + ": " + i.error)].filter(Boolean).join("\n") || "没有原始日志")}</pre>`;
  const failed = items.find((i) => i.status === "failed");
  const errorPath = t.errorPath || path(failed?.target);
  return `<article class="card task" data-key="${esc(t.id)}" data-task-card="${esc(t.id)}" tabindex="-1"><div class="task-head"><div><span class="task-name">${esc(taskTitle(t))}</span> <span class="status ${esc(t.status)}">${esc(taskStatus(t))}</span></div><div class="task-actions">${taskActions(t, esc)}</div></div><div class="task-path">${esc(
    t.sources?.map((s) => s.path).join(" · ") ||
      (t.kind === "recycle-restore"
        ? items
            .map((i) => i.originalPath)
            .filter(Boolean)
            .join(" · ")
        : "") ||
      path(t.source) ||
      t.snapshot ||
      "",
  )}<br>→ ${esc(taskTarget(t))}</div><div class="task-meta"><span>${esc(date(t.createdAt))}</span><span>${t.executionOwner === "remote" ? "Pi 独立执行" : "由这台 Mac 执行"}</span><span>${t.attemptId ? `第 ${t.attempts || 1} 次尝试` : t.status === "queued" ? "等待开始" : "执行记录"}</span>${t.lastObservedAt ? `<span>远端确认 ${esc(date(t.lastObservedAt))}</span>` : ""}</div>${active ? `<div data-key="progress" class="task-progress"><p>${esc(taskProgress(t, bytes))}</p><div class="bar" aria-label="当前项目字节进度"><i style="width:${ratio}%"></i></div><small>字节进度属于当前项目；完成以内容核验为准。</small></div>` : ""}${t.status === "completed" ? `<p class="task-success">${esc(taskSuccess(t))}</p>` : ""}${taskAdvice(t) ? `<div data-key="advice" class="task-guidance">${esc(taskAdvice(t))}${errorPath ? `<div class="task-conflict-path">待检查路径：${esc(errorPath)}</div>` : ""}</div>` : ""}${isRecycle(t) && t.status !== "completed" && items.length && t.status !== "queued" ? `<p class="task-partial">${t.kind === "recycle" ? `已移到废纸篓 ${done} 项；未移动 ${items.length - done} 项，仍在原位置。` : `已恢复 ${done} 项；未恢复 ${items.length - done} 项，仍在废纸篓。`}</p>` : done && t.status !== "completed" ? `<p class="task-partial">部分成功：${done} / ${items.length} 项已核验，已复制内容保留。</p>` : ""}${items.length ? details("items", `逐项结果 · ${done} / ${items.length} 项${isRecycle(t) ? doneLabel : "已核验"}`, itemHTML(items)) : ""}${t.attemptHistory?.length ? details("history", `历史尝试 · ${t.attemptHistory.length} 次`, t.attemptHistory.map((a, i) => `<section class="task-attempt" data-key="attempt-${esc(a.attemptId || i)}"><h4>第 ${i + 1} 次 · ${esc(taskStatus(a))}</h4><p class="muted">${esc(date(a.startedAt))} → ${esc(date(a.endedAt))}</p>${itemHTML(a.itemResults || [])}${details("history-log-" + i, "原始执行日志", logs(a))}</section>`).join("")) : ""}${t.error || t.logs?.length || failed?.error ? details("logs", "原始执行日志", logs(t)) : ""}</article>`;
}
// Keep unchanged nodes (and details, focus, scroll and text selection) alive on polls.
export function patchHTML(container, html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  function key(n) {
    return n.nodeType === 1 ? n.getAttribute("data-key") : null;
  }
  function patch(parent, fresh) {
    let cursor = parent.firstChild;
    for (const desired of [...fresh.childNodes]) {
      const id = key(desired);
      let node = id
        ? [...parent.childNodes].find((n) => key(n) === id)
        : cursor;
      if (
        !node ||
        node.nodeType !== desired.nodeType ||
        node.nodeName !== desired.nodeName ||
        key(node) !== id
      ) {
        node = desired.cloneNode(true);
        parent.insertBefore(node, cursor);
      } else {
        if (node !== cursor) parent.insertBefore(node, cursor);
        if (node.nodeType === 3) {
          if (node.nodeValue !== desired.nodeValue)
            node.nodeValue = desired.nodeValue;
        } else if (node.nodeType === 1) {
          for (const a of [...node.attributes])
            if (
              !desired.hasAttribute(a.name) &&
              !(node.tagName === "DETAILS" && a.name === "open")
            )
              node.removeAttribute(a.name);
          for (const a of [...desired.attributes])
            if (node.getAttribute(a.name) !== a.value)
              node.setAttribute(a.name, a.value);
          patch(node, desired);
        }
      }
      cursor = node.nextSibling;
    }
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
  }
  patch(container, template.content);
}
