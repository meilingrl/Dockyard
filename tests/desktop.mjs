import { _electron as electron } from "playwright";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
const dir = await mkdtemp(path.join(os.tmpdir(), "dockyard-desktop-"));
await mkdir(dir + "/fixture");
await writeFile(dir + "/fixture/native-window.txt", "desktop fixture");
await mkdir("work", { recursive: true });
const app = await electron.launch({
  args: ["."],
  env: { ...process.env, DOCKYARD_DATA: dir + "/state" },
});
try {
  const window = await app.firstWindow();
  await window.getByRole("button", { name: "文件", exact: true }).click();
  await window.locator('#places [data-location="local"]').click();
  await window.getByLabel("当前目录路径").fill(dir + "/fixture");
  await window.getByLabel("当前目录路径").press("Enter");
  await window
    .getByRole("checkbox", { name: "选择 native-window.txt", exact: true })
    .waitFor();
  assert.equal(await window.evaluate(() => typeof window.require), "undefined");
  assert.equal(await window.locator("#explorer-tabs [data-tab]").count(), 2);
  await window.locator('#places [data-location="pi"]').click();
  await window
    .locator("#explorer-tabs .ex-tab.active small")
    .filter({ hasText: "Pi5" })
    .waitFor();
  await window
    .getByText("正在读取目录…", { exact: true })
    .waitFor({ state: "hidden", timeout: 30000 });
  assert.equal(
    await window.locator("#ex-files .ex-error").count(),
    0,
    "Pi directory must load without an error",
  );
  await window.locator("#ex-count").filter({ hasText: "个项目" }).waitFor();
  await window.screenshot({ path: "work/desktop-files.png" });
  await window.getByRole("button", { name: "总览", exact: true }).click();
  await window.locator(".mon-process").first().waitFor({ timeout: 30000 });
  await window.getByRole("button", { name: "暂停", exact: true }).click();
  assert.equal(
    await window
      .getByRole("button", { name: "继续采样", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  console.log(
    "Native Electron: local fixture, Pi tab, live monitor, renderer isolation passed",
  );
} finally {
  await app.close();
}
