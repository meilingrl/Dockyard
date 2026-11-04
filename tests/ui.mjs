import { chromium } from "playwright";
import { startServer } from "../src/server.js";
import { mkdtemp, mkdir, writeFile, readFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const dir = await mkdtemp(path.join(os.tmpdir(), "dockyard-ui-"));
await mkdir(dir + "/source/folder", { recursive: true });
await writeFile(dir + "/source/example.txt", "browser transfer");
await writeFile(dir + "/source/folder/nested.txt", "directory transfer");
await writeFile(dir + "/source/not-selected.txt", "must remain at source");
await mkdir(dir + "/target");
await mkdir("work", { recursive: true });
const app = await startServer({ dir: dir + "/state" });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
async function go(directory) {
  await page.getByLabel("当前目录路径").fill(directory);
  const loaded = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/files" &&
      url.searchParams.get("path") === directory &&
      response.ok()
    );
  });
  await page.getByLabel("当前目录路径").press("Enter");
  await loaded;
  await page
    .getByText("正在读取目录…", { exact: true })
    .waitFor({ state: "hidden" });
}
try {
  await page.goto(app.url);
  await page.getByRole("button", { name: "文件", exact: true }).click();
  await page.locator('#places [data-location="local"]').click();
  await go(dir + "/source");
  await page
    .getByRole("checkbox", { name: "选择 example.txt", exact: true })
    .check();
  await page
    .getByRole("checkbox", { name: "选择 folder", exact: true })
    .check();
  await page
    .getByRole("button", { name: "复制选中项目 ⌘C", exact: true })
    .click();
  await page.getByRole("button", { name: "新建标签", exact: true }).click();
  await go(dir + "/target");
  assert.equal(await page.locator("#explorer-tabs [data-tab]").count(), 3);
  await page.getByRole("button", { name: "粘贴 ⌘V", exact: true }).click();
  await page
    .locator("#ex-transfer")
    .getByText("已完成 · 核验通过", { exact: true })
    .waitFor({ timeout: 30000 });
  assert.equal(
    await readFile(dir + "/target/example.txt", "utf8"),
    "browser transfer",
  );
  assert.equal(
    await readFile(dir + "/target/folder/nested.txt", "utf8"),
    "directory transfer",
  );
  await assert.rejects(access(dir + "/target/not-selected.txt"), {
    code: "ENOENT",
  });
  await page.locator('#explorer-tabs [data-tab="1"]').click();
  await page
    .getByRole("checkbox", { name: "选择 not-selected.txt", exact: true })
    .waitFor();
  assert.equal(
    await page.getByLabel("当前目录路径").inputValue(),
    dir + "/source",
  );
  await page.getByRole("button", { name: "任务", exact: true }).click();
  await page.getByText("已完成", { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "UI selected file + directory copy, unselected exclusion, tabs and task history passed",
  );
  await page.screenshot({ path: "work/ui-tasks.png", fullPage: true });
} finally {
  await browser.close();
  await app.close();
}
