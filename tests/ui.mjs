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
    .getByText("内容核验通过", { exact: true })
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

// B1-local: Move to Trash / Dockyard Trash view / Restore with keep-both.
// Uses the fake Trash helper (a work/ folder stands in for ~/.Trash), so the
// real Trash is never touched here; see `npm run test:mac-trash` for that.
{
  const { makeWork, file, repo } = await import("./mac-trash-util.mjs");
  const { rm, readdir } = await import("node:fs/promises");
  const { dir: work, tag } = await makeWork("ui");
  const fakeTrash = work + "/fake-trash";
  await mkdir(fakeTrash);
  await mkdir(work + "/home");
  process.env.FAKE_TRASH_DIR = fakeTrash;
  const name = `note-${tag}.txt`;
  await file(`${work}/home/${name}`, "original note");
  await file(`${work}/home/other-${tag}.txt`, "stays");
  const app2 = await startServer({
    dir: work + "/state",
    trashHelper: [process.execPath, repo + "/tests/mac-trash-fake-helper.mjs"],
    trashDirs: [fakeTrash],
  });
  const browser2 = await chromium.launch({ headless: true });
  const page2 = await browser2.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors2 = [];
  page2.on("pageerror", (e) => errors2.push(e.message));
  try {
    await page2.goto(app2.url);
    await page2.getByRole("button", { name: "文件", exact: true }).click();
    await page2.locator('#places [data-location="local"]').click();
    const pathBox = page2.getByLabel("当前目录路径");
    await pathBox.fill(work + "/home");
    await pathBox.press("Enter");
    const row = page2.locator(`[data-file="${name}"]`);
    await row.click();
    // ⌘⌫ opens the confirmation; cancelling leaves everything in place.
    await page2.keyboard.press("Meta+Backspace");
    await page2.getByRole("heading", { name: "移到废纸篓" }).waitFor();
    assert.match(
      await page2.locator("#dialog-content").innerText(),
      /Finder 中清空/,
    );
    await page2.locator("#dialog-cancel").click();
    assert.deepEqual(await readdir(fakeTrash), []);
    // Context menu → confirm.
    await row.click({ button: "right" });
    await page2.locator('.ex-menu [data-action="trash"]').click();
    await page2.screenshot({ path: "work/ui-trash-dialog.png" });
    await page2.locator("#dialog-confirm").click();
    await page2
      .locator("#ex-transfer")
      .getByText("已移到废纸篓，可在 Dockyard 废纸篓中恢复", { exact: true })
      .waitFor({ timeout: 15000 });
    await row.waitFor({ state: "detached" });
    assert.deepEqual(await readdir(fakeTrash), [name]);
    // Someone creates a new file with the same name meanwhile.
    await file(`${work}/home/${name}`, "newer note");
    await page2.locator("#places [data-trash]").click();
    const entry = page2.locator("#ex-files tr[data-state=trashed]");
    await entry.getByText(name, { exact: true }).waitFor();
    assert.match(
      await page2.locator(".ex-trash-note").innerText(),
      /合计 13 B/,
    );
    await entry.click();
    await page2.screenshot({ path: "work/ui-trash-view.png" });
    await page2.getByRole("button", { name: "恢复 1 项" }).click();
    await page2
      .locator("#ex-transfer")
      .getByText("已恢复，1 项因同名已改名", { exact: true })
      .waitFor({ timeout: 15000 });
    await page2.getByText("Dockyard 废纸篓中没有项目").waitFor();
    assert.equal(
      await readFile(`${work}/home/note-${tag} 2.txt`, "utf8"),
      "original note",
    );
    assert.equal(await readFile(`${work}/home/${name}`, "utf8"), "newer note");
    await page2.getByRole("button", { name: "任务", exact: true }).click();
    await page2.locator("details[data-key=items] summary").first().click();
    await page2
      .getByText(`同名自动保留两份：${name} → note-${tag} 2.txt`)
      .waitFor();
    await page2.screenshot({ path: "work/ui-trash-tasks.png", fullPage: true });
    assert.deepEqual(errors2, []);
    console.log(
      "UI move to Trash (⌘⌫ cancel, menu confirm), Trash view and keep-both restore passed",
    );
  } finally {
    await browser2.close();
    await app2.close();
    await rm(work, { recursive: true, force: true });
  }
}
