import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readJSON, writeJSON } from "./store.js";
import {
  listFiles,
  transfer,
  makeDirectory,
  ssh,
  quote,
  validateConfig,
  binary,
  run,
} from "./engine.js";
import {
  copySelection,
  validateSelection,
  renameItem,
} from "./file-operations.js";
import { TaskManager } from "./tasks.js";
import { Backup } from "./backup.js";
const root = path.resolve(import.meta.dirname, "..");
export async function startServer({
  dir = process.env.DOCKYARD_DATA || path.join(root, "work", "state"),
  port = 0,
} = {}) {
  const token = randomBytes(32).toString("hex");
  const configFile = path.join(dir, "config.json");
  let config = readJSON(configFile, {
    host: "192.168.2.16",
    user: "piadmin",
    port: 22,
    remoteRoot: "/srv/pi5-data/private",
    localRoot: path.join(os.homedir(), "Documents"),
    repository: "",
    password: "",
    apps: [],
  });
  const backup = () => new Backup(dir, config);
  const tasks = new TaskManager(dir, async (t, options) => {
    const frozen = t.connection || config;
    if (t.kind === "selected-copy") return copySelection(frozen, t, options);
    if (t.kind === "transfer") {
      if (t.source.device === "pi" && t.destination.device === "pi") {
        const { remoteTransfer } = await import("./remote.js");
        return remoteTransfer(frozen, t, options);
      }
      return transfer(frozen, t, options);
    }
    if (t.kind === "backup")
      return new Backup(dir, { ...config, repository: t.repository }).backup(
        t.source.path,
        options,
      );
    if (t.kind === "restore")
      return new Backup(dir, { ...config, repository: t.repository }).restore(
        t.snapshot,
        t.destination.path,
        options,
      );
    throw new Error("未知任务");
  });
  await tasks.init();
  const publicConfig = () => {
    const { password, ...publicPart } = config;
    return { ...publicPart, hasPassword: !!password };
  };
  const json = (res, value, status = 200) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(value));
  };
  let address;
  let monitorCache = null,
    monitorAt = 0,
    monitorPending;
  const monitor = async () => {
    if (monitorCache && Date.now() - monitorAt < 4000) return monitorCache;
    if (monitorPending) return monitorPending;
    monitorPending = (async () => {
      const result = JSON.parse(
        await ssh(
          config,
          "python3 /srv/pi5-data/private/dockyard-runtime/monitor.py",
        ),
      );
      monitorCache = result;
      monitorAt = Date.now();
      return result;
    })();
    try {
      return await monitorPending;
    } finally {
      monitorPending = null;
    }
  };
  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host;
      if (host !== new URL(address).host) {
        json(res, { error: "Invalid host" }, 403);
        return;
      }
      const url = new URL(req.url, address);
      if (req.headers.origin && req.headers.origin !== address) {
        json(res, { error: "Origin rejected" }, 403);
        return;
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
      );
      if (!url.pathname.startsWith("/api/")) {
        const files = {
          "/": "index.html",
          "/app.js": "app.js",
          "/style.css": "style.css",
          "/explorer.js": "explorer.js",
          "/icons.js": "icons.js",
          "/explorer.css": "explorer.css",
          "/monitor.js": "monitor.js",
          "/monitor.css": "monitor.css",
        };
        if (!files[url.pathname]) {
          res.writeHead(404);
          res.end();
          return;
        }
        let data = await readFile(path.join(root, "ui", files[url.pathname]));
        if (url.pathname === "/")
          data = Buffer.from(data.toString().replace("SESSION_TOKEN", token));
        res.setHeader(
          "Content-Type",
          url.pathname === "/"
            ? "text/html; charset=utf-8"
            : url.pathname.endsWith(".js")
              ? "text/javascript; charset=utf-8"
              : "text/css; charset=utf-8",
        );
        res.setHeader("Cache-Control", "no-store");
        res.end(data);
        return;
      }
      if (req.headers["x-dockyard-token"] !== token) {
        json(res, { error: "Session required" }, 401);
        return;
      }
      let body = {};
      if (req.method === "POST") {
        let data = "";
        for await (const b of req) {
          data += b;
          if (data.length > 100000) throw new Error("请求过大");
        }
        body = JSON.parse(data || "{}");
      }
      const route = req.method + " " + url.pathname;
      if (route === "GET /api/config") return json(res, publicConfig());
      if (route === "POST /api/config") {
        if (tasks.list().some((t) => t.status === "running"))
          throw new Error("任务运行时不能更改连接设置");
        const next = { ...config };
        for (const k of [
          "host",
          "user",
          "port",
          "remoteRoot",
          "localRoot",
          "repository",
          "apps",
        ])
          if (body[k] !== undefined) next[k] = body[k];
        if (body.password) next.password = body.password;
        validateConfig(next);
        if (
          !path.isAbsolute(next.localRoot) ||
          !next.remoteRoot.startsWith("/")
        )
          throw new Error("根目录需要绝对路径");
        if (next.apps && !Array.isArray(next.apps))
          throw new Error("应用列表格式错误");
        config = next;
        writeJSON(configFile, config);
        monitorCache = null;
        return json(res, publicConfig());
      }
      if (route === "GET /api/health") {
        const versions = await Promise.allSettled(
          ["rclone", "restic"].map((name) => run(binary(name), ["version"])),
        );
        return json(res, {
          engines: versions.map((v, i) => ({
            name: ["rclone", "restic"][i],
            ok: v.status === "fulfilled",
            version:
              v.status === "fulfilled"
                ? v.value.split("\n")[0]
                : v.reason.message,
          })),
        });
      }
      if (route === "GET /api/files")
        return json(
          res,
          await listFiles(config, {
            device: url.searchParams.get("device"),
            path: url.searchParams.get("path"),
          }),
        );
      if (route === "POST /api/mkdir") {
        await makeDirectory(config, body);
        return json(res, { ok: true });
      }
      if (route === "POST /api/paste") {
        const frozen = {
          host: config.host,
          user: config.user,
          port: Number(config.port),
        };
        const selection = await validateSelection(frozen, body);
        return json(
          res,
          tasks.create({
            kind: "selected-copy",
            sources: selection.sources,
            destination: selection.destination,
            connection: frozen,
            clientAttached: true,
          }),
          201,
        );
      }
      if (route === "POST /api/rename") {
        if (tasks.list().some((t) => t.status === "running"))
          throw new Error("任务运行时不能重命名");
        return json(res, await renameItem(config, body));
      }
      if (route === "GET /api/monitor") return json(res, await monitor());
      if (route === "GET /api/services") {
        const output = await ssh(
          config,
          "systemctl list-units --type=service --all --no-pager --output=json",
        );
        return json(res, JSON.parse(output));
      }
      if (route === "GET /api/service-log") {
        const unit = url.searchParams.get("unit");
        if (!/^[a-zA-Z0-9_.@:-]+\.service$/.test(unit))
          throw new Error("服务名称无效");
        return json(res, {
          text: await ssh(
            config,
            "journalctl --no-pager -n 80 -u " + quote(unit),
          ),
        });
      }
      if (route === "GET /api/tasks") return json(res, tasks.list());
      if (route === "POST /api/tasks") {
        if (!["transfer", "backup", "restore"].includes(body.kind))
          throw new Error("任务类型无效");
        const spec = {
          kind: body.kind,
          source: body.source,
          destination: body.destination,
          snapshot: body.snapshot,
          repository: config.repository,
          connection: {
            host: config.host,
            user: config.user,
            port: Number(config.port),
          },
        };
        if (spec.kind === "transfer") {
          const { validateTransfer } = await import("./engine.js");
          await validateTransfer(config, spec);
        }
        if (spec.kind !== "transfer") backup().env();
        return json(res, tasks.create(spec), 201);
      }
      if (route === "POST /api/retry") return json(res, tasks.retry(body.id));
      if (route === "POST /api/stop") return json(res, tasks.stop(body.id));
      if (route === "POST /api/backup/init")
        return json(res, await backup().init());
      if (route === "GET /api/snapshots")
        return json(res, await backup().snapshots());
      json(res, { error: "接口不存在" }, 404);
    } catch (e) {
      json(res, { error: e.message }, 400);
    }
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  address = "http://127.0.0.1:" + server.address().port;
  return {
    url: address,
    token,
    tasks,
    close: async () => {
      await tasks.shutdown();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  const app = await startServer({ port: Number(process.env.PORT || 47831) });
  console.log("Dockyard " + app.url);
  for (const sig of ["SIGTERM", "SIGINT"])
    process.on(sig, async () => {
      await app.close();
      process.exit(0);
    });
}
