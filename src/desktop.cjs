const { app, BrowserWindow, dialog, shell } = require("electron");
let service,
  window,
  quitting = false;
app.setName("Dockyard");
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (window) {
      window.show();
      window.focus();
    }
  });
  app.whenReady().then(async () => {
    const path = require("node:path");
    const { startServer } = await import("./server.js");
    service = await startServer({
      dir:
        process.env.DOCKYARD_DATA ||
        path.join(app.getPath("userData"), "state"),
    });
    window = new BrowserWindow({
      width: 1440,
      height: 960,
      minWidth: 1000,
      minHeight: 700,
      title: "Dockyard",
      backgroundColor: "#f5f6f8",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(service.url + "/")) event.preventDefault();
    });
    await window.loadURL(service.url);
  });
  app.on("before-quit", (event) => {
    if (!service || quitting) return;
    event.preventDefault();
    (async () => {
      if (service.tasks.list().some((t) => t.status === "running")) {
        const answer = await dialog.showMessageBox(window, {
          type: "question",
          buttons: ["继续运行", "停止本机任务并退出"],
          defaultId: 0,
          message: "仍有任务正在执行",
          detail:
            "选中文件复制需要本机保持运行，退出后可重试；旧版远端独立目录任务仍继续运行。",
        });
        if (answer.response === 0) return;
      }
      await service.close();
      quitting = true;
      app.quit();
    })();
  });
  app.on("window-all-closed", () => app.quit());
}
