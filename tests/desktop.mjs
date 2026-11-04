import { _electron as electron } from "playwright";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
const dir = await mkdtemp(path.join(os.tmpdir(), "dockyard-desktop-"));
const app = await electron.launch({
  args: ["."],
  env: { ...process.env, DOCKYARD_DATA: dir },
});
try {
  const window = await app.firstWindow();
  await window.getByRole("button", { name: "文件", exact: true }).click();
  await window
    .locator("#right-count")
    .filter({ hasText: "个项目" })
    .waitFor({ timeout: 30000 });
  assert.equal(await window.evaluate(() => typeof window.require), "undefined");
  await window.screenshot({ path: "work/desktop-files.png" });
  console.log(
    "Native Electron window: real Pi directory loaded, renderer isolated",
  );
} finally {
  await app.close();
}
