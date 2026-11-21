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
      if (
        service.tasks
          .list()
          .some((t) =>
            [
              "queued",
              "running",
              "cancelling",
              "awaiting-reconciliation",
            ].includes(t.status),
          )
      ) {
        const answer = await dialog.showMessageBox(window, {
          type: "question",
          buttons: ["继续运行", "退出并保留队列"],
          defaultId: 0,
          message: "仍有未结束的任务",
          detail:
            "退出会中断本机正在执行的任务，重新打开后需手动继续；排队任务保留并在重开后执行。Pi 独立任务继续执行；重开后自动查询状态，连接失败时保留待确认并暂停后续队列。",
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
