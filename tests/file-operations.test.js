import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  symlink,
  chmod,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as files from "../src/file-operations.js";
import { startServer } from "../src/server.js";
const config = { host: "localhost", user: "test", port: 22 };
const local = (path) => ({ device: "local", path });
async function fixture() {
  const b = await mkdtemp(path.join(os.tmpdir(), "dockyard-files-"));
  await mkdir(b + "/source");
  await mkdir(b + "/target");
  return b;
}
test("selected files and directories retain names, repeat safely and verify only selected files", async () => {
  const b = await fixture(),
    name = " #资料 ' $() `.txt ";
  await writeFile(b + "/source/" + name, "selected bytes");
  await writeFile(b + "/source/unselected", "must not appear");
  await mkdir(b + "/source/folder");
  await mkdir(b + "/source/folder/empty");
  await writeFile(b + "/source/folder/nested", "nested bytes");
  const spec = {
    sources: [local(b + "/source/" + name), local(b + "/source/folder")],
    destination: local(b + "/target"),
  };
  for (let i = 0; i < 2; i++)
    assert.equal((await files.copySelection(config, spec)).verified, true);
  assert.equal(await readFile(b + "/target/" + name, "utf8"), "selected bytes");
  assert.equal(
    await readFile(b + "/target/folder/nested", "utf8"),
    "nested bytes",
  );
  assert.ok((await stat(b + "/target/folder/empty")).isDirectory());
  await assert.rejects(stat(b + "/target/unselected"));
});
test("same-size conflict is refused and both contents remain intact", async () => {
  const b = await fixture();
  await writeFile(b + "/source/a", "new");
  await writeFile(b + "/target/a", "old");
  await assert.rejects(
    files.copySelection(config, {
      sources: [local(b + "/source/a")],
      destination: local(b + "/target"),
    }),
  );
  assert.equal(await readFile(b + "/target/a", "utf8"), "old");
  assert.equal(await readFile(b + "/source/a", "utf8"), "new");
});
test("rejects missing source, non-directory destination, nested destination and symlink aliases", async () => {
  const b = await fixture();
  await writeFile(b + "/source/a", "data");
  await symlink(b + "/source", b + "/alias");
  for (const spec of [
    { sources: [local(b + "/missing")], destination: local(b + "/target") },
    { sources: [local(b + "/source")], destination: local(b + "/source/a") },
    { sources: [local(b + "/source")], destination: local(b + "/source") },
    { sources: [local(b + "/source")], destination: local(b + "/alias") },
    { sources: [], destination: local(b + "/target") },
  ])
    await assert.rejects(files.validateSelection(config, spec));
});
test("rename atomically refuses existing files and directories and accepts literal names", async () => {
  const b = await fixture();
  await writeFile(b + "/source/a", "new");
  await writeFile(b + "/source/b", "old");
  await assert.rejects(
    files.renameItem(config, { source: local(b + "/source/a"), newName: "b" }),
  );
  assert.equal(await readFile(b + "/source/b", "utf8"), "old");
  for (const newName of [
    "../escape",
    "a/b",
    ".",
    "..",
    "",
    "line\nbreak",
    "a\\b",
  ])
    await assert.rejects(
      files.renameItem(config, { source: local(b + "/source/a"), newName }),
    );
  const name = "新 ' $() `.txt";
  await files.renameItem(config, {
    source: local(b + "/source/a"),
    newName: name,
  });
  assert.equal(await readFile(b + "/source/" + name, "utf8"), "new");
  await mkdir(b + "/source/dir");
  await mkdir(b + "/source/other");
  await assert.rejects(
    files.renameItem(config, {
      source: local(b + "/source/dir"),
      newName: "other",
    }),
  );
  await files.renameItem(config, {
    source: local(b + "/source/dir"),
    newName: "renamed",
  });
  assert.ok((await stat(b + "/source/renamed")).isDirectory());
});
test("paste API persists selected-copy task and rename API changes actual file", async () => {
  const b = await fixture();
  await writeFile(b + "/source/a", "bytes");
  const app = await startServer({ dir: b + "/state" });
  const post = async (route, body) => {
    const r = await fetch(app.url + route, {
      method: "POST",
      headers: {
        "x-dockyard-token": app.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    const r = await post("/api/paste", {
      sources: [local(b + "/source/a")],
      destination: local(b + "/target"),
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.kind, "selected-copy");
    assert.equal((await app.tasks.wait(r.body.id)).status, "completed");
    assert.equal(
      (
        await post("/api/rename", {
          source: local(b + "/target/a"),
          newName: "b",
        })
      ).status,
      200,
    );
    assert.equal(await readFile(b + "/target/b", "utf8"), "bytes");
    assert.equal(
      JSON.parse(await readFile(b + "/state/tasks.json"))[0].kind,
      "selected-copy",
    );
  } finally {
    await app.close();
  }
});
test("cancelled paste can resume without replacing destination and keeps all selected content", async () => {
  const b = await fixture();
  await writeFile(b + "/source/a", "selected");
  const spec = {
    sources: [local(b + "/source/a")],
    destination: local(b + "/target"),
  };
  const controller = new AbortController();
  await assert.rejects(
    files.copySelection(config, spec, {
      signal: controller.signal,
      onProgress: () => controller.abort(),
    }),
  );
  assert.equal((await files.copySelection(config, spec)).verified, true);
  assert.equal(await readFile(b + "/target/a", "utf8"), "selected");
});
test("existing symlink destinations and duplicate selected names are rejected", async () => {
  const b = await fixture();
  await writeFile(b + "/source/a", "source");
  await writeFile(b + "/outside", "outside");
  await symlink(b + "/outside", b + "/target/a");
  await assert.rejects(
    files.copySelection(config, {
      sources: [local(b + "/source/a")],
      destination: local(b + "/target"),
    }),
  );
  assert.equal(await readFile(b + "/outside", "utf8"), "outside");
  await assert.rejects(
    files.validateSelection(config, {
      sources: [local(b + "/source/a"), local(b + "/source/a")],
      destination: local(b + "/target"),
    }),
  );
});
test("directory paste refuses nested destination symlinks without writing through them", async () => {
  const b = await fixture();
  await mkdir(b + "/source/folder/nested", { recursive: true });
  await writeFile(b + "/source/folder/nested/new", "source");
  await mkdir(b + "/target/folder");
  await mkdir(b + "/outside");
  await writeFile(b + "/outside/keep", "original");
  await symlink(b + "/outside", b + "/target/folder/nested");
  await assert.rejects(
    files.copySelection(config, {
      sources: [local(b + "/source/folder")],
      destination: local(b + "/target"),
    }),
  );
  assert.equal(await readFile(b + "/outside/keep", "utf8"), "original");
  await assert.rejects(stat(b + "/outside/new"));
});
test("selected copy reports real rclone byte statistics", async () => {
  const b = await fixture();
  await writeFile(b + "/source/a", "measured bytes");
  const progress = [];
  await files.copySelection(
    config,
    { sources: [local(b + "/source/a")], destination: local(b + "/target") },
    { onProgress: (p) => progress.push(p) },
  );
  assert.ok(progress.some((p) => p.bytes === 14));
});
test("dangling destination symlinks are rejected before copying", async () => {
  const b = await fixture();
  await writeFile(b + "/source/a", "source");
  await symlink(b + "/missing", b + "/target/a");
  await assert.rejects(
    files.validateSelection(config, {
      sources: [local(b + "/source/a")],
      destination: local(b + "/target"),
    }),
  );
});
test(
  "unwritable destination is reported as DESTINATION_NOT_WRITABLE, keeping completed items",
  { skip: process.getuid?.() === 0 },
  async () => {
    const b = await fixture();
    await writeFile(b + "/source/a", "first");
    await mkdir(b + "/source/folder");
    await writeFile(b + "/source/folder/nested", "second");
    await mkdir(b + "/target/folder");
    await chmod(b + "/target/folder", 0o555);
    const items = [],
      logs = [];
    try {
      await assert.rejects(
        files.copySelection(
          config,
          {
            sources: [local(b + "/source/a"), local(b + "/source/folder")],
            destination: local(b + "/target"),
          },
          {
            onItemResult: (i) => (items[i.index] = i),
            onLog: (l) => logs.push(l),
          },
        ),
        (e) =>
          e.code === "DESTINATION_NOT_WRITABLE" &&
          e.errorPath === b + "/target/folder" &&
          /不可写/.test(e.message),
      );
      assert.equal(items[0].status, "completed");
      assert.equal(items[1].status, "failed");
      assert.equal(items[1].errorCode, "DESTINATION_NOT_WRITABLE");
      assert.ok(logs.some((l) => l.startsWith("原始错误：")));
      // Whole destination unwritable: same clear code for a single file.
      await chmod(b + "/target", 0o555);
      await writeFile(b + "/source/b", "third");
      await assert.rejects(
        files.copySelection(config, {
          sources: [local(b + "/source/b")],
          destination: local(b + "/target"),
        }),
        (e) =>
          e.code === "DESTINATION_NOT_WRITABLE" &&
          e.errorPath === b + "/target",
      );
    } finally {
      await chmod(b + "/target", 0o755);
      await chmod(b + "/target/folder", 0o755);
    }
    assert.equal(await readFile(b + "/target/a", "utf8"), "first");
    await assert.rejects(stat(b + "/target/b"));
  },
);
test("no-space diagnosis keeps a margin for the APFS reserve that statfs still counts as free", () => {
  const MiB = 1024 * 1024;
  // A4 s8: a 100 MiB item failed on a 1 GiB APFS volume with 126,578,688 B reported free.
  assert.equal(files.lacksSpace({ free: 126578688, needed: 100 * MiB }), true);
  // Already-present destination bytes are not needed again.
  assert.equal(
    files.lacksSpace({ free: 126578688, needed: 100 * MiB, present: 100 * MiB }),
    false,
  );
  // Plenty of room: a failure is not blamed on space.
  assert.equal(files.lacksSpace({ free: 10 * 1024 * MiB, needed: 100 * MiB }), false);
  assert.equal(
    files.lacksSpace({ free: 100 * MiB + files.NO_SPACE_MARGIN, needed: 100 * MiB }),
    false,
  );
});
