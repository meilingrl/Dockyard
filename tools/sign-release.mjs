import { execFileSync } from "node:child_process";
const bundle = process.argv[2] || "dist/Dockyard-darwin-arm64/Dockyard.app";
// Seal the final Info.plist and retain the app identity across local builds.
execFileSync(
  "/usr/bin/codesign",
  [
    "--force",
    "--deep",
    "--sign",
    "-",
    "--identifier",
    "local.dockyard.desktop",
    bundle,
  ],
  { stdio: "inherit" },
);
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], {
  stdio: "inherit",
});
