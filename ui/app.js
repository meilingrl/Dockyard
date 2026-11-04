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
const labels = {
  completed: "已完成",
  running: "进行中",
  failed: "未完成",
  interrupted: "待继续",
  stopped: "已停止",
  queued: "等待中",
};
let config,
  page = "overview",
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
function dialog(title, html, label, fn) {
  $("#dialog-content").innerHTML = "<h2>" + esc(title) + "</h2>" + html;
  $("#dialog-confirm").textContent = label;
  $("#dialog-confirm").onclick = action(async () => {
    await fn();
    $("#dialog").close();
  });
  $("#dialog").showModal();
}
const pages = {
  overview: ["◫", "总览", "设备总览", "设备的状态，正在进行的工作。"],
  files: ["▱", "文件", "文件工作台", "在电脑与树莓派之间，浏览和传输文件。"],
  tasks: ["⇄", "任务", "任务中心", "每一次传输，都有清楚的结果。"],
  backup: ["◷", "备份", "版本备份", "保留过去的版本，随时恢复所需内容。"],
  apps: ["▦", "应用", "应用与服务", "进程之外，已有服务的访问入口。"],
  settings: ["⚙", "设置", "连接设置", "一次配置，连接你的设备与存储。"],
};
$("#nav").innerHTML = Object.entries(pages)
  .map(
    ([key, v]) =>
      `<button data-page="${key}" aria-label="${v[1]}"><span class="nav-icon" aria-hidden="true">${v[0]}</span>${v[1]}</button>`,
  )
  .join("");
$("#nav").onclick = (e) => {
  const b = e.target.closest("[data-page]");
  if (b) navigate(b.dataset.page);
};
$("#refresh").onclick = action(() => navigate(page));
async function navigate(next) {
  page = next;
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
function processTable(data) {
  return `<div class="section-head"><h2>运行中的进程</h2><span>按 CPU 占用排序 · 最多 30 项</span></div><div class="card table-card"><table><thead><tr><th>进程名称</th><th>PID</th><th>CPU</th><th>内存</th><th>状态</th></tr></thead><tbody>${(
    data.processes || []
  )
    .sort((a, b) => (b.cpu_percent || 0) - (a.cpu_percent || 0))
    .slice(0, 30)
    .map(
      (p) =>
        `<tr><td>${esc(p.name)}</td><td class="muted">${p.pid}</td><td>${pct(p.cpu_percent)}%</td><td>${pct(p.memory_percent)}%</td><td>${esc(p.status)}</td></tr>`,
    )
    .join("")}</tbody></table></div>`;
}
async function overview(seq) {
  if (!$("#monitor"))
    $("#content").innerHTML =
      `<div class="hero"><div><h2>一个窗口，连接你的设备。</h2><p>${esc(config.user)}@${esc(config.host)} · 通过已有 SSH 密钥连接</p></div><span class="pill">RASPBERRY PI</span></div><div id="monitor"><div class="card"><div class="skeleton"></div><p class="hint">正在读取设备状态…</p></div></div>`;
  try {
    const d = await api("monitor");
    if (seq !== generation) return;
    $("#connection-dot").classList.remove("offline");
    const disk =
      (d.fs || []).find((f) => f.mnt_point === "/srv/pi5-data") ||
      (d.fs || [])[0] ||
      {};
    $("#monitor").innerHTML =
      `<div class="grid"><div class="card"><div class="metric-label">处理器使用率</div><div class="metric">${pct(d.cpu?.total)}<small>%</small></div><div class="metric-note">${esc(d.system?.linux_distro || d.system?.os_name || "Linux")} · ${esc(d.system?.hostname || "pi5")}</div><div class="bar"><i style="width:${Math.min(100, d.cpu?.total || 0)}%"></i></div></div><div class="card"><div class="metric-label">内存使用率</div><div class="metric">${pct(d.mem?.percent)}<small>%</small></div><div class="metric-note">${bytes(d.mem?.used)} / ${bytes(d.mem?.total)}</div><div class="bar"><i style="width:${Math.min(100, d.mem?.percent || 0)}%"></i></div></div><div class="card"><div class="metric-label">数据磁盘可用空间</div><div class="metric">${bytes(disk.free ?? disk.size - disk.used)}</div><div class="metric-note">${esc(disk.mnt_point || "—")} · 共 ${bytes(disk.size)}</div><div class="bar"><i style="width:${Math.min(100, disk.percent || 0)}%"></i></div></div></div>${processTable(d)}`;
  } catch (e) {
    if (seq !== generation) return;
    $("#connection-dot").classList.add("offline");
    $("#monitor").innerHTML =
      `<div class="error-inline">尚未读取到监控数据：${esc(e.message)}<br>文件传输与备份仍可独立使用。监控需要树莓派上的 Glances 服务。</div>`;
  }
}
function paneHTML(side, title) {
  const p = paneState[side];
  return `<div class="card pane"><div class="pane-head"><div class="pane-title"><strong>${title}</strong><select id="${side}-device" aria-label="${title}设备"><option value="local" ${p.device === "local" ? "selected" : ""}>这台电脑</option><option value="pi" ${p.device === "pi" ? "selected" : ""}>树莓派</option></select></div><div class="path-row"><button id="${side}-up" title="上一级">↑</button><input id="${side}-path" value="${esc(p.path)}" aria-label="${title}路径"><button id="${side}-go">前往</button></div></div><div class="file-list" id="${side}-list"><div class="empty">正在读取…</div></div><div class="pane-footer"><span id="${side}-count">按目录浏览</span><button id="${side}-mkdir" style="float:right;padding:2px 7px;font-size:10px">新建目录</button></div></div>`;
}
async function files(seq) {
  $("#content").innerHTML =
    `<div class="toolbar"><button class="primary" id="copy-right">左侧 → 右侧</button><button id="copy-left">右侧 → 左侧</button><span class="spacer"></span><span class="toolbar-note">复制当前目录内容 · 完成后核验</span></div><div class="panes">${paneHTML("left", "左侧位置")}${paneHTML("right", "右侧位置")}</div><p class="hint">双击文件夹进入。已有不同内容的同名文件会保留并报告冲突。源文件始终保留。</p>`;
  for (const side of ["left", "right"]) {
    const load = () => loadPane(side, seq);
    $("#" + side + "-go").onclick = action(load);
    $("#" + side + "-path").onkeydown = (e) => {
      if (e.key === "Enter") action(load)();
    };
    $("#" + side + "-device").onchange = () => {
      $("#" + side + "-path").value =
        $("#" + side + "-device").value === "local"
          ? config.localRoot
          : config.remoteRoot;
      action(load)();
    };
    $("#" + side + "-up").onclick = action(async () => {
      $("#" + side + "-path").value =
        $("#" + side + "-path")
          .value.replace(/\/+$/, "")
          .replace(/\/[^/]*$/, "") || "/";
      await load();
    });
    $("#" + side + "-mkdir").onclick = () =>
      dialog(
        "新建目录",
        '<label>目录名称</label><input id="new-folder" style="width:100%" autofocus>',
        "创建",
        async () => {
          const name = $("#new-folder").value;
          if (!name || name.includes("/") || name === "." || name === "..")
            throw Error("请输入单层目录名称");
          await api("mkdir", {
            ...paneState[side],
            path: paneState[side].path.replace(/\/$/, "") + "/" + name,
          });
          await load();
        },
      );
    load();
  }
  $("#copy-right").onclick = () => copyDialog("left", "right");
  $("#copy-left").onclick = () => copyDialog("right", "left");
}
const loadIds = { left: 0, right: 0 };
async function loadPane(side, seq) {
  const id = ++loadIds[side];
  const device = $("#" + side + "-device").value,
    folder = $("#" + side + "-path").value;
  paneState[side] = { device, path: folder };
  $("#" + side + "-list").innerHTML = '<div class="empty">正在读取…</div>';
  try {
    const rows = await api(
      "files?device=" + device + "&path=" + encodeURIComponent(folder),
    );
    if (seq !== generation || id !== loadIds[side]) return;
    rows.sort(
      (a, b) =>
        Number(b.IsDir) - Number(a.IsDir) || a.Name.localeCompare(b.Name),
    );
    const list = $("#" + side + "-list");
    list.innerHTML = rows.length
      ? rows
          .map(
            (f, i) =>
              `<button class="file-row" data-index="${i}" title="${esc(f.Name)}"><span class="file-icon">${f.IsDir ? "▰" : "▤"}</span><span class="file-name">${esc(f.Name)}</span><span class="file-size">${f.IsDir ? "文件夹" : bytes(f.Size)}</span></button>`,
          )
          .join("")
      : '<div class="empty"><strong>这个目录还是空的</strong>可以将另一侧的文件复制到这里。</div>';
    list.ondblclick = (e) => {
      const el = e.target.closest("[data-index]");
      if (!el) return;
      const f = rows[el.dataset.index];
      if (f.IsDir) {
        $("#" + side + "-path").value =
          folder.replace(/\/$/, "") + "/" + f.Name;
        loadPane(side, seq);
      } else notify("当前版本按目录传输；文件预览将沿用现有应用入口。");
    };
    $("#" + side + "-count").textContent = rows.length + " 个项目";
  } catch (e) {
    if (seq === generation && id === loadIds[side])
      $("#" + side + "-list").innerHTML =
        '<div class="error-inline">' + esc(e.message) + "</div>";
  }
}
function copyDialog(from, to) {
  const source = { ...paneState[from] },
    destination = { ...paneState[to] };
  dialog(
    "确认传输方向",
    `<label>源目录 · ${source.device === "local" ? "这台电脑" : "树莓派"}</label><div class="dialog-path">${esc(source.path)}</div><label>目标目录 · ${destination.device === "local" ? "这台电脑" : "树莓派"}</label><div class="dialog-path">${esc(destination.path)}</div><p class="hint">复制源目录内的内容到目标目录，随后逐文件读取核验。不会删除源文件或覆盖冲突文件。</p>`,
    "开始复制并核验",
    async () => {
      await api("tasks", { kind: "transfer", source, destination });
      await navigate("tasks");
    },
  );
}
function taskHTML(t) {
  const progress = t.progress || {},
    ratio = progress.totalBytes
      ? Math.min(100, (100 * progress.bytes) / progress.totalBytes)
      : 0;
  return `<div class="card task"><div class="task-head"><div><span class="task-name">${t.kind === "backup" ? "版本备份" : t.kind === "restore" ? "恢复备份" : "文件传输"}</span> <span class="status ${t.status}">${labels[t.status] || t.status}</span></div><div class="task-actions">${t.status === "running" ? `<button data-stop="${t.id}">停止</button>` : ""}${["failed", "stopped", "interrupted"].includes(t.status) && t.kind !== "restore" ? `<button data-retry="${t.id}">继续 / 重试</button>` : ""}</div></div><div class="task-path">${esc(t.source?.path || t.snapshot || "")}<br>↓ ${esc(t.destination?.path || t.repository || "备份仓库")}</div>${t.status === "running" ? `<div class="bar"><i style="width:${ratio}%"></i></div>` : ""}<div class="task-meta"><span>${date(t.createdAt)}</span><span>${t.status === "completed" ? (t.kind === "transfer" ? "内容核验通过" : t.kind === "restore" ? "恢复并核验完成" : "快照已保存") : progress.phase === "verifying" ? "正在核验内容" : progress.phase === "copying" ? "正在复制" : ""}</span><span>${progress.bytes ? bytes(progress.bytes) : ""}${progress.speed ? " · " + bytes(progress.speed) + "/s" : ""}</span><span>${progress.remote ? "树莓派本机执行" : ""}</span></div>${t.error ? `<div class="task-error">${esc(t.error)}</div>` : ""}${t.logs?.length ? `<details><summary>查看执行日志</summary><pre>${esc(t.logs.join("\n"))}</pre></details>` : ""}</div>`;
}
async function tasksPage(seq) {
  const rows = await api("tasks");
  if (seq !== generation) return;
  $("#content").innerHTML =
    `<div class="section-head" style="margin-top:0"><h2>${rows.length} 项任务</h2><span>任务记录保存在本机</span></div>${rows.length ? rows.map(taskHTML).join("") : '<div class="card empty"><strong>还没有任务</strong>在文件工作台选择两侧目录，开始第一次传输。</div>'}`;
  document.querySelectorAll("[data-stop]").forEach(
    (b) =>
      (b.onclick = action(async () => {
        await api("stop", { id: b.dataset.stop });
        await tasksPage(seq);
      })),
  );
  document.querySelectorAll("[data-retry]").forEach(
    (b) =>
      (b.onclick = action(async () => {
        await api("retry", { id: b.dataset.retry });
        await tasksPage(seq);
      })),
  );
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
    `<div class="section-head" style="margin-top:0"><h2>已有应用界面</h2><button id="app-add">添加入口</button></div><div class="grid" id="apps">${(config.apps || []).map((a) => `<div class="card app-card"><h3>${esc(a.name)}</h3><p>${esc(a.url)}</p><a href="${esc(/^https?:\/\//.test(a.url) ? a.url : "#")}" target="_blank" rel="noreferrer">打开应用 ↗</a></div>`).join("") || '<div class="card empty">添加树莓派上已有的 Web 界面。</div>'}</div><div class="section-head"><h2>系统服务</h2><span>读取 systemd 状态与最近日志</span></div><div id="services" class="card">正在读取…</div>`;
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
  await navigate("overview");
} catch (e) {
  notify(e.message, true);
}
setInterval(async () => {
  if (refreshing || $("#dialog").open || document.hidden) return;
  if (!["tasks", "overview"].includes(page)) return;
  refreshing = true;
  try {
    await (page === "tasks" ? tasksPage : overview)(generation);
  } finally {
    refreshing = false;
  }
}, 5000);
