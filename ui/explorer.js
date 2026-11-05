import { icon, fileIcon } from "./icons.js";
import {
  taskStatus,
  taskTitle,
  taskProgress,
  taskActions,
  patchHTML,
} from "./tasks.js";
export function createExplorer({
  api,
  esc,
  bytes,
  notify,
  dialog,
  config,
  openTask,
  taskAction,
}) {
  const initial = () =>
    [
      { device: "local", path: config().localRoot },
      { device: "pi", path: config().remoteRoot },
    ].map((loc, i) => ({
      id: i + 1,
      loc,
      history: [loc],
      at: 0,
      rows: [],
      selected: new Set(),
      filter: "",
      sort: "Name",
      ascending: true,
      layout: "details",
      hidden: false,
    }));
  let tabs = [],
    epoch = 0,
    connection = "",
    polling = false,
    active = 1,
    nextId = 3,
    clipboard = [],
    container,
    live = false,
    request = 0,
    timer,
    context,
    details = false,
    lastAnchor = null,
    taskStates = new Map(),
    dragged = [];
  const $ = (s) => document.querySelector(s),
    tab = () => tabs.find((t) => t.id === active),
    join = (p, n) => p.replace(/\/$/, "") + "/" + n,
    parent = (p) => p.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/",
    deviceName = (d) => (d === "local" ? "这台 Mac" : "Raspberry Pi 5");
  const run = (fn) => async (e) => {
    try {
      await fn(e);
    } catch (err) {
      notify(err.message, true);
    }
  };
  const selected = () => tab().rows.filter((r) => tab().selected.has(r.Name));
  const endpoints = () =>
    selected().map((r) => ({
      device: tab().loc.device,
      path: join(tab().loc.path, r.Name),
    }));
  const button = (id, name, label) =>
    `<button id="${id}" title="${label}" aria-label="${label}">${icon(name)}</button>`;
  function show() {
    container.innerHTML = `<div class="ex-commands"><button id="ex-new">${icon("plus")}<span>新建文件夹</span></button><i></i>${button("ex-copy", "copy", "复制选中项目 ⌘C")}${button("ex-paste", "paste", "粘贴 ⌘V")}${button("ex-rename", "rename", "重命名 Return")}${button("ex-info", "info", "属性")}<span class="ex-spacer"></span><label class="ex-sort">${icon("sort")}<select id="ex-sort" aria-label="排序"><option value="Name">名称</option><option value="ModTime">修改日期</option><option value="Size">大小</option></select></label>${button("ex-order", "sort", "切换升降序")}${button("ex-hidden", "eye", "显示隐藏文件")}${button("ex-details", "list", "详细信息视图")}${button("ex-grid", "grid", "图标视图")}</div><div class="ex-body"><div id="ex-files" tabindex="0" aria-label="文件列表"></div><aside id="ex-properties" hidden></aside></div><div id="ex-transfer" hidden></div><div class="ex-status"><span id="ex-count"></span><span id="ex-clipboard"></span><span class="ex-spacer"></span><span id="ex-location"></span></div>`;
    $("#ex-new").onclick = () => newFolder();
    $("#ex-copy").onclick = copy;
    $("#ex-paste").onclick = run(paste);
    $("#ex-rename").onclick = rename;
    $("#ex-info").onclick = () => {
      details = !details;
      properties();
    };
    $("#ex-sort").onchange = (e) => {
      tab().sort = e.target.value;
      renderRows();
    };
    $("#ex-order").onclick = () => {
      tab().ascending = !tab().ascending;
      renderRows();
    };
    $("#ex-hidden").onclick = () => {
      tab().hidden = !tab().hidden;
      renderRows();
    };
    for (const mode of ["details", "grid"])
      $("#ex-" + mode).onclick = () => {
        tab().layout = mode;
        renderRows();
      };
    const area = $("#ex-files");
    area.onclick = selectClick;
    area.ondblclick = (e) => {
      const row = rowAt(e);
      if (row?.IsDir)
        run(() => go({ ...tab().loc, path: join(tab().loc.path, row.Name) }))();
      else if (row) {
        details = true;
        properties();
      }
    };
    area.oncontextmenu = menu;
    area.ondragstart = (e) => {
      const row = rowAt(e);
      if (!row) return;
      if (!tab().selected.has(row.Name)) {
        tab().selected = new Set([row.Name]);
        renderRows();
      }
      dragged = endpoints();
      e.dataTransfer.setData(
        "application/x-dockyard-files",
        JSON.stringify(dragged),
      );
      e.dataTransfer.effectAllowed = "copy";
    };
    area.ondragover = (e) => {
      if (dragged.length) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    };
    area.ondrop = run(async (e) => {
      e.preventDefault();
      if (!dragged.length) return;
      const row = rowAt(e);
      await submit(
        dragged,
        row?.IsDir
          ? { ...tab().loc, path: join(tab().loc.path, row.Name) }
          : { ...tab().loc },
      );
      dragged = [];
    });
  }
  function rowAt(e) {
    const el = e.target.closest("[data-file]");
    return el ? tab().rows.find((r) => r.Name === el.dataset.file) : null;
  }
  function rows() {
    const t = tab();
    return t.rows
      .filter(
        (r) =>
          (t.hidden || !r.Name.startsWith(".")) &&
          r.Name.toLocaleLowerCase().includes(t.filter.toLocaleLowerCase()),
      )
      .sort(
        (a, b) =>
          Number(b.IsDir) - Number(a.IsDir) ||
          (t.sort === "Size"
            ? a.Size - b.Size
            : String(a[t.sort] || "").localeCompare(
                String(b[t.sort] || ""),
                undefined,
                { numeric: true },
              )) * (t.ascending ? 1 : -1),
      );
  }
  function chrome() {
    const t = tab();
    $("#explorer-tabs").innerHTML =
      tabs
        .map(
          (x) =>
            `<div class="ex-tab ${x.id === active ? "active" : ""}"><button data-tab="${x.id}">${icon(x.loc.device === "local" ? "computer" : "server")}<span>${esc(x.loc.path.split("/").filter(Boolean).pop() || "/")}</span><small>${x.loc.device === "local" ? "Mac" : "Pi5"}</small></button>${tabs.length > 1 ? `<button data-close="${x.id}" aria-label="关闭标签">${icon("close")}</button>` : ""}</div>`,
        )
        .join("") + button("ex-add", "plus", "新建标签");
    $("#explorer-tabs")
      .querySelectorAll("[data-tab]")
      .forEach((b) => (b.onclick = () => switchTab(+b.dataset.tab)));
    $("#explorer-tabs")
      .querySelectorAll("[data-close]")
      .forEach(
        (b) =>
          (b.onclick = () => {
            tabs = tabs.filter((x) => x.id !== +b.dataset.close);
            if (!tabs.some((x) => x.id === active)) active = tabs[0].id;
            show();
            chrome();
            load();
          }),
      );
    $("#ex-add").onclick = () => {
      const loc = { ...t.loc };
      tabs.push({
        id: nextId++,
        loc,
        history: [loc],
        at: 0,
        rows: [],
        selected: new Set(),
        filter: "",
        sort: "Name",
        ascending: true,
        layout: "details",
        hidden: false,
      });
      switchTab(tabs.at(-1).id);
    };
    $("#explorer-address").innerHTML =
      `<div class="ex-history">${button("ex-back", "back", "后退")}${button("ex-forward", "forward", "前进")}${button("ex-up", "up", "上一级")}${button("ex-refresh", "refresh", "刷新")}</div><div class="ex-address">${icon(t.loc.device === "local" ? "computer" : "server")}<button id="ex-device">${deviceName(t.loc.device)}</button><span>›</span><input id="ex-path" aria-label="当前目录路径" value="${esc(t.loc.path)}" spellcheck="false"></div><label class="ex-search">${icon("search")}<input id="ex-search" aria-label="筛选当前文件夹" placeholder="筛选当前文件夹" value="${esc(t.filter)}"></label>`;
    $("#ex-back").disabled = t.at === 0;
    $("#ex-forward").disabled = t.at === t.history.length - 1;
    $("#ex-up").disabled = t.loc.path === "/";
    $("#ex-back").onclick = () => history(-1);
    $("#ex-forward").onclick = () => history(1);
    $("#ex-up").onclick = run(() => go({ ...t.loc, path: parent(t.loc.path) }));
    $("#ex-refresh").onclick = () => load();
    $("#ex-device").onclick = () =>
      switchDevice(t.loc.device === "local" ? "pi" : "local");
    $("#ex-path").onkeydown = run(async (e) => {
      if (e.key === "Enter") {
        if (!e.target.value.startsWith("/")) throw Error("请输入绝对路径");
        await go({ ...t.loc, path: e.target.value });
      }
    });
    $("#ex-search").oninput = (e) => {
      t.filter = e.target.value;
      renderRows();
    };
    $("#places").innerHTML =
      `<div class="side-label">设备与位置</div><button data-location="local" class="${t.loc.device === "local" ? "active" : ""}">${icon("computer")}这台 Mac</button><button data-location="pi" class="${t.loc.device === "pi" ? "active" : ""}">${icon("server")}Raspberry Pi 5</button><div class="side-label">固定目录</div><button data-root="local">${icon("folder")}本机起始目录</button><button data-root="pi">${icon("drive")}Pi5 数据硬盘</button><div class="side-tree">${t.loc.path
        .split("/")
        .filter(Boolean)
        .slice(-5)
        .map(
          (part, i, parts) =>
            `<button data-parent="${esc(t.loc.path.slice(0, t.loc.path.lastIndexOf(parts.slice(i + 1).join("/"))).replace(/\/$/, "") || "/")}" style="padding-left:${12 + i * 12}px">${icon("chevron")}${icon("folder")}${esc(part)}</button>`,
        )
        .join("")}</div>`;
    // Breadcrumb tree paths are derived from actual components, not substring matches.
    const parts = t.loc.path.split("/").filter(Boolean),
      offset = Math.max(0, parts.length - 5);
    $("#places")
      .querySelectorAll("[data-parent]")
      .forEach(
        (b, i) =>
          (b.onclick = () =>
            go({
              ...t.loc,
              path: "/" + parts.slice(0, offset + i + 1).join("/"),
            })),
      );
    $("#places")
      .querySelectorAll("[data-location]")
      .forEach((b) => (b.onclick = () => switchDevice(b.dataset.location)));
    $("#places")
      .querySelectorAll("[data-root]")
      .forEach(
        (b) =>
          (b.onclick = () =>
            go({
              device: b.dataset.root,
              path:
                b.dataset.root === "local"
                  ? config().localRoot
                  : config().remoteRoot,
            })),
      );
  }
  function switchDevice(device) {
    const existing = tabs.find((t) => t.loc.device === device);
    if (existing) switchTab(existing.id);
    else
      go({
        device,
        path: device === "local" ? config().localRoot : config().remoteRoot,
      });
  }
  function switchTab(id) {
    active = id;
    lastAnchor = null;
    show();
    chrome();
    load();
  }
  async function go(loc) {
    const t = tab();
    if (t.loc.device !== loc.device || t.loc.path !== loc.path) {
      t.history = t.history.slice(0, t.at + 1);
      t.history.push({ ...loc });
      t.at++;
    }
    t.loc = { ...loc };
    t.filter = "";
    t.selected.clear();
    chrome();
    await load();
  }
  function history(delta) {
    const t = tab();
    t.at += delta;
    t.loc = { ...t.history[t.at] };
    t.selected.clear();
    t.filter = "";
    chrome();
    load();
  }
  async function load({ preserve = false } = {}) {
    const t = tab(),
      id = ++request;
    const scroll = $("#ex-files").scrollTop;
    t.loading = true;
    if (!preserve) {
      t.rows = [];
      t.selected.clear();
      $("#ex-files").innerHTML = '<div class="ex-empty">正在读取目录…</div>';
    }
    updateControls();
    try {
      const result = await api(
        "files?device=" +
          t.loc.device +
          "&path=" +
          encodeURIComponent(t.loc.path),
      );
      if (!live || id !== request || t !== tab()) return;
      t.rows = result;
      t.selected = new Set(
        [...t.selected].filter((name) =>
          result.some((row) => row.Name === name),
        ),
      );
      t.loading = false;
      renderRows();
      if (preserve) $("#ex-files").scrollTop = scroll;
    } catch (e) {
      if (live && id === request) {
        t.rows = [];
        t.loading = false;
        $("#ex-files").innerHTML =
          `<div class="ex-empty ex-error">${esc(e.message)}<p>可以修改地址或点击刷新重试。</p></div>`;
        updateControls();
      }
    }
  }
  function renderRows() {
    const t = tab(),
      visible = rows(),
      area = $("#ex-files");
    if (!area) return;
    area.className = t.layout === "grid" ? "ex-grid" : "ex-details";
    const cells = (r) =>
      `data-file="${esc(r.Name)}" draggable="true" aria-selected="${t.selected.has(r.Name)}" class="${t.selected.has(r.Name) ? "selected" : ""}"`;
    area.innerHTML = visible.length
      ? t.layout === "grid"
        ? visible
            .map(
              (r) =>
                `<div role="option" ${cells(r)}>${fileIcon(r)}<span>${esc(r.Name)}</span><small>${r.IsDir ? "文件夹" : bytes(r.Size)}</small></div>`,
            )
            .join("")
        : `<table><thead><tr><th><input id="ex-all" type="checkbox" aria-label="选择全部" ${visible.every((r) => t.selected.has(r.Name)) ? "checked" : ""}></th><th data-sort="Name">名称 ${t.sort === "Name" ? (t.ascending ? "⌃" : "⌄") : ""}</th><th data-sort="ModTime">修改日期</th><th>类型</th><th data-sort="Size">大小</th></tr></thead><tbody>${visible.map((r) => `<tr ${cells(r)}><td><input type="checkbox" tabindex="-1" aria-label="选择 ${esc(r.Name)}" ${t.selected.has(r.Name) ? "checked" : ""}></td><td><span class="ex-name">${fileIcon(r)}<span>${esc(r.Name)}</span></span></td><td>${esc(new Date(r.ModTime).toLocaleString("zh-CN", { hour12: false }))}</td><td>${r.IsDir ? "文件夹" : esc(r.Name.includes(".") ? r.Name.split(".").pop().toUpperCase() + " 文件" : "文件")}</td><td>${r.IsDir ? "—" : bytes(r.Size)}</td></tr>`).join("")}</tbody></table>`
      : '<div class="ex-empty">' +
        (t.filter ? "没有匹配的项目" : "此文件夹为空") +
        "</div>";
    const all = $("#ex-all");
    if (all)
      all.onchange = () => {
        t.selected = all.checked
          ? new Set(visible.map((r) => r.Name))
          : new Set();
        renderRows();
      };
    area.querySelectorAll("[data-sort]").forEach(
      (b) =>
        (b.onclick = () => {
          if (t.sort === b.dataset.sort) t.ascending = !t.ascending;
          else {
            t.sort = b.dataset.sort;
            t.ascending = true;
          }
          renderRows();
        }),
    );
    updateControls();
    properties();
  }
  function selectClick(e) {
    const r = rowAt(e),
      t = tab();
    if (!r) {
      if (!e.target.closest("thead")) {
        t.selected.clear();
        renderRows();
      }
      return;
    }
    const list = rows(),
      idx = list.findIndex((x) => x.Name === r.Name);
    if (e.shiftKey && lastAnchor !== null) {
      const anchor = list.findIndex((x) => x.Name === lastAnchor);
      if (anchor >= 0) {
        t.selected = new Set(
          list
            .slice(Math.min(anchor, idx), Math.max(anchor, idx) + 1)
            .map((x) => x.Name),
        );
      }
    } else if (e.metaKey || e.ctrlKey || e.target.type === "checkbox") {
      t.selected.has(r.Name)
        ? t.selected.delete(r.Name)
        : t.selected.add(r.Name);
      lastAnchor = r.Name;
    } else {
      t.selected = new Set([r.Name]);
      lastAnchor = r.Name;
    }
    document.querySelectorAll("#ex-files [data-file]").forEach((el) => {
      const yes = t.selected.has(el.dataset.file);
      el.classList.toggle("selected", yes);
      el.setAttribute("aria-selected", String(yes));
      const check = el.querySelector("input");
      if (check) check.checked = yes;
    });
    updateControls();
    properties();
    $("#ex-files").focus({ preventScroll: true });
  }
  function updateControls() {
    const t = tab();
    if (!$("#ex-count")) return;
    $("#ex-count").textContent =
      rows().length +
      " 个项目" +
      (t.selected.size ? " · 已选 " + t.selected.size + " 项" : "");
    $("#ex-clipboard").textContent = clipboard.length
      ? "已复制 " + clipboard.length + " 项"
      : "";
    $("#ex-location").textContent = deviceName(t.loc.device);
    $("#ex-copy").disabled = !t.selected.size;
    $("#ex-rename").disabled = t.selected.size !== 1;
    $("#ex-paste").disabled = !clipboard.length || t.loading;
    $("#ex-sort").value = t.sort;
    for (const m of ["details", "grid"])
      $("#ex-" + m).classList.toggle("active", t.layout === m);
    $("#ex-hidden").classList.toggle("active", t.hidden);
  }
  function copy() {
    if (!selected().length) return;
    clipboard = endpoints();
    updateControls();
    notify("已复制 " + clipboard.length + " 项，进入目标文件夹后粘贴");
  }
  let submitting = false;
  async function submit(sources, destination) {
    if (submitting) return;
    if (tab().loading) throw Error("请等待目标目录读取完成");
    submitting = true;
    try {
      const result = await api("paste", {
        sources,
        destination,
        requestId: crypto.randomUUID(),
      });
      taskStates.set(result.id, "submitted");
      notify("已加入复制队列：" + sources.length + " 项");
      await poll();
      return result;
    } finally {
      submitting = false;
    }
  }
  async function paste() {
    if (clipboard.length)
      await submit(
        clipboard.map((x) => ({ ...x })),
        { ...tab().loc },
      );
  }
  function rename() {
    const list = selected();
    if (list.length !== 1) return;
    const source = endpoints()[0],
      oldName = list[0].Name;
    dialog(
      "重命名",
      `<label for="ex-new-name">名称</label><input id="ex-new-name" value="${esc(oldName)}" style="width:100%">`,
      "保存",
      async () => {
        await api("rename", { source, newName: $("#ex-new-name").value });
        await load();
      },
    );
    $("#ex-new-name").focus();
    $("#ex-new-name").select();
  }
  function newFolder() {
    const target = { ...tab().loc };
    dialog(
      "新建文件夹",
      '<label for="ex-folder-name">名称</label><input id="ex-folder-name" value="新建文件夹" style="width:100%">',
      "创建",
      async () => {
        const name = $("#ex-folder-name").value;
        if (!name || /[\/\0]/.test(name) || [".", ".."].includes(name))
          throw Error("请输入有效的单层名称");
        await api("mkdir", { ...target, path: join(target.path, name) });
        await load();
      },
    );
    $("#ex-folder-name").focus();
    $("#ex-folder-name").select();
  }
  function properties() {
    const panel = $("#ex-properties");
    if (!panel) return;
    panel.hidden = !details;
    if (!details) return;
    const list = selected(),
      r = list[0];
    panel.innerHTML = `<div class="ex-prop-head"><strong>属性</strong><button id="ex-close-info" aria-label="关闭属性">${icon("close")}</button></div>${r ? `<div class="ex-prop-art">${fileIcon(r)}</div><h3>${esc(list.length === 1 ? r.Name : list.length + " 个项目")}</h3><dl><dt>位置</dt><dd>${esc(tab().loc.path)}</dd><dt>设备</dt><dd>${deviceName(tab().loc.device)}</dd><dt>类型</dt><dd>${list.length === 1 ? (r.IsDir ? "文件夹" : "文件") : "多个项目"}</dd><dt>文件大小合计</dt><dd>${bytes(list.filter((r) => !r.IsDir).reduce((s, r) => s + r.Size, 0))}</dd>${list.length === 1 ? `<dt>修改日期</dt><dd>${esc(new Date(r.ModTime).toLocaleString())}</dd>` : ""}</dl>` : "<p>选择项目以查看属性。</p>"}`;
    $("#ex-close-info").onclick = () => {
      details = false;
      properties();
    };
  }
  function closeMenu() {
    context?.remove();
    context = null;
  }
  function menu(e) {
    e.preventDefault();
    const r = rowAt(e);
    if (r && !tab().selected.has(r.Name)) {
      tab().selected = new Set([r.Name]);
      renderRows();
    }
    closeMenu();
    context = document.createElement("div");
    context.className = "ex-menu";
    context.innerHTML = `<button data-action="copy" ${!selected().length ? "disabled" : ""}>${icon("copy")}复制<span>⌘C</span></button><button data-action="paste" ${!clipboard.length ? "disabled" : ""}>${icon("paste")}粘贴<span>⌘V</span></button><hr><button data-action="rename" ${selected().length !== 1 ? "disabled" : ""}>${icon("rename")}重命名<span>Return</span></button><button data-action="new">${icon("plus")}新建文件夹</button><hr><button data-action="info">${icon("info")}属性</button>`;
    context.style.left = Math.min(e.clientX, innerWidth - 230) + "px";
    context.style.top = Math.min(e.clientY, innerHeight - 255) + "px";
    document.body.append(context);
    context.onclick = run(async (ev) => {
      const b = ev.target.closest("[data-action]");
      if (!b) return;
      closeMenu();
      await {
        copy,
        paste,
        rename,
        new: newFolder,
        info: () => {
          details = true;
          properties();
        },
      }[b.dataset.action]();
    });
  }
  function key(e) {
    if (!live || e.target.closest("input,textarea,select,dialog")) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (mod && ["c", "v", "a", "l", "r"].includes(k)) {
      e.preventDefault();
      if (k === "c") copy();
      if (k === "v") run(paste)();
      if (k === "a") {
        tab().selected = new Set(rows().map((r) => r.Name));
        renderRows();
      }
      if (k === "l") {
        $("#ex-path").focus();
        $("#ex-path").select();
      }
      if (k === "r") load();
    } else if (e.key === "Enter" && selected().length === 1) {
      e.preventDefault();
      rename();
    } else if (e.key === "Escape") {
      closeMenu();
      tab().selected.clear();
      renderRows();
    } else if (mod && e.key === "ArrowUp") {
      e.preventDefault();
      go({ ...tab().loc, path: parent(tab().loc.path) });
    }
  }
  async function poll() {
    if (!live || polling) return;
    const currentEpoch = epoch;
    polling = true;
    try {
      const [data, state] = await Promise.all([
        api("tasks"),
        api("task-state"),
      ]);
      if (state.storageError)
        notify(
          "任务记录保存失败，队列已暂停：" +
            (state.storageError.message || state.storageError),
          true,
        );
      if (!live || currentEpoch !== epoch) return;
      const priority = (t) =>
        ["running", "cancelling", "awaiting-reconciliation"].includes(t.status)
          ? 0
          : t.status === "queued"
            ? 1
            : ["failed", "interrupted"].includes(t.status)
              ? 2
              : 3;
      const transfers = data.filter((t) =>
        ["selected-copy", "transfer"].includes(t.kind),
      );
      const recent = [...transfers]
          .sort(
            (a, b) =>
              priority(a) - priority(b) ||
              (a.status === "queued" && b.status === "queued"
                ? (a.queuePosition || a.queueOrder || 0) -
                  (b.queuePosition || b.queueOrder || 0)
                : 0),
          )
          .slice(0, 3),
        tray = $("#ex-transfer");
      if (!tray) return;
      tray.hidden = !recent.length;
      patchHTML(
        tray,
        `<div data-key="tray-heading" class="ex-task-heading"><span>文件操作</span><button data-open-task="">查看全部 ${transfers.length} 项任务</button></div>` +
          recent
            .map((t) => {
              const done =
                t.itemResults?.filter((i) => i.status === "completed").length ||
                0;
              const active =
                t.status === "running" ||
                (t.status === "awaiting-reconciliation" &&
                  t.remoteState === "running");
              return `<div class="ex-task" data-key="${esc(t.id)}"><span class="ex-task-icon">${icon(t.status === "completed" ? "check" : "transfer")}</span><button class="ex-task-link" data-open-task="${esc(t.id)}"><strong>${esc(taskTitle(t))}</strong><small title="${esc(t.destination?.path || "")}">${esc(t.destination?.path || "")}</small></button><div class="ex-task-summary"><span class="ex-task-result ${t.status === "failed" ? "failed" : ""}">${esc(taskStatus(t))}${done && t.status !== "completed" ? ` · 已核验 ${done}/${t.itemResults.length} 项` : ""}</span><small>${esc(active ? taskProgress(t, bytes) : t.status === "failed" ? "查看详情，检查失败路径后重试" : t.status === "completed" ? "内容核验通过" : t.executionOwner === "remote" ? "Pi 独立执行" : "由这台 Mac 执行")}</small></div><div class="ex-task-actions">${taskActions(t, esc)}<button data-open-task="${esc(t.id)}">详情</button></div></div>`;
            })
            .join(""),
      );
      tray.onclick = run(async (event) => {
        const open = event.target.closest("[data-open-task]");
        if (open) return openTask(open.dataset.openTask || null);
        const button = event.target.closest("[data-task-action]");
        if (!button || button.disabled) return;
        button.disabled = true;
        try {
          await taskAction(button.dataset.taskAction, button.dataset.taskId);
          await poll();
        } finally {
          if (button.isConnected) button.disabled = false;
        }
      });
      let reload = false;
      for (const t of transfers) {
        if (
          taskStates.has(t.id) &&
          taskStates.get(t.id) !== "completed" &&
          t.status === "completed"
        )
          reload = true;
        taskStates.set(t.id, t.status);
      }
      if (reload) await load({ preserve: true });
    } catch (e) {
      if (live && currentEpoch === epoch) notify(e.message, true);
    } finally {
      polling = false;
    }
  }
  return {
    async mount(el) {
      const currentEpoch = ++epoch;
      const identity = JSON.stringify([
        config().host,
        config().user,
        config().port,
      ]);
      if (!tabs.length || connection !== identity) {
        tabs = initial();
        active = 1;
        nextId = 3;
        clipboard = [];
        dragged = [];
        connection = identity;
      }
      container = el;
      live = true;
      document.body.classList.add("explorer-open");
      show();
      chrome();
      document.addEventListener("keydown", key);
      document.addEventListener("click", closeMenu);
      await load({ preserve: true });
      if (!live || currentEpoch !== epoch) return;
      await poll();
      if (!live || currentEpoch !== epoch) return;
      timer = setInterval(poll, 2500);
    },
    destroy() {
      epoch++;
      live = false;
      request++;
      clearInterval(timer);
      closeMenu();
      document.removeEventListener("keydown", key);
      document.removeEventListener("click", closeMenu);
      document.body.classList.remove("explorer-open");
      $("#places").innerHTML = "";
      $("#explorer-tabs").innerHTML = "";
      $("#explorer-address").innerHTML = "";
    },
  };
}
