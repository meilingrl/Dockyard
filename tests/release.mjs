import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
const bundle =
  process.env.DOCKYARD_RELEASE || "dist/Dockyard-darwin-arm64/Dockyard.app";
test("release declares local network purpose for normal macOS launch", () => {
  const value = execFileSync(
    "/usr/libexec/PlistBuddy",
    [
      "-c",
      "Print :NSLocalNetworkUsageDescription",
      bundle + "/Contents/Info.plist",
    ],
    { encoding: "utf8" },
  );
  assert.ok(value.includes("树莓派"));
});

test("release signature seals the bundle with Dockyard identity", () => {
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  const result = spawnSync("/usr/bin/codesign", ["-d", "--verbose=2", bundle], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /^Identifier=local\.dockyard\.desktop$/m);
});

test("release ships the Mac Trash helper unpacked, signed and runnable", () => {
  const helper =
    bundle + "/Contents/Resources/app.asar.unpacked/tools/dockyard-trash";
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", helper]);
  const out = execFileSync(helper, ["--version"], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(out), { ok: true, version: 1 });
});
