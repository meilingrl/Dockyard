import { icon, fileIcon } from "./icons.js";
import {
  taskStatus,
  taskTitle,
  taskProgress,
  taskActions,
  taskTarget,
  taskSuccess,
  isRecycle,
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
    submitting = false,
    pollAgain = false,
    taskStates = new Map(),
    dragged = [],
    trashMode = false,
    trashData = null,
    trashSelected = new Set();
  const $ = (s) => document.querySelector(s),
    tab = () => tabs.find((t) => t.id === active),
    join = (p, n) => p.replace(/\/$/, "") + "/" + n,
    parent = (p) => p.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/",
    deviceName = (d) => (d === "local" ? "这台 Mac" : "Raspberry Pi 5"),
    norm = (p) =>
      String(p || "")
        .replace(/\/+/g, "/")
        .replace(/(.)\/$/, "$1"),
    sameLoc = (a, b) =>
      a?.device === b?.device && norm(a?.path) === norm(b?.path);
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
    container.innerHTML = `<div class="ex-commands"><button id="ex-new" title="在当前文件夹新建文件夹">${icon("folder-plus")}<span>新建文件夹</span></button><i></i>${button("ex-copy", "copy", "复制选中项目 ⌘C")}<button id="ex-paste" title="粘贴到当前文件夹 ⌘V" aria-label="粘贴 ⌘V">${icon("paste")}<span id="ex-paste-label" hidden></span></button>${button("ex-rename", "rename", "重命名 Return")}${button("ex-info", "info", "属性")}<span class="ex-spacer"></span><label class="ex-sort" title="排序方式">${icon("sort")}<select id="ex-sort" aria-label="排序"><option value="Name">名称</option><option value="ModTime">修改日期</option><option value="Size">大小</option></select>${icon("chevron-up", "ex-sort-caret")}</label><button id="ex-order" title="切换升序 / 降序" aria-label="切换升降序">${icon("up", "sort-dir")}<span id="ex-order-label">升序</span></button><i></i>${button("ex-hidden", "eye", "显示隐藏文件")}${button("ex-details", "list", "详细信息视图")}${button("ex-grid", "grid", "图标视图")}</div><div class="ex-body"><div id="ex-files" tabindex="0" aria-label="文件列表"></div><aside id="ex-properties" hidden></aside></div><div id="ex-transfer" hidden></div><div class="ex-status"><span id="ex-count"></span><span id="ex-clipboard"></span><span id="ex-hint"></span><span class="ex-spacer"></span><span id="ex-location"></span></div>`;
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
            `<div class="ex-tab ${x.id === active ? "active" : ""}"><button data-tab="${x.id}">${icon(x.loc.device === "local" ? "computer" : "server")}<span>${esc(x.loc.path.split("/").filter(Boolean).pop() || "/")}</span><small>${x.loc.device === "local" ? "Mac" : "Pi5"}</small></button>${tabs.length > 1 ? `<button data-close="${x.id}" title="关闭标签" aria-label="关闭标签">${icon("close")}</button>` : ""}</div>`,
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
    const crumbParts = t.loc.path.split("/").filter(Boolean);
    const crumbs = [
      `<button data-crumb="/" title="打开 /">/</button>`,
      ...crumbParts.map((part, i) => {
        const target = "/" + crumbParts.slice(0, i + 1).join("/");
        return i === crumbParts.length - 1
          ? `<span class="ex-crumb-current" aria-current="location">${esc(part)}</span>`
          : `<button data-crumb="${esc(target)}" title="打开 ${esc(target)}">${esc(part)}</button>`;
      }),
    ].join(icon("chevron", "ex-crumb-sep"));
    $("#explorer-address").innerHTML =
      `<div class="ex-history">${button("ex-back", "back", "后退 ⌘[")}${button("ex-forward", "forward", "前进 ⌘]")}${button("ex-up", "up", "上一级文件夹 ⌘↑")}${button("ex-refresh", "refresh", "刷新 ⌘R")}</div><div class="ex-address">${icon(t.loc.device === "local" ? "computer" : "server")}<button id="ex-device" title="切换到${t.loc.device === "local" ? "Raspberry Pi 5" : "这台 Mac"}">${deviceName(t.loc.device)}</button>${icon("chevron", "ex-crumb-sep")}<div class="ex-pathbox" title="点击路径中的文件夹即可前往；点击空白处或 ⌘L 输入路径"><input id="ex-path" aria-label="当前目录路径" value="${esc(t.loc.path)}" spellcheck="false"><nav class="ex-crumbs" aria-label="路径">${crumbs}</nav></div></div><label class="ex-search">${icon("search")}<input id="ex-search" aria-label="筛选当前文件夹" placeholder="筛选当前文件夹" value="${esc(t.filter)}"></label>`;
    $("#ex-back").disabled = t.at === 0;
    $("#ex-forward").disabled = t.at === t.history.length - 1;
    $("#ex-up").disabled = t.loc.path === "/";
    $("#ex-back").onclick = () => history(-1);
    $("#ex-forward").onclick = () => history(1);
    $("#ex-up").onclick = run(() => go({ ...t.loc, path: parent(t.loc.path) }));
    $("#ex-refresh").onclick = () => load();
    $("#ex-device").onclick = () =>
      switchDevice(t.loc.device === "local" ? "pi" : "local");
    const pathBox = $(".ex-pathbox"),
      pathInput = $("#ex-path"),
      crumbNav = $(".ex-crumbs");
    crumbNav.scrollLeft = crumbNav.scrollWidth;
    crumbNav.classList.toggle(
      "ex-crumbs-clipped",
      crumbNav.scrollWidth > crumbNav.clientWidth,
    );
    crumbNav.onclick = run(async (e) => {
      const crumb = e.target.closest("[data-crumb]");
      if (crumb) await go({ ...t.loc, path: crumb.dataset.crumb });
      else pathInput.focus();
    });
    crumbNav.ondblclick = (e) => {
      if (!e.target.closest("[data-crumb]")) pathInput.focus();
    };
    pathInput.onfocus = () => {
      pathBox.classList.add("editing");
      pathInput.select();
    };
    pathInput.onblur = () => {
      pathBox.classList.remove("editing");
      pathInput.value = t.loc.path;
    };
    pathInput.onkeydown = run(async (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        pathInput.blur();
        $("#ex-files")?.focus({ preventScroll: true });
      } else if (e.key === "Enter") {
        if (!e.target.value.startsWith("/")) throw Error("请输入绝对路径");
        await go({ ...t.loc, path: e.target.value });
      }
    });
    $("#ex-search").oninput = (e) => {
      t.filter = e.target.value;
      renderRows();
    };
    $("#places").innerHTML =
      `<div class="side-label">设备与位置</div><button data-location="local" class="${!trashMode && t.loc.device === "local" ? "active" : ""}">${icon("computer")}这台 Mac</button><button data-location="pi" class="${!trashMode && t.loc.device === "pi" ? "active" : ""}">${icon("server")}Raspberry Pi 5</button><div class="side-label">固定目录</div><button data-root="local">${icon("folder")}本机起始目录</button><button data-root="pi">${icon("drive")}Pi5 数据硬盘</button><button data-trash class="${trashMode ? "active" : ""}" title="Dockyard 移到这台 Mac 废纸篓的项目">${icon("trash")}Dockyard 废纸篓</button><div class="side-tree">${t.loc.path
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
    $("#places").querySelector("[data-trash]").onclick = run(openTrash);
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
    trashMode = false;
    active = id;
    lastAnchor = null;
    show();
    chrome();
    load();
  }
  // Any navigation to a folder leaves the Trash view.
  function leaveTrash() {
    if (!trashMode) return;
    trashMode = false;
    trashSelected.clear();
    show();
  }
  async function go(loc) {
    leaveTrash();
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
    leaveTrash();
    const t = tab();
    t.at += delta;
    t.loc = { ...t.history[t.at] };
    t.selected.clear();
    t.filter = "";
    chrome();
    load();
  }
  async function load({ preserve = false } = {}) {
    if (trashMode) return;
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
    const sortHead = (key, label) =>
      `<th data-sort="${key}" aria-sort="${t.sort === key ? (t.ascending ? "ascending" : "descending") : "none"}" title="按${label}排序"><span class="ex-th">${label}${t.sort === key ? icon("chevron-up", "sort-dir" + (t.ascending ? "" : " desc")) : ""}</span></th>`;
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
        : `<table><thead><tr><th><input id="ex-all" type="checkbox" aria-label="选择全部" ${visible.every((r) => t.selected.has(r.Name)) ? "checked" : ""}></th>${sortHead("Name", "名称")}${sortHead("ModTime", "修改日期")}<th>类型</th>${sortHead("Size", "大小")}</tr></thead><tbody>${visible.map((r) => `<tr ${cells(r)}><td><input type="checkbox" tabindex="-1" aria-label="选择 ${esc(r.Name)}" ${t.selected.has(r.Name) ? "checked" : ""}></td><td><span class="ex-name">${fileIcon(r)}<span>${esc(r.Name)}</span></span></td><td>${esc(new Date(r.ModTime).toLocaleString("zh-CN", { hour12: false }))}</td><td>${r.IsDir ? "文件夹" : esc(r.Name.includes(".") ? r.Name.split(".").pop().toUpperCase() + " 文件" : "文件")}</td><td>${r.IsDir ? "—" : bytes(r.Size)}</td></tr>`).join("")}</tbody></table>`
      : t.filter
        ? '<div class="ex-empty"><strong>没有匹配的项目</strong><p>清除右上角的筛选文字以显示全部项目。</p></div>'
        : `<div class="ex-empty"><strong>此文件夹为空</strong><p>${clipboard.length ? `可以点击“粘贴”，把已复制的 ${clipboard.length} 项放到这里。` : "可以新建文件夹，或从其他文件夹复制项目后到这里粘贴。"}</p>${t.loc.path !== "/" ? `<button data-empty-up>${icon("up")}<span>返回上一级</span></button>` : ""}</div>`;
    area.querySelector("[data-empty-up]")?.addEventListener(
      "click",
      run(() => go({ ...t.loc, path: parent(t.loc.path) })),
    );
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
      ? "已复制 " + clipboard.length + " 项 · 进入目标文件夹后粘贴"
      : "";
    $("#ex-hint").textContent = clipboard.length
      ? ""
      : t.selected.size
        ? "⌘C 或“复制”记下选中项目，再到目标文件夹“粘贴”"
        : "双击打开文件夹 · ⌘↑ 返回上一级 · 选中后“复制”，到目标文件夹“粘贴”";
    $("#ex-location").textContent = deviceName(t.loc.device);
    $("#ex-copy").disabled = !t.selected.size;
    $("#ex-rename").disabled = t.selected.size !== 1;
    $("#ex-paste").disabled = !clipboard.length || t.loading || submitting;
    $("#ex-paste").classList.toggle("ex-labeled", clipboard.length > 0);
    $("#ex-paste-label").hidden = !clipboard.length;
    $("#ex-paste-label").textContent = submitting
      ? "正在加入任务…"
      : "粘贴 " + clipboard.length + " 项到此处";
    $("#ex-order").title = t.ascending
      ? "当前升序，点击切换为降序"
      : "当前降序，点击切换为升序";
    $("#ex-order")
      .querySelector(".sort-dir")
      .classList.toggle("desc", !t.ascending);
    $("#ex-order-label").textContent = t.ascending ? "升序" : "降序";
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
  const sameSources = (a = [], b = []) =>
    a.length === b.length &&
    a
      .map((x) => x.device + ":" + norm(x.path))
      .sort()
      .join("\n") ===
      b
        .map((x) => x.device + ":" + norm(x.path))
        .sort()
        .join("\n");
  async function duplicateOf(sources, destination) {
    const list = await api("tasks");
    return list.find(
      (x) =>
        x.kind === "selected-copy" &&
        ["queued", "running", "cancelling", "awaiting-reconciliation"].includes(
          x.status,
        ) &&
        sameLoc(x.destination, destination) &&
        sameSources(x.sources, sources),
    );
  }
  async function submit(sources, destination, { confirmed = false } = {}) {
    if (submitting) return;
    if (tab().loading) throw Error("请等待目标目录读取完成");
    submitting = true;
    updateControls();
    try {
      if (!confirmed) {
        const existing = await duplicateOf(sources, destination);
        if (existing) {
          dialog(
            "已有相同的复制任务",
            `<p class="hint">相同的 ${sources.length} 项已在复制到这个文件夹的任务中（${esc(taskStatus(existing))}）。通常无需再次粘贴，可在下方任务栏查看进度。</p><div class="dialog-path">${esc(destination.path)}</div>`,
            "仍然再加入一次",
            () => submit(sources, destination, { confirmed: true }),
            { focusCancel: true },
          );
          return;
        }
      }
      const result = await api("paste", {
        sources,
        destination,
        requestId: crypto.randomUUID(),
      });
      taskStates.set(result.id, "submitted");
      notify(
        "已加入任务：复制 " +
          sources.length +
          " 项到“" +
          (destination.path.split("/").filter(Boolean).pop() || "/") +
          "”，进度见下方任务栏",
      );
      await poll({ force: true });
      return result;
    } finally {
      submitting = false;
      if (live) updateControls();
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
    const input = $("#ex-new-name"),
      dot = list[0].IsDir ? -1 : oldName.lastIndexOf(".");
    input.focus();
    input.setSelectionRange(0, dot > 0 ? dot : oldName.length);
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
    panel.innerHTML = `<div class="ex-prop-head"><strong>属性</strong><button id="ex-close-info" title="关闭属性" aria-label="关闭属性">${icon("close")}</button></div>${r ? `<div class="ex-prop-art">${fileIcon(r)}</div><h3>${esc(list.length === 1 ? r.Name : list.length + " 个项目")}</h3><dl><dt>位置</dt><dd>${esc(tab().loc.path)}</dd><dt>设备</dt><dd>${deviceName(tab().loc.device)}</dd><dt>类型</dt><dd>${list.length === 1 ? (r.IsDir ? "文件夹" : "文件") : "多个项目"}</dd><dt>文件大小合计</dt><dd>${bytes(list.filter((r) => !r.IsDir).reduce((s, r) => s + r.Size, 0))}</dd>${list.length === 1 ? `<dt>修改日期</dt><dd>${esc(new Date(r.ModTime).toLocaleString())}</dd>` : ""}</dl>` : "<p>选择项目以查看属性。</p>"}`;
    $("#ex-close-info").onclick = () => {
      details = false;
      properties();
    };
  }
  function moveToTrash() {
    const list = selected(),
      sources = endpoints();
    if (!list.length) return;
    if (tab().loc.device !== "local")
      throw Error(
        "Pi 上的项目暂不能移到废纸篓，这项功能将在后续版本提供；未处理任何项目。",
      );
    const names = list.map((r) => r.Name);
    dialog(
      "移到废纸篓",
      `<p>将 ${list.length} 项移到这台 Mac 的废纸篓。之后可在 Dockyard 侧栏的“Dockyard 废纸篓”中恢复到原位置；它们也会出现在 Finder 的废纸篓里。</p><div class="dialog-path">${names.slice(0, 8).map(esc).join("<br>")}${names.length > 8 ? `<br>…另 ${names.length - 8} 项` : ""}</div><p class="hint">Dockyard 不会永久删除，也不会清空废纸篓；需要释放空间时，请在 Finder 中清空废纸篓。</p>`,
      "移到废纸篓",
      async () => {
        const result = await api("trash", {
          sources,
          requestId: crypto.randomUUID(),
        });
        taskStates.set(result.id, "submitted");
        notify(
          "已加入任务：将 " + list.length + " 项移到废纸篓，进度见下方任务栏",
        );
        tab().selected.clear();
        await poll({ force: true });
      },
      { focusCancel: true },
    );
  }
  const trashStates = {
    trashed: "在废纸篓",
    trashing: "处理中",
    missing: "已不在废纸篓",
    "located-unknown": "位置未知",
  };
  async function openTrash() {
    trashMode = true;
    trashSelected.clear();
    closeMenu();
    container.innerHTML = `<div class="ex-commands"><button id="ex-trash-restore" title="恢复到原位置；同名时自动保留两份" disabled>${icon("restore")}<span id="ex-trash-restore-label">恢复</span></button><i></i>${button("ex-trash-refresh", "refresh", "刷新")}<span class="ex-spacer"></span></div><div class="ex-body"><div id="ex-files" class="ex-details ex-trash" tabindex="0" aria-label="Dockyard 废纸篓"><div class="ex-empty">正在读取…</div></div></div><div id="ex-transfer" hidden></div><div class="ex-status"><span id="ex-trash-count"></span><span class="ex-spacer"></span><span>这台 Mac · 废纸篓</span></div>`;
    $("#ex-trash-refresh").onclick = run(loadTrash);
    $("#ex-trash-restore").onclick = run(restoreSelected);
    $("#ex-files").onclick = (e) => {
      const row = e.target.closest("[data-entry]");
      if (!row || row.dataset.state !== "trashed") return;
      const id = row.dataset.entry;
      trashSelected.has(id) ? trashSelected.delete(id) : trashSelected.add(id);
      renderTrash();
    };
    chrome();
    await loadTrash();
    await poll({ force: true });
  }
  async function loadTrash() {
    const data = await api("trash");
    if (!trashMode || !live) return;
    trashData = data;
    const ids = new Set(
      data.entries.filter((e) => e.state === "trashed").map((e) => e.entryId),
    );
    trashSelected = new Set([...trashSelected].filter((id) => ids.has(id)));
    renderTrash();
  }
  function renderTrash() {
    const area = $("#ex-files");
    if (!trashMode || !area || !trashData) return;
    const d = trashData,
      parentOf = (p) => p.replace(/\/[^/]*$/, "") || "/";
    const note = `<div class="ex-trash-note">${icon("info")}<span>只列出 Dockyard 移到这台 Mac 废纸篓的项目，共 ${d.count} 项，合计 ${bytes(d.totalSize)}${d.sizeUnknown ? `（${d.sizeUnknown} 项大小未计算）` : ""}。Dockyard 不会清空废纸篓；需要释放空间时请在 Finder 中清空。</span></div>`;
    area.innerHTML = d.entries.length
      ? note +
        `<table><thead><tr><th></th><th>名称</th><th>原位置</th><th>移入日期</th><th>大小</th><th>状态</th></tr></thead><tbody>${d.entries
          .map((e) => {
            const can = e.state === "trashed",
              on = trashSelected.has(e.entryId);
            return `<tr data-entry="${esc(e.entryId)}" data-state="${esc(e.state)}" aria-selected="${on}" class="${on ? "selected" : ""} ${can ? "" : "ex-muted"}"><td><input type="checkbox" tabindex="-1" aria-label="选择 ${esc(e.originalName)}" ${on ? "checked" : ""} ${can ? "" : "disabled"}></td><td><span class="ex-name">${fileIcon({ Name: e.originalName, IsDir: e.kind === "directory" })}<span>${esc(e.originalName)}</span></span></td><td title="${esc(e.originalPath)}">${esc(parentOf(e.originalPath))}</td><td>${esc(new Date(e.deletedAt).toLocaleString("zh-CN", { hour12: false }))}</td><td>${e.size == null ? "未计算" : bytes(e.size)}</td><td>${esc(trashStates[e.state] || e.state)}</td></tr>`;
          })
          .join("")}</tbody></table>`
      : `<div class="ex-empty"><strong>Dockyard 废纸篓中没有项目</strong><p>在文件列表中选中这台 Mac 上的项目，右键选择“移到废纸篓”或按 ⌘⌫。</p></div>`;
    const n = trashSelected.size;
    $("#ex-trash-restore").disabled = !n;
    $("#ex-trash-restore-label").textContent = n ? `恢复 ${n} 项` : "恢复";
    $("#ex-trash-count").textContent =
      `${d.count} 项在废纸篓 · ${bytes(d.totalSize)}` +
      (n ? ` · 已选 ${n} 项` : "");
  }
  async function restoreSelected() {
    const entryIds = [...trashSelected];
    if (!entryIds.length) return;
    const result = await api("trash/restore", {
      entryIds,
      requestId: crypto.randomUUID(),
    });
    taskStates.set(result.id, "submitted");
    trashSelected.clear();
    notify(
      `已加入任务：恢复 ${entryIds.length} 项到原位置；同名时自动保留两份`,
    );
    renderTrash();
    await poll({ force: true });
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
    context.innerHTML = `<button data-action="copy" ${!selected().length ? "disabled" : ""}>${icon("copy")}复制<span>⌘C</span></button><button data-action="paste" ${!clipboard.length ? "disabled" : ""}>${icon("paste")}粘贴<span>⌘V</span></button><hr><button data-action="rename" ${selected().length !== 1 ? "disabled" : ""}>${icon("rename")}重命名<span>Return</span></button><button data-action="new">${icon("plus")}新建文件夹</button><hr><button data-action="trash" ${!selected().length || tab().loc.device !== "local" ? "disabled" : ""} title="${tab().loc.device === "local" ? "移到这台 Mac 的废纸篓，可在 Dockyard 中恢复" : "Pi 上的项目暂不能移到废纸篓"}">${icon("trash")}移到废纸篓<span>⌘⌫</span></button><hr><button data-action="info">${icon("info")}属性</button>`;
    context.style.left = Math.min(e.clientX, innerWidth - 230) + "px";
    context.style.top = Math.min(e.clientY, innerHeight - 295) + "px";
    document.body.append(context);
    context.onclick = run(async (ev) => {
      const b = ev.target.closest("[data-action]");
      if (!b) return;
      closeMenu();
      await {
        copy,
        paste,
        rename,
        trash: moveToTrash,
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
    if (trashMode) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === "Backspace") {
      e.preventDefault();
      if (selected().length) run(moveToTrash)();
      return;
    }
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
    } else if (
      (mod && e.key === "ArrowUp") ||
      (e.key === "Backspace" &&
        !mod &&
        (e.target === document.body || e.target.closest("#ex-files")))
    ) {
      e.preventDefault();
      if (tab().loc.path !== "/")
        run(() => go({ ...tab().loc, path: parent(tab().loc.path) }))();
    } else if (mod && (e.key === "[" || e.key === "]")) {
      const delta = e.key === "[" ? -1 : 1,
        t = tab();
      if (t.at + delta >= 0 && t.at + delta < t.history.length) {
        e.preventDefault();
        history(delta);
      }
    }
  }
  async function poll({ force = false } = {}) {
    if (!live) return;
    if (polling) {
      if (force) pollAgain = true;
      return;
    }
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
      const transfers = data.filter(
        (t) => ["selected-copy", "transfer"].includes(t.kind) || isRecycle(t),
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
              return `<div class="ex-task" data-key="${esc(t.id)}"><span class="ex-task-icon">${icon(t.status === "completed" ? "check" : t.kind === "recycle" ? "trash" : t.kind === "recycle-restore" ? "restore" : "transfer")}</span><button class="ex-task-link" data-open-task="${esc(t.id)}"><strong>${esc(taskTitle(t))}</strong><small title="${esc(taskTarget(t))}">${esc(taskTarget(t))}</small></button><div class="ex-task-summary"><span class="ex-task-result ${t.status === "failed" ? "failed" : ""}">${esc(taskStatus(t))}${done && t.status !== "completed" ? ` · ${isRecycle(t) ? "已处理" : "已核验"} ${done}/${t.itemResults.length} 项` : ""}</span><small>${esc(active ? taskProgress(t, bytes) : t.status === "failed" ? "查看详情，检查失败路径后重试" : t.status === "completed" ? taskSuccess(t) : t.executionOwner === "remote" ? "Pi 独立执行" : "由这台 Mac 执行")}</small></div><div class="ex-task-actions">${taskActions(t, esc)}<button data-open-task="${esc(t.id)}">详情</button></div></div>`;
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
        // A finished trash/restore changes both the Trash view and folders.
        if (
          isRecycle(t) &&
          taskStates.has(t.id) &&
          taskStates.get(t.id) !== t.status &&
          ["completed", "failed", "stopped", "interrupted"].includes(t.status)
        ) {
          if (tab().loc.device === "local") reload = true;
        }
        if (
          taskStates.has(t.id) &&
          taskStates.get(t.id) !== "completed" &&
          t.status === "completed" &&
          sameLoc(t.destination, tab().loc)
        )
          reload = true;
        taskStates.set(t.id, t.status);
      }
      if (trashMode) await loadTrash();
      else if (reload) await load({ preserve: true });
    } catch (e) {
      if (live && currentEpoch === epoch) notify(e.message, true);
    } finally {
      polling = false;
      if (pollAgain && live) {
        pollAgain = false;
        poll();
      }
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
      trashMode = false;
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
