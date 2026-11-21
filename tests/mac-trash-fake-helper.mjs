// Stand-in for tools/dockyard-trash used by tests/mac-trash.test.js so that
// `npm test` never touches the real ~/.Trash. Same CLI and JSON protocol.
// "Trash" is FAKE_TRASH_DIR (a generated work/ folder); a clash inside it
// gets "<name> <n>" like the system adds a timestamp. Moves and restores go
// through the real helper's rename-excl, so no-replace semantics are real.
//   FAKE_TRASH_MODE=ok (default) | fail | crash-before-receipt | crash-after-receipt
//   FAKE_TRASH_DELAY_MS=<ms> delays each trash call (stop tests)
import { spawnSync } from "node:child_process";
import { openSync, writeSync, fsyncSync, closeSync, renameSync } from "node:fs";
import path from "node:path";

const real = path.join(import.meta.dirname, "../tools/dockyard-trash");
const [command, a, b] = process.argv.slice(2);
const mode = process.env.FAKE_TRASH_MODE || "ok";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const renameExcl = (s, t) =>
  JSON.parse(
    spawnSync(real, ["rename-excl", s, t], { encoding: "utf8" }).stdout,
  );

if (command === "rename-excl") {
  out(renameExcl(a, b));
  process.exit(0);
}
if (command !== "trash") process.exit(2);
const delay = Number(process.env.FAKE_TRASH_DELAY_MS || 0);
if (delay) await new Promise((r) => setTimeout(r, delay));
if (mode === "fail") {
  out({
    ok: false,
    code: "permission-denied",
    message: "injected failure",
    nsDomain: "NSCocoaErrorDomain",
    nsCode: 513,
  });
  process.exit(1);
}
const dir = process.env.FAKE_TRASH_DIR;
const name = path.basename(a);
let trashPath;
for (let n = 1; ; n++) {
  trashPath = path.join(dir, n === 1 ? name : `${name} ${n}`);
  const r = renameExcl(a, trashPath);
  if (r.ok) break;
  if (r.code !== "exists") {
    out(r);
    process.exit(1);
  }
}
if (mode === "crash-before-receipt") process.exit(137);
const temp = b + ".tmp";
const fd = openSync(temp, "w", 0o600);
writeSync(
  fd,
  JSON.stringify({
    version: 1,
    originalPath: a,
    trashPath,
    volume: { path: "/" },
  }),
);
fsyncSync(fd);
closeSync(fd);
renameSync(temp, b);
if (mode === "crash-after-receipt") process.exit(137);
out({ ok: true, trashPath, volume: { path: "/" } });
