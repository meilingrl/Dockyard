import { createExplorer } from "./explorer.js";
import { createMonitor } from "./monitor.js";
import { icon } from "./icons.js";
import { taskHTML, patchHTML } from "./tasks.js";
const $ = (s) => document.querySelector(s),
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const token = $("meta[name=session-token]").content;
const api = async (url, body) => {
  const r = await fetch("/api/" + url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "X-Dockyard-Token": token, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error);
  return data;
};
const bytes = (n) => {
  if (!Number.isFinite(n)) return "—";
  if (n < 1024) return n + " B";
  const i = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(1) + " " + ["B", "KB", "MB", "GB", "TB"][i];
};
const pct = (n) => (Number.isFinite(n) ? n.toFixed(1) : "—");
const date = (s) =>
  s ? new Date(s).toLocaleString("zh-CN", { hour12: false }) : "—";
let config,
  page = "files",
  generation = 0,
  refreshing = false;
const paneState = {
  left: { device: "local", path: "" },
  right: { device: "pi", path: "" },
};
function notify(message, error = false) {
  const el = $("#notice");
  el.textContent = message;
  el.hidden = false;
  el.className = error ? "error" : "";
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => (el.hidden = true), error ? 15000 : 4500);
}
function action(fn) {
  return async (e) => {
    const button = e?.currentTarget;
    try {
      if (button?.tagName === "BUTTON") button.disabled = true;
      await fn(e);
    } catch (error) {
      notify(error.message, true);
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  };
}
// Shared modal: Enter submits the form (confirm is the only submit button),
// Esc / 取消 close it, and the running confirm button blocks a second submit.
function dialog(title, html, label, fn, { focusCancel = false } = {}) {
  const box = $("#dialog"),
    form = $("#dialog-form"),
    confirm = $("#dialog-confirm");
  $("#dialog-content").innerHTML = "<h2>" + esc(title) + "</h2>" + html;
  confirm.textContent = label;
  confirm.disabled = false;
  const run = action(async () => {
    await fn();
    box.close();
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    if (confirm.disabled) return;
    run({ currentTarget: confirm });
  };
  $("#dialog-cancel").onclick = () => box.close();
  box.showModal();
  const field = $("#dialog-content").querySelector(
    "input:not([type=hidden]),select,textarea",
  );
  if (field) {
    field.focus();
    field.select?.();
  } else (focusCancel ? $("#dialog-cancel") : confirm).focus();
}
const pages = {
  overview: ["activity", "总览", "设备总览", "设备的状态，正在进行的工作。"],
  files: [
    "folder",
    "文件",
    "文件工作台",
    "在电脑与树莓派之间，浏览和传输文件。",
  ],
  tasks: ["transfer", "任务", "任务中心", "每一次传输，都有清楚的结果。"],
  backup: ["backup", "备份", "版本备份", "保留过去的版本，随时恢复所需内容。"],
  apps: ["apps", "应用", "应用与服务", "进程之外，已有服务的访问入口。"],
  settings: ["settings", "设置", "连接设置", "一次配置，连接你的设备与存储。"],
};
$("#nav").innerHTML = Object.entries(pages)
  .sort(([a], [b]) => (a === "files" ? -1 : b === "files" ? 1 : 0))
  .map(
    ([key, v]) =>
      `<button data-page="${key}" aria-label="${v[1]}">${icon(v[0])}${v[1]}</button>`,
  )
  .join("");
$("#nav").onclick = (e) => {
  const b = e.target.closest("[data-page]");
  if (b) navigate(b.dataset.page);
};
$("#refresh").innerHTML = icon("refresh");
$("#refresh").onclick = action(() => navigate(page));
async function navigate(next) {
  explorer.destroy();
  monitorView.destroy();
  page = next;
  document.body.classList.toggle("monitor-open", next === "overview");
  const seq = ++generation;
  $("#page-title").textContent = pages[page][2];
  $("#page-subtitle").textContent = pages[page][3];
  document
    .querySelectorAll("[data-page]")
    .forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  $("#content").innerHTML =
    '<div class="card"><div class="skeleton"></div></div>';
  try {
    await {
      overview,
      files,
      tasks: tasksPage,
      backup: backupPage,
      apps: appsPage,
      settings,
    }[page](seq);
  } catch (e) {
    if (seq === generation)
      $("#content").innerHTML =
        `<div class="error-inline">${esc(e.message)}</div>`;
  }
}
const explorer = createExplorer({
  api,
  esc,
  bytes,
  notify,
  dialog,
  config: () => config,
  openTask,
  taskAction,
});
const monitorView = createMonitor({ api, esc, bytes });
async function files() {
  await explorer.mount($("#content"));
}
async function overview() {
  await monitorView.mount($("#content"));
}
let selectedTask = null;
const openTaskDetails = new Set();
const taskRequests = new Set();
async function openTask(id) {
  selectedTask = id;
  await navigate("tasks");
}
async function taskAction(kind, id) {
  if (kind === "backup") return navigate("backup");
  if (taskRequests.has(id)) return;
  if (kind === "dismiss")
    // Removing only hides the record; copied files stay. Confirm first.
    return dialog(
      "移出任务列表",
      "<p>只从列表中移除这条记录，已复制到目标位置的文件保持不变，不会被删除。移出后不能再从这里继续或重试。</p>",
      "移出列表",
      async () => {
        await api("dismiss", { id });
        notify("已移出列表，文件未改动。");
        if (page === "tasks") await tasksPage(generation);
      },
      { focusCancel: true },
    );
  taskRequests.add(id);
  let result;
  try {
    result = await api(kind, { id });
  } finally {
    taskRequests.delete(id);
  }
  if (kind === "retry") notify("任务已加入队列，将重新检查已有内容。");
  if (kind === "stop")
    notify(
      {
        stopped: "已确认停止。已写入内容保留。",
        completed: "任务已在停止生效前完成。",
        failed: "执行端已确认任务未完成，请查看详情。",
        interrupted: "执行端已确认任务中断，可查看详情后继续。",
      }[result.status] || "已请求停止，等待执行端确认。",
    );
  if (page === "tasks") await tasksPage(generation);
  return result;
}
async function tasksPage(seq) {
  const [rows, state] = await Promise.all([api("tasks"), api("task-state")]);
  if (seq !== generation) return;
  const groups = [
    [
      "active",
      "正在执行",
      rows.filter(
        (t) =>
          ["running", "cancelling"].includes(t.status) ||
          (t.status === "awaiting-reconciliation" &&
            t.remoteState === "running"),
      ),
    ],
    [
      "queue",
      "等待执行",
      rows
        .filter((t) => t.status === "queued")
        .sort(
          (a, b) =>
            (a.queuePosition || a.queueOrder || 0) -
            (b.queuePosition || b.queueOrder || 0),
        ),
    ],
    [
      "attention",
      "需要处理",
      rows.filter(
        (t) =>
          ["failed", "interrupted", "awaiting-reconciliation"].includes(
            t.status,
          ) &&
          !(
            t.status === "awaiting-reconciliation" &&
            t.remoteState === "running"
          ),
      ),
    ],
    [
      "finished",
      "已结束",
      rows.filter((t) => ["completed", "stopped"].includes(t.status)),
    ],
  ];
  const content = $("#content");
  content.querySelectorAll("details[data-task-details]").forEach((el) => {
    if (el.open) openTaskDetails.add(el.dataset.taskDetails);
    else openTaskDetails.delete(el.dataset.taskDetails);
  });
  patchHTML(
    content,
    `${state.storageError ? `<div data-key="storage-error" class="error-inline">任务记录保存失败，队列已暂停：${esc(state.storageError.message || state.storageError)}</div>` : ""}<div data-key="heading" class="section-head" style="margin-top:0"><h2>${rows.length} 项任务</h2><span>串行执行 · 历史记录保存在本机</span></div>${
      rows.length
        ? groups
            .filter(([, , tasks]) => tasks.length)
            .map(
              ([key, title, tasks]) =>
                `<section data-key="${key}" class="task-group"><h3>${title} <span>${tasks.length}</span></h3>${key === "queue" && rows.some((t) => t.status === "awaiting-reconciliation") ? '<p class="hint">先确认远端任务结果，再执行后续队列。</p>' : ""}${tasks.map((t) => taskHTML(t, { esc, bytes, date })).join("")}</section>`,
            )
            .join("")
        : '<div data-key="empty" class="card empty"><strong>还没有任务</strong>在文件中选中项目，复制后进入目标目录粘贴。</div>'
    }`,
  );
  content.querySelectorAll("details[data-task-details]").forEach((el) => {
    el.open = openTaskDetails.has(el.dataset.taskDetails);
  });
  content.querySelectorAll("[data-task-action]").forEach((el) => {
    el.disabled = taskRequests.has(el.dataset.taskId);
  });
  content.onclick = action(async (event) => {
    const button = event.target.closest("[data-task-action]");
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      await taskAction(button.dataset.taskAction, button.dataset.taskId);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  });
  if (selectedTask) {
    const card = [...content.querySelectorAll("[data-task-card]")].find(
      (el) => el.dataset.taskCard === selectedTask,
    );
    if (card) {
      card.querySelector("details")?.setAttribute("open", "");
      card.scrollIntoView({ block: "center" });
      card.focus({ preventScroll: true });
    }
    selectedTask = null;
  }
}
async function backupPage(seq) {
  $("#content").innerHTML =
    `<div class="hero"><div><h2>为文件留一份历史。</h2><p>由 restic 执行增量备份与恢复。恢复写入新目录。</p></div><span class="pill">VERSIONED BACKUPS</span></div><div class="card"><div class="toolbar"><button id="backup-new" class="primary">备份一个目录</button><button id="backup-init">初始化新仓库</button><button id="backup-refresh">读取快照</button></div><p class="hint">仓库：${esc(config.repository || "尚未设置，请前往设置填写仓库地址和密码")}</p><div id="snapshots"></div></div>`;
  $("#backup-init").onclick = action(async () => {
    await api("backup/init", {});
    notify("备份仓库已初始化");
    await snapshots();
  });
  $("#backup-refresh").onclick = action(snapshots);
  $("#backup-new").onclick = () =>
    dialog(
      "创建版本备份",
      `<label>本机目录</label><input id="backup-source" value="${esc(paneState.left.device === "local" ? paneState.left.path : config.localRoot)}" style="width:100%"><p class="hint">备份到设置中的仓库。不会移动或删除源文件。</p>`,
      "开始备份",
      async () => {
        await api("tasks", {
          kind: "backup",
          requestId: crypto.randomUUID(),
          source: { device: "local", path: $("#backup-source").value },
        });
        await navigate("tasks");
      },
    );
  async function snapshots() {
    const rows = await api("snapshots");
    if (page !== "backup" || seq !== generation) return;
    $("#snapshots").innerHTML = rows.length
      ? `<table><thead><tr><th>时间</th><th>来源</th><th>快照</th><th></th></tr></thead><tbody>${rows
          .reverse()
          .map(
            (s) =>
              `<tr><td>${date(s.time)}</td><td>${esc(s.paths?.join(", "))}</td><td>${esc(s.short_id || s.id.slice(0, 8))}</td><td><button data-restore="${s.id}">恢复</button></td></tr>`,
          )
          .join("")}</tbody></table>`
      : '<div class="empty">仓库还没有快照。</div>';
    document.querySelectorAll("[data-restore]").forEach(
      (b) =>
        (b.onclick = () =>
          dialog(
            "恢复到新目录",
            `<label>本机目标目录（必须尚不存在）</label><input id="restore-target" style="width:100%" value="${esc(config.localRoot + "/Dockyard-Restore-" + Date.now())}"><p class="hint">保留快照中的路径结构，完成后核验恢复内容。</p>`,
            "恢复",
            async () => {
              await api("tasks", {
                kind: "restore",
                requestId: crypto.randomUUID(),
                snapshot: b.dataset.restore,
                destination: {
                  device: "local",
                  path: $("#restore-target").value,
                },
              });
              await navigate("tasks");
            },
          )),
    );
  }
  if (config.repository && config.hasPassword)
    try {
      await snapshots();
    } catch (e) {
      if (seq === generation)
        $("#snapshots").innerHTML =
          '<p class="hint">' + esc(e.message) + "</p>";
    }
}
async function appsPage(seq) {
  $("#content").innerHTML =
    `<div class="section-head" style="margin-top:0"><h2>已有应用界面</h2><button id="app-add">添加入口</button></div><div class="grid" id="apps">${(config.apps || []).map((a) => `<div class="card app-card"><h3>${esc(a.name)}</h3><p>${esc(a.url)}</p><a href="${esc(/^https?:\/\//.test(a.url) ? a.url : "#")}" target="_blank" rel="noreferrer">打开应用 ${icon("external")}</a></div>`).join("") || '<div class="card empty">添加树莓派上已有的 Web 界面。</div>'}</div><div class="section-head"><h2>系统服务</h2><span>读取 systemd 状态与最近日志</span></div><div id="services" class="card">正在读取…</div>`;
  $("#app-add").onclick = () =>
    dialog(
      "添加应用入口",
      '<label>名称</label><input id="app-name" style="width:100%;margin-bottom:15px"><label>Web 地址</label><input id="app-url" style="width:100%" placeholder="http://192.168.2.16:8080">',
      "保存",
      async () => {
        const name = $("#app-name").value,
          url = $("#app-url").value;
        if (!name || !/^https?:\/\//.test(url))
          throw Error("请输入名称与 http/https 地址");
        new URL(url);
        config = await api("config", {
          apps: [...(config.apps || []), { name, url }],
        });
        await navigate("apps");
      },
    );
  try {
    const rows = await api("services");
    if (seq !== generation) return;
    $("#services").classList.add("table-card");
    $("#services").innerHTML =
      `<table><thead><tr><th>服务</th><th>状态</th><th>说明</th><th></th></tr></thead><tbody>${rows.map((s) => `<tr><td>${esc(s.unit)}</td><td>${esc(s.active)}</td><td>${esc(s.description)}</td><td><button data-log="${esc(s.unit)}">日志</button></td></tr>`).join("")}</tbody></table>`;
    document.querySelectorAll("[data-log]").forEach(
      (b) =>
        (b.onclick = action(async () => {
          const d = await api(
            "service-log?unit=" + encodeURIComponent(b.dataset.log),
          );
          dialog(
            b.dataset.log,
            "<pre>" + esc(d.text) + "</pre>",
            "关闭",
            async () => {},
          );
        })),
    );
  } catch (e) {
    if (seq === generation)
      $("#services").innerHTML =
        '<div class="hint">' + esc(e.message) + "</div>";
  }
}
async function settings() {
  const fields = [
    ["host", "树莓派地址"],
    ["user", "SSH 用户"],
    ["port", "SSH 端口"],
    ["remoteRoot", "远端起始目录"],
    ["localRoot", "本机起始目录"],
    ["repository", "restic 仓库地址"],
  ];
  $("#content").innerHTML =
    `<div class="card"><h3>连接与目录</h3><form id="settings-form"><div class="form-grid">${fields.map(([k, label]) => `<div><label for="setting-${k}">${label}</label><input id="setting-${k}" name="${k}" value="${esc(config[k] || "")}" ${k === "port" ? 'type="number"' : ""}></div>`).join("")}<div class="wide"><label for="setting-password">备份密码 ${config.hasPassword ? "（已保存，留空保持原值）" : ""}</label><input id="setting-password" type="password" name="password" autocomplete="new-password"><p class="hint">仓库支持本机绝对路径，或 sftp:用户@主机:/绝对路径。备份密码保存在本机私有配置目录，请另存一份以便换机恢复。</p></div></div><button class="primary">保存设置</button></form></div><div class="section-head"><h2>执行引擎</h2><span>直接使用成熟组件</span></div><div id="engines" class="card">正在检查…</div>`;
  $("#settings-form").onsubmit = action(async (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    values.port = Number(values.port);
    config = await api("config", values);
    $("#device-label").textContent = config.host;
    notify("设置已保存");
  });
  const result = await api("health");
  if (page === "settings")
    $("#engines").innerHTML = result.engines
      .map(
        (e) =>
          `<p><span class="status ${e.ok ? "" : "failed"}">${e.ok ? "可用" : "未找到"}</span> <strong>${esc(e.name)}</strong> <span class="muted">${esc(e.version)}</span></p>`,
      )
      .join("");
}
try {
  config = await api("config");
  paneState.left.path = config.localRoot;
  paneState.right.path = config.remoteRoot;
  $("#device-label").textContent = config.host;
  await navigate("files");
} catch (e) {
  notify(e.message, true);
}
setInterval(async () => {
  if (refreshing || $("#dialog").open || document.hidden) return;
  if (page !== "tasks") return;
  refreshing = true;
  try {
    await tasksPage(generation);
  } catch (error) {
    notify("任务状态暂时无法刷新：" + error.message, true);
  } finally {
    refreshing = false;
  }
}, 5000);
