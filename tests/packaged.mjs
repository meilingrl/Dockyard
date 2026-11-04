import { _electron as electron } from "playwright";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
const output =
  "/Users/meilingluo/Documents/Codex/2026-11-04/macos-windows-agent-ssh/outputs";
const base = await mkdtemp(path.join(os.tmpdir(), "dockyard-package-"));
await mkdir("work", { recursive: true });
await mkdir(base + "/source");
await mkdir(base + "/target");
await writeFile(base + "/source/a.txt", "packaged app content");
const start = performance.now();
const app = await electron.launch({
  executablePath:
    output + "/Dockyard-darwin-arm64/Dockyard.app/Contents/MacOS/Dockyard",
  env: { ...process.env, DOCKYARD_DATA: base + "/state" },
});
try {
  const page = await app.firstWindow();
  await page.getByRole("button", { name: "总览", exact: true }).click();
  await page.locator(".mon-process").first().waitFor({ timeout: 30000 });
  const readyMs = performance.now() - start;
  await page.screenshot({
    path: output + "/Dockyard-overview.png",
    scale: "css",
  });
  const metrics = await app.evaluate(({ app }) =>
    app
      .getAppMetrics()
      .map((m) => ({ type: m.type, memory: m.memory, cpu: m.cpu })),
  );
  await page.getByRole("button", { name: "文件", exact: true }).click();
  await page.locator('#places [data-location="pi"]').click();
  await page
    .locator("#explorer-tabs .ex-tab.active small")
    .filter({ hasText: "Pi5" })
    .waitFor();
  await page
    .getByText("正在读取目录…", { exact: true })
    .waitFor({ state: "hidden", timeout: 30000 });
  assert.equal(
    await page.locator("#ex-files .ex-error").count(),
    0,
    "Pi directory must load without an error",
  );
  await page.locator("#ex-count").filter({ hasText: "个项目" }).waitFor();
  await page.screenshot({ path: output + "/Dockyard-files.png", scale: "css" });
  await page.locator('#places [data-location="local"]').click();
  await page.getByLabel("当前目录路径").fill(base + "/source");
  await page.getByLabel("当前目录路径").press("Enter");
  await page.getByRole("checkbox", { name: "选择 a.txt", exact: true }).check();
  await page
    .getByRole("button", { name: "复制选中项目 ⌘C", exact: true })
    .click();
  await page.getByRole("button", { name: "新建标签", exact: true }).click();
  await page.getByLabel("当前目录路径").fill(base + "/target");
  await page.getByLabel("当前目录路径").press("Enter");
  await page.getByText("此文件夹为空", { exact: true }).waitFor();
  await page.getByRole("button", { name: "粘贴 ⌘V", exact: true }).click();
  await page
    .locator("#ex-transfer")
    .getByText("已完成 · 核验通过", { exact: true })
    .waitFor({ timeout: 30000 });
  assert.equal(
    await readFile(base + "/target/a.txt", "utf8"),
    "packaged app content",
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.locator("#setting-repository").fill(base + "/repository");
  await page.locator("#setting-password").fill("package-validation-password");
  await page.getByRole("button", { name: "保存设置" }).click();
  await page.getByText("设置已保存", { exact: true }).waitFor();
  await page.getByRole("button", { name: "备份", exact: true }).click();
  await page.getByRole("button", { name: "初始化新仓库" }).click();
  await page
    .getByText("备份仓库已初始化", { exact: true })
    .waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "备份一个目录" }).click();
  await page.locator("#backup-source").fill(base + "/source");
  await page.getByRole("button", { name: "开始备份", exact: true }).click();
  await page
    .getByText("快照已保存", { exact: true })
    .waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "备份", exact: true }).click();
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await page.locator("#restore-target").fill(base + "/restored");
  await page.locator("#dialog-confirm").click();
  await page
    .getByText("恢复并核验完成", { exact: true })
    .waitFor({ timeout: 30000 });
  assert.equal(
    await readFile(base + "/restored" + base + "/source/a.txt", "utf8"),
    "packaged app content",
  );
  await page.getByRole("button", { name: "应用", exact: true }).click();
  await page
    .getByText("ssh.service", { exact: true })
    .waitFor({ timeout: 30000 });
  await writeFile(
    "work/packaged-validation.json",
    JSON.stringify(
      {
        readyMs,
        metrics,
        base,
        fileCopy: true,
        backupRestore: true,
        piMonitor: true,
        piFiles: true,
        piServices: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "Packaged app: Pi monitor/files/services, bundled transfer, backup + restore all passed. Ready " +
      readyMs.toFixed(0) +
      "ms",
  );
} finally {
  await app.close();
}
