import { chromium } from "playwright";
import { startServer } from "../src/server.js";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const dir = await mkdtemp(path.join(os.tmpdir(), "dockyard-ui-"));
await mkdir(dir + "/source");
await writeFile(dir + "/source/example.txt", "browser transfer");
await mkdir(dir + "/target");
const app = await startServer({ dir: dir + "/state" });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto(app.url);
  await page.getByRole("button", { name: "文件", exact: true }).click();
  await page.locator("#left-device").selectOption("local");
  await page.locator("#left-path").fill(dir + "/source");
  await page.locator("#left-go").click();
  await page.locator("#right-device").selectOption("local");
  await page.locator("#right-path").fill(dir + "/target");
  await page.locator("#right-go").click();
  await page.locator("#left-list").getByText("example.txt").waitFor();
  await page.getByRole("button", { name: "左侧 → 右侧" }).click();
  await page.getByRole("button", { name: "开始复制并核验" }).click();
  await page
    .getByText("已完成", { exact: true })
    .first()
    .waitFor({ timeout: 30000 });
  assert.equal(
    await readFile(dir + "/target/example.txt", "utf8"),
    "browser transfer",
  );
  assert.deepEqual(errors, []);
  console.log("UI actual copy / verify / task history passed");
  await page.screenshot({ path: "work/ui-tasks.png", fullPage: true });
} finally {
  await browser.close();
  await app.close();
}
