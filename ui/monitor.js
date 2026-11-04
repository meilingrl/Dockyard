const columns = [
  ["name", "进程名称", 280],
  ["pid", "PID", 90],
  ["cpu_percent", "CPU", 110],
  ["memory_percent", "内存", 110],
  ["status", "状态", 150],
];
const number = (value) =>
  value == null || value === "" || !Number.isFinite(Number(value))
    ? null
    : Number(value);
const percent = (value) =>
  number(value) == null ? "—" : `${Number(value).toFixed(1)}%`;

export function createMonitor({ api, esc, bytes }) {
  let host, root, timer, controller, resizeCleanup;
  let generation = 0,
    busy = false,
    paused = false,
    interval = 5000;
  let data = null,
    lastUpdate = null,
    error = "",
    selected = null;
  let query = "",
    sort = "cpu_percent",
    direction = -1;
  const history = [];
  const widths = columns.map((c) => c[2]);
  const $ = (selector) => root.querySelector(selector);
  const safeBytes = (value) =>
    number(value) == null ? "—" : bytes(Number(value));
  const processes = () =>
    (Array.isArray(data?.processes) ? data.processes : []).filter(
      (p) => p && p.pid != null,
    );
  const visible = () =>
    processes()
      .filter(
        (p) =>
          !query ||
          `${p.name} ${p.pid} ${p.status}`.toLocaleLowerCase().includes(query),
      )
      .sort((a, b) => {
        const numeric = ["pid", "cpu_percent", "memory_percent"].includes(sort);
        const av = numeric ? number(a[sort]) : String(a[sort] ?? "");
        const bv = numeric ? number(b[sort]) : String(b[sort] ?? "");
        if (av == null || bv == null)
          return av == null ? (bv == null ? 0 : 1) : -1;
        const cmp = numeric
          ? av - bv
          : av.localeCompare(bv, "zh-CN", { numeric: true });
        return cmp * direction || Number(a.pid) - Number(b.pid);
      });

  function graph(key, label) {
    const samples = history.filter((s) => number(s[key]) != null);
    if (!samples.length)
      return '<div class="mon-history-empty">等待真实采样</div>';
    const end = history.at(-1).at;
    const start = end - 300000;
    const point = (s) => [
      Math.max(0, (s.at - start) / 300000) * 176 + 2,
      43 - Math.min(100, Math.max(0, s[key])) * 0.4,
    ];
    // Break lines across pauses and failed requests; missing periods are not invented.
    const segments = [];
    for (const sample of samples) {
      const previous = segments.at(-1)?.at(-1);
      if (
        !previous ||
        sample.at - previous.at >
          Math.max(sample.interval, previous.interval) * 1.8
      )
        segments.push([]);
      segments.at(-1).push(sample);
    }
    return `<svg class="mon-graph" viewBox="0 0 180 46" role="img" aria-label="${label}，最近五分钟已接收的 ${samples.length} 个样本"><path class="mon-grid-line" d="M2 3H178 M2 23H178 M2 43H178"/>${segments.map((segment) => `<polyline points="${segment.map((s) => point(s).join(",")).join(" ")}"/>`).join("")}${samples
      .map((s) => {
        const [x, y] = point(s);
        return `<circle cx="${x}" cy="${y}" r="1.6"/>`;
      })
      .join("")}</svg>`;
  }

  function renderResources() {
    const disks = Array.isArray(data?.fs) ? data.fs : [];
    $(".mon-resources").innerHTML =
      `<div class="mon-device"><strong>${esc(data?.system?.hostname || "远程设备")}</strong><span>${esc(data?.system?.linux_distro || data?.system?.os_name || "等待设备信息")}</span></div>
      <section class="mon-resource"><div><strong>CPU</strong><b>${percent(data?.cpu?.total)}</b></div>${graph("cpu", "CPU 使用率")}<span>总处理器使用率</span></section>
      <section class="mon-resource"><div><strong>内存</strong><b>${percent(data?.mem?.percent)}</b></div>${graph("mem", "内存使用率")}<span>${safeBytes(data?.mem?.used)} / ${safeBytes(data?.mem?.total)}</span></section>
      <div class="mon-history-note">最近 5 分钟 · 仅本次采样<br>空白区表示未采集</div>
      <section class="mon-disks"><h3>存储空间</h3>${disks.length ? disks.map((d) => `<div class="mon-disk"><strong title="${esc(d.mnt_point || "")}">${esc(d.mnt_point || "磁盘")}</strong><progress max="100" value="${Math.max(0, Math.min(100, number(d.percent) ?? 0))}" aria-label="${esc(d.mnt_point || "磁盘")} 已用空间"></progress><span>${percent(d.percent)} 已用 · ${safeBytes(d.free ?? (number(d.size) != null && number(d.used) != null ? d.size - d.used : null))} 可用</span></div>`).join("") : "<span>暂无磁盘数据</span>"}</section>`;
  }

  function renderDetails() {
    const p = processes().find((p) => String(p.pid) === selected);
    const details = $(".mon-details");
    if (selected == null) {
      details.innerHTML = "<span>选择进程查看详情</span>";
      return;
    }
    if (!p) {
      details.innerHTML = `<span>PID ${esc(selected)} 已不在最近的进程列表中</span>`;
      return;
    }
    details.innerHTML = `<strong title="${esc(p.name || "")}">${esc(p.name || "未命名进程")}</strong><span>PID <b>${esc(p.pid)}</b></span><span>CPU <b>${percent(p.cpu_percent)}</b></span><span>内存 <b>${percent(p.memory_percent)}</b></span><span>状态 <b>${esc(p.status || "—")}</b></span>`;
  }

  function renderTable() {
    const viewport = $(".mon-table-scroll");
    const top = viewport.scrollTop,
      left = viewport.scrollLeft;
    const focused = document.activeElement?.closest(".mon-process");
    const focusedPid = focused?.dataset.pid;
    const rows = visible();
    $(".mon-body").innerHTML = rows.length
      ? rows
          .map(
            (p) =>
              `<tr class="mon-process${String(p.pid) === selected ? " mon-selected" : ""}" data-pid="${esc(p.pid)}" tabindex="${String(p.pid) === selected ? "0" : "-1"}" aria-selected="${String(p.pid) === selected}"><td title="${esc(p.name || "")}"><span class="mon-process-icon" aria-hidden="true">▤</span>${esc(p.name || "未命名进程")}</td><td>${esc(p.pid)}</td><td class="mon-numeric">${percent(p.cpu_percent)}</td><td class="mon-numeric">${percent(p.memory_percent)}</td><td>${esc(p.status || "—")}</td></tr>`,
          )
          .join("")
      : `<tr><td colspan="5" class="mon-empty">${data ? "没有匹配的进程" : "正在读取进程列表…"}</td></tr>`;
    if (rows.length && !$('.mon-process[tabindex="0"]'))
      $(".mon-process").tabIndex = 0;
    for (const th of root.querySelectorAll("th[data-sort]")) {
      th.setAttribute(
        "aria-sort",
        th.dataset.sort === sort
          ? direction === 1
            ? "ascending"
            : "descending"
          : "none",
      );
      th.querySelector(".mon-sort-mark").textContent =
        th.dataset.sort === sort ? (direction === 1 ? "↑" : "↓") : "";
    }
    if (focusedPid)
      Array.from(root.querySelectorAll(".mon-process"))
        .find((r) => r.dataset.pid === focusedPid)
        ?.focus({ preventScroll: true });
    viewport.scrollTop = top;
    viewport.scrollLeft = left;
    $(".mon-count").textContent =
      `${rows.length} / ${processes().length} 个进程`;
    renderDetails();
  }

  function renderStatus() {
    const status = $(".mon-status");
    status.textContent = `${error ? "数据已过期" : paused ? "已暂停" : busy ? "正在刷新" : "实时监控"}${lastUpdate ? ` · 更新于 ${new Date(lastUpdate).toLocaleTimeString()}` : ""}`;
    status.classList.toggle("mon-stale", !!error);
    const alert = $(".mon-error");
    alert.hidden = !error;
    alert.textContent = error
      ? `读取失败：${error}${data ? "。保留上次数据，等待重试。" : "。可点击刷新重试。"}`
      : "";
    $(".mon-pause").textContent = paused ? "继续采样" : "暂停";
    $(".mon-pause").setAttribute("aria-pressed", String(paused));
    $(".mon-refresh").disabled = busy;
  }

  function schedule() {
    clearTimeout(timer);
    if (root && !paused) timer = setTimeout(refresh, interval);
  }

  async function refresh() {
    if (!root || busy) return;
    clearTimeout(timer);
    const current = generation;
    busy = true;
    renderStatus();
    try {
      const next = await api("monitor");
      if (!root || current !== generation) return;
      if (!next || typeof next !== "object" || !Array.isArray(next.processes))
        throw new Error("监控数据格式不完整");
      data = next;
      lastUpdate = Date.now();
      error = "";
      history.push({
        at: lastUpdate,
        cpu: number(data.cpu?.total),
        mem: number(data.mem?.percent),
        interval,
      });
      while (history.length && history[0].at < lastUpdate - 300000)
        history.shift();
      renderResources();
      renderTable();
    } catch (e) {
      if (!root || current !== generation) return;
      error = e.message || String(e);
    } finally {
      if (root && current === generation) {
        busy = false;
        renderStatus();
        schedule();
      }
    }
  }

  function selectRow(row, focus = false) {
    if (!row) return;
    selected = row.dataset.pid;
    for (const r of root.querySelectorAll(".mon-process")) {
      const active = r === row;
      r.classList.toggle("mon-selected", active);
      r.setAttribute("aria-selected", String(active));
      r.tabIndex = active ? 0 : -1;
    }
    if (focus) {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    }
    renderDetails();
  }

  function destroy() {
    generation++;
    clearTimeout(timer);
    resizeCleanup?.();
    resizeCleanup = null;
    controller?.abort();
    root?.remove();
    root = null;
    host = null;
    busy = false;
  }

  function mount(container) {
    destroy();
    host = container;
    controller = new AbortController();
    root = document.createElement("section");
    root.className = "mon-root";
    root.setAttribute("aria-label", "活动监控");
    root.innerHTML = `<div class="mon-toolbar"><h2>活动监控</h2><label class="mon-search"><span aria-hidden="true">⌕</span><input type="search" placeholder="搜索进程名称、PID、状态" aria-label="搜索进程"></label><button class="mon-refresh" type="button">刷新</button><button class="mon-pause" type="button" aria-pressed="false">暂停</button><label class="mon-interval-label">采样 <select class="mon-interval" aria-label="采样间隔"><option value="5000">5 秒</option><option value="10000">10 秒</option><option value="30000">30 秒</option></select></label></div>
      <div class="mon-error" role="alert" hidden></div><div class="mon-workspace"><aside class="mon-resources" aria-label="资源使用情况"></aside><div class="mon-main"><div class="mon-table-scroll" tabindex="0" aria-label="进程列表"><table class="mon-table"><colgroup>${columns.map((c, i) => `<col style="width:${widths[i]}px">`).join("")}</colgroup><thead><tr>${columns.map(([key, label], i) => `<th data-sort="${key}" scope="col" aria-sort="none"><button type="button" class="mon-sort" data-key="${key}">${label}<span class="mon-sort-mark"></span></button><span class="mon-resizer" data-index="${i}" role="separator" aria-orientation="vertical" aria-label="调整${label}列宽" tabindex="0"></span></th>`).join("")}</tr></thead><tbody class="mon-body"></tbody></table></div><div class="mon-details" aria-label="所选进程详情"></div></div></div><footer class="mon-footer"><span class="mon-count"></span><span class="mon-status" role="status"></span></footer>`;
    host.replaceChildren(root);
    $(".mon-search input").value = query;
    $(".mon-interval").value = String(interval);
    const on = (el, event, listener) =>
      el.addEventListener(event, listener, { signal: controller.signal });
    on($(".mon-search input"), "input", (e) => {
      query = e.target.value.trim().toLocaleLowerCase();
      renderTable();
    });
    on($(".mon-refresh"), "click", refresh);
    on($(".mon-pause"), "click", () => {
      paused = !paused;
      clearTimeout(timer);
      renderStatus();
      if (!paused) refresh();
    });
    on($(".mon-interval"), "change", (e) => {
      interval = Number(e.target.value);
      schedule();
    });
    on(root, "click", (e) => {
      const button = e.target.closest(".mon-sort");
      if (button) {
        direction =
          sort === button.dataset.key
            ? -direction
            : ["name", "status", "pid"].includes(button.dataset.key)
              ? 1
              : -1;
        sort = button.dataset.key;
        renderTable();
      }
      selectRow(e.target.closest(".mon-process"));
    });
    on($(".mon-table-scroll"), "keydown", (e) => {
      if (
        !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) ||
        e.target.closest("thead")
      )
        return;
      const rows = Array.from(root.querySelectorAll(".mon-process"));
      if (!rows.length) return;
      const index = rows.findIndex((r) => r.dataset.pid === selected);
      const next =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? rows.length - 1
            : Math.max(
                0,
                Math.min(
                  rows.length - 1,
                  index + (e.key === "ArrowDown" ? 1 : -1),
                ),
              );
      e.preventDefault();
      selectRow(rows[next], true);
    });
    const setWidth = (i, width) => {
      widths[i] = Math.max(72, Math.min(900, width));
      root.querySelectorAll("col")[i].style.width = `${widths[i]}px`;
    };
    for (const handle of root.querySelectorAll(".mon-resizer")) {
      on(handle, "keydown", (e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          setWidth(
            Number(handle.dataset.index),
            widths[Number(handle.dataset.index)] +
              (e.key === "ArrowRight" ? 16 : -16),
          );
        }
      });
      on(handle, "pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        resizeCleanup?.();
        const index = Number(handle.dataset.index),
          start = e.clientX,
          width = widths[index];
        const move = (event) => setWidth(index, width + event.clientX - start);
        const stop = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", stop);
          window.removeEventListener("pointercancel", stop);
          root?.classList.remove("mon-resizing");
          resizeCleanup = null;
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", stop);
        window.addEventListener("pointercancel", stop);
        resizeCleanup = stop;
        root.classList.add("mon-resizing");
      });
    }
    renderResources();
    renderTable();
    renderStatus();
    if (!paused || !data) refresh();
  }
  return { mount, destroy };
}
