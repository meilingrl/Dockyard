# 回收与恢复契约 v1（B0）

范围：Dockyard 对本机（macOS）与 Pi（Linux aarch64，数据盘 `/srv/pi5-data`，经 SSH 调用 `tools/worker.py`）的“回收”（可恢复删除）、“恢复”，以及移动（B2）对回收的使用。B1-local、B2a（Mac→Pi 移动）、B1-remote、B2b（其他方向移动）按本契约实现。任务语义沿用 [任务执行契约](task-execution-contract.md)，上游入口见 [参考](upstream-reference.md)。

v1 修订（2026-11-22）：按与用户对齐的 [后续方向需求](requirements/next-direction.md) 决定 B-1–B-13 修订 v0 草案（2026-11-10）。来自需求文档的决定以“B-n (2026-11-22)”标注。v0 第 7 节的三个问题与后来提出的两个命名问题均已决定，没有未决问题阻塞 B1-local 或 B2a（见第 7 节）。

证据标记：**[实测]** = 本轮 Mac 生成夹具实测；**[上游]** = 读到的上游源码/规范；**[待核对]** = 未验证，相应任务开工时先核对。

## 1. 结论

| 设备 | 采用 | 恢复记录 | 不采用 |
|---|---|---|---|
| Mac | 系统废纸篓，经本机助手调用 `NSFileManager trashItemAtURL:resultingItemURL:error:` 取得实际落点；Dockyard 在应用状态目录保存回收条目；每个回收项都能在 Dockyard 内恢复（B-3 (2026-11-22)） | Dockyard 条目（原路径、落点、身份） | Dockyard 自建 `.dockyard-trash`；`shell.trashItem` + “在 Finder 中放回”的降级入口（B-3 (2026-11-22)）；回收失败时任何删除 |
| Pi | worker.py 用 Python 标准库直接实现 freedesktop Trash 1.0 的回收与恢复（info 先写、同文件系统 rename）；数据盘回收区为 `/srv/pi5-data/.Trash-1001`（B-4 (2026-11-22)） | 设备端 `.trashinfo` 为准，Mac 侧保存索引 | `rm`；跨文件系统复制再删除；依赖 `gio`/`trash-cli` 的返回值；非规范位置 `/srv/pi5-data/private/.Trash-1001` |

共同原则（v0 起不变）：

- 回收和恢复都只做**同一文件系统内的原子 rename**；恢复使用已有的不替换 rename（macOS `renamex_np(RENAME_EXCL)`、Linux `renameat2(RENAME_NOREPLACE)`，见 `src/file-operations.js` renameScript）。
- 任何失败只报告失败，不降级为永久删除，不改为跨卷复制。

v1 新增（B-2、B-6、B-7、B-8、B-12、B-13 (2026-11-22)）：

- 同名冲突一律**自动保留两份**，不弹出询问；适用于移动目标和回收恢复；任务结果逐项列出“原名 → 最终名”。命名为 Finder 样式 `name 2.ext`、`name 3.ext`…；文件夹整体改名为 `Photos 2`，从不合并进已有文件夹（见 4.1）。
- 暂不提供“替换”（即使旧文件可恢复）与“跳过”。内容相同时沿用现有复制行为：复用并核验，不改名。
- Dockyard 不永久删除、不清空 Mac 废纸篓或 Pi 回收区；用户在 Finder 中清空废纸篓来释放空间。

## 2. Mac：系统废纸篓

### 2.1 Electron shell.trashItem 不能满足要求

- **[上游]** Electron v45.2.2 `shell/common/platform_util_mac.mm`：`PlatformTrashItem` 调用 `MoveItemToTrashWithError(full_path, false, error)`，内部 `[[NSFileManager defaultManager] trashItemAtURL:url resultingItemURL:nil error:&err]`。`delete_on_fail=false`，即**失败时不会回退为 removeItemAtURL**——满足“不降级永久删除”；但 `resultingItemURL:nil` 丢弃了落点。
- **[实测]** `shell.trashItem()` 的 Promise resolve 值为 `undefined`，不给最终路径；无冲突时落点为 `~/.Trash/<原名>`，文件 mtime 保留（预设 2020-01-02 的 mtime 恢复后一致），目录可整体回收。三次调用分别约 32 ms（首次）、0.6 ms、0.5 ms（APFS 同卷）。
- **[实测]** 同名第二个文件回收后**不在** `~/.Trash/<原名>`，也不是 `名 2.txt`、`名 copy.txt`、`名 HH.MM.SS.txt` 等常见形式；由于本进程 `readdir(~/.Trash)` 返回 EPERM（TCC 保护，`stat` 已知路径与 rename 移出可用），无法确认冲突命名规则。
- 结论：只用 `shell.trashItem` 时，Dockyard **无法可靠找回**冲突改名后的条目。B-3 (2026-11-22) 要求每个回收项都能在 Dockyard 内恢复，且不接受“部分项目只能在 Finder 中放回”，因此 `shell.trashItem` **不作为退路**，B1-local 不调用它。

### 2.2 采用方案：返回落点的本机回收助手（B1-local 硬性前提）

- 调用同一个系统 API，但传入 `resultingItemURL` 取得落点。实现形式由 B1-local 首步实测选择：
  1. 随应用打包签名的小型 Swift 命令行助手（放 `tools/`，`npm run package` 已解包 tools 并签名）；
  2. 与现有 renameScript 一致的 `python3` + ctypes 调用 Objective-C runtime（无需构建，但需验证 objc_msgSend 调用与错误处理）。
  两者都可在 `npm run serve`/测试（纯 Node，无 Electron）下运行。渲染进程隔离不变：只由 server 端（主进程）调用，UI 经现有 `/api/*` 发起。
- **两种助手都不可行时，B1-local 阻塞**，主代理带实测结果回到用户；不改用 `shell.trashItem`，不自建回收区（B-3 (2026-11-22)）。
- 助手契约：输入绝对路径与该项的回执文件路径；成功时**先由助手自己**把 `{trashPath}` 写入回执文件（临时文件 + fsync + rename），再输出 `{trashPath}`；失败输出结构化错误 `{code}`。**不得**在任何错误分支调用删除。回执由助手落盘，Dockyard 主进程在调用期间崩溃也不丢落点（见 2.4）。

### 2.3 Mac 回收条目（Dockyard 状态目录）

存于 Dockyard 状态目录（`userData/state`，测试为 `DOCKYARD_DATA`）的 `trash-entries.json`，用 `src/store.js` writeJSON（临时文件、fsync、rename、目录 fsync）。每条：

| 字段 | 内容 |
|---|---|
| `entryId` | UUID；与 `taskId`、`index` 对应 |
| `device` | `local` |
| `originalPath` / `originalName` | 回收前的规范化绝对路径与名称（lstat 解析后，不跟随符号链接） |
| `kind` | `file` / `directory`（符号链接与特殊文件暂不支持，与 copy 校验一致） |
| `identity` | 回收前 lstat：`dev`、`ino`、`size`、`mtimeMs`；目录另记直接子项数（可选） |
| `size` | 文件字节数；目录为回收前统计的总字节数，未计算时为 null（供第 6 节用量显示） |
| `volume` | 卷挂载点与卷 UUID（`diskutil info` 或 statfs；B1 定） |
| `trashPath` | resultingItemURL 的路径；未取得时为 null |
| `deletedAt` | ISO 时间 |
| `state` | `trashing` → `trashed` → `restored`；异常为 `not-trashed` / `located-unknown` / `missing` |
| `restoredAs` | 恢复后的实际路径（自动保留两份时与原路径不同） |

rename 保持 inode，故恢复前以 `dev+ino+kind`（文件再加 size、mtime）核对 `trashPath` 处仍是同一对象 **[上游：POSIX rename 语义；本轮未单独记录 ino]**。

### 2.4 操作顺序与重启对账

回收（每项）：

1. lstat 原路径，冻结 `identity`；写条目 `state=trashing`（持久化失败则不回收）。
2. 调用助手（附该条目的回执文件路径）。
3. 成功：写 `trashPath`、`state=trashed`。失败：原路径仍为同一对象 → `not-trashed` 并报告错误。

重启或写入失败后对 `trashing` 条目对账，依次：

1. 回执文件存在且其 `trashPath` 处 `ino` 相同 → 补写 `trashPath`、`trashed`。
2. 原路径仍是同一 `ino` → `not-trashed`。
3. 原路径不存在且 `~/.Trash/<originalName>`（或卷废纸篓同名）`ino` 相同 → 补写 `trashPath`。
4. 否则 `located-unknown`。

`located-unknown` 只可能出现在助手进程本身在系统调用返回后、回执落盘前被杀或断电的窗口内；正常失败和 Dockyard 主进程崩溃都不会进入该状态。它是已知的未覆盖边界：对象仍在系统废纸篓中、未被删除，但 Dockyard 无法定位，UI 如实说明“已不在原位置，应在系统废纸篓中，Dockyard 找不到它的位置”。不得把 `trashing` 当作成功或失败。B1-local 验收须用注入中断覆盖第 1–3 条路径。

### 2.5 卷与环境

| 场景 | 处理 |
|---|---|
| 启动卷 `~/.Trash` | 支持；本轮实测范围 |
| 外置 APFS/HFS+ 卷 | 系统放入 `<卷>/.Trashes/<uid>/`；落点由 resultingItemURL 给出 **[待核对：外置卷实测]** |
| exFAT/FAT、网络卷（SMB/NFS）、只读卷 | 系统可能报 NSFeatureUnsupported 或权限错误 → 本项失败，原件不动；不提供“立即删除”替代 **[待核对]** |
| 用户在 Finder 清空废纸篓 | 恢复前核对 `trashPath` 不存在 → `missing`，“已不在废纸篓，无法恢复”；不搜索替代品 |
| 用户在 Finder“放回原处” | `trashPath` 不存在且原路径 ino 相同 → 标记 `restored`（外部恢复）；否则 `missing` **[待核对：NSFileManager 回收的条目是否支持 Put Back]** |
| 应用重启 | 条目持久化；恢复入口从 `trash-entries.json` 构建，不依赖列出废纸篓 |
| iCloud Drive“桌面与文稿” | 回收会同步为云端删除；恢复后重新上传。B1 不验收，UI 不特殊承诺 |
| 废纸篓不可写/权限不足 | 失败，原件不动 |
| Dockyard 自建 `.dockyard-trash` | 不采用：用户在 Finder 看不到、清空废纸篓不释放、清理变成 Dockyard 的永久删除责任，外置卷根常不可写 |

## 3. Pi：freedesktop Trash 1.0（worker.py 直接实现）

### 3.1 选型

- **[上游]** [Trash 1.0](https://specifications.freedesktop.org/trash/1.0/)：home trash `$XDG_DATA_HOME/Trash`（默认 `~/.local/share/Trash`）；其他挂载点的 topdir 先查 `$topdir/.Trash`（须为目录、非符号链接、设置 sticky 位）下的 `$uid`，否则 `$topdir/.Trash-$uid`；`files/` 与 `info/<名>.trashinfo` 同名；trashinfo 为 `[Trash Info]`、`Path=`（URL 转义；topdir 内可为相对路径）、`DeletionDate=YYYY-MM-DDThh:mm:ss`（本地时间）；以独占创建 trashinfo 保留名称再移动文件；不能在同一挂载点回收时不得未经确认直接删除。
- `gio trash`、`trash-put` 能回收，但不把最终名称作为结构化结果返回，且 Pi 上未安装（2026-11-12 核对）；运行时不安装依赖。故在 worker.py 用标准库实现规范的回收与恢复部分。写出标准 trashinfo 的好处是：桌面文件管理器、`gio trash --list`、`trash-list` 也能看到这些条目（互操作 **[待核对]**）。
- 不实现：清空、按时间清理、`directorysizes` 缓存维护（可读不写）。

### 3.2 回收目录选择

对每个源：`st_dev(源的父目录)` 与候选回收目录所在设备比较。

1. 与 `$HOME` 同设备 → home trash。
2. 否则求挂载点 topdir（逐级向上直到 `st_dev` 变化）→ 合格的 `$topdir/.Trash/$uid`，否则 `$topdir/.Trash-$uid`。数据盘上即 `/srv/pi5-data/.Trash-1001`（B-4 (2026-11-22)）。
3. `$topdir/.Trash-$uid` 须为目录、非符号链接、属主为当前 uid、不可被组/其他用户写入；`files/`、`info/` 子目录不存在时由 worker 以 0700 创建（属主已是 piadmin，无需 sudo）。
4. `.Trash-$uid` 不存在且 topdir 不可写（数据盘现状）→ 本项失败 `trash-unavailable`，提示需先执行 3.6 的一次性命令；worker **不提权、不自行改用其他位置**。无法创建/不可写/与源不同设备 → 同样 `trash-unavailable`；**不复制、不删除**。
5. 源本身是挂载点（`st_dev(源) ≠ st_dev(父目录)`）→ 本项失败 `unsupported-mountpoint`；不回收整个卷。

### 3.3 回收一项（顺序与原子性）

1. lstat 源，拒绝符号链接/特殊文件；记录 `dev, ino, size, mtime`。
2. 选名：`<原名>`，冲突时 `<原名>.2`、`.3`…（只是回收区内部名称，只需在该 trash 内唯一，用户不可见；恢复时以 trashinfo 的 Path 为原名）；以 `O_CREAT|O_EXCL` 写 `info/<名>.trashinfo`，fsync 文件与 info 目录。ENOSPC/EACCES → 失败，源未动。
3. 用 `renameat2(RENAME_NOREPLACE)` 把源移到 `files/<名>`（同设备，原子；不用会静默替换的 `os.rename`）。`files/<名>` 已存在（外部写入）或 EXDEV → 本项失败。
4. rename 失败 → 删除第 2 步自己刚创建的 trashinfo（仅元数据），报告失败。
5. 成功 → 在任务状态文件写该项结果 `{trashDir, name, originalPath, identity, deletedAt}`。

崩溃窗口：第 2–3 步之间崩溃 → 有 trashinfo、`files/` 无对应项、源仍在。对账时识别为 `not-trashed`，清除该孤立 trashinfo（只针对状态文件记录的本任务名称）。第 3–5 步之间 → 源不在、`files/<名>` 在，按状态文件中预留的名称补记为 `trashed`。

### 3.4 记录位置

- 设备端 trashinfo 是事实来源；worker 在 `dockyard-runtime/jobs/<executionId>.status.json` 的 `itemResults` 保存每项的 `trashDir`、`name`、`identity`（与现有 copy 作业同一目录与保存方式；当前 `save()` 无 fsync，B1-remote 应补 fsync）。
- Mac 侧保存索引条目（字段同 2.3，`device=remote`，附任务冻结的 `connection`）。Mac 状态丢失时，可用 worker 新增的只读 `trash-list`（读取相关 trash 目录的 trashinfo）重建，不影响恢复能力。

### 3.5 Pi 实机核对（只读）

```sh
id -u; echo "HOME=$HOME XDG_DATA_HOME=${XDG_DATA_HOME:-unset}"
findmnt -T /srv/pi5-data/private -o TARGET,SOURCE,FSTYPE,OPTIONS
findmnt -T "$HOME" -o TARGET,SOURCE,FSTYPE
stat -c '%n dev=%d mount=%m owner=%U mode=%a' /srv/pi5-data /srv/pi5-data/private "$HOME"
T=$(findmnt -n -o TARGET -T /srv/pi5-data/private); ls -ld "$T" "$T/.Trash" "$T/.Trash-$(id -u)" 2>&1
ls -ld "$HOME/.local/share/Trash" 2>&1
command -v gio trash-put trash-list trash-restore; gio --version 2>&1 | head -1
python3 --version; ldd --version | head -1      # renameat2 需要 glibc ≥ 2.28
df -h /srv/pi5-data/private
```

**2026-11-12 实机只读核对结果**：uid 1001，`HOME=/home/piadmin` 位于 SD 卡根分区（`/dev/mmcblk0p2`，dev 45826）；`/srv/pi5-data` 为独立 ext4 挂载（`/dev/sda1`，rw,noatime，dev 2049），topdir 属主 root、0755，**piadmin 不可写**；`.Trash`、`.Trash-1001`、home trash 均不存在；gio、trash-put/list/restore 均未安装；Python 3.11.2，glibc 2.36，`renameat2` 符号可用；可用 1.7T。因此 home trash 与数据盘不同设备，不能用于数据盘；数据盘回收区按 B-4 (2026-11-22) 采用 `/srv/pi5-data/.Trash-1001`，以 3.6 的一次性命令创建。

### 3.6 一次性创建数据盘回收区（待用户在聊天中批准，尚未执行）

按 B-5 (2026-11-22)：该目录需要一次 sudo。B1-remote 开工、Pi 可达时，代理先展示下面的命令及其改动，用户在聊天中批准**这一条命令**后才可执行；批准不覆盖其他命令，也不覆盖以后重新执行。

执行前只读核对（不需 sudo）：

```sh
id piadmin
ls -ld /srv/pi5-data /srv/pi5-data/.Trash /srv/pi5-data/.Trash-1001 2>&1
findmnt -n -o TARGET,SOURCE,FSTYPE -T /srv/pi5-data
```

预期：uid 1001、主组 `piadmin`；`.Trash` 与 `.Trash-1001` 均不存在；挂载仍为 `/srv/pi5-data` ← `/dev/sda1` ext4。任一不符（如主组不同、`.Trash-1001` 已存在）就停下，修订命令后重新请用户批准。

**拟请批准的命令**（一行，只此一条）：

```sh
sudo mkdir -m 0700 /srv/pi5-data/.Trash-1001 && sudo chown piadmin:piadmin /srv/pi5-data/.Trash-1001
```

它改变什么：

- 在数据盘根目录新建一个空目录 `/srv/pi5-data/.Trash-1001`，属主 `piadmin:piadmin`，权限 0700（只有 piadmin 可进入）。
- `mkdir` 不带 `-p`：目录已存在时直接失败，`&&` 后的 `chown` 不会执行，因此不会改动任何已有目录的属主或权限。
- 不改 `/srv/pi5-data` 本身（仍为 root、0755），不动其他文件，不装软件，不改服务、挂载、fstab 或 sudoers。
- 之后 `files/`、`info/` 由 worker 以 piadmin 身份创建，不再需要 sudo。
- 回退：目录为空时可用 `sudo rmdir /srv/pi5-data/.Trash-1001` 移除；这同样需要用户另行批准，Dockyard 不会自行执行。

执行后只读核对：`stat -c '%n %U:%G %a dev=%d' /srv/pi5-data/.Trash-1001 /srv/pi5-data`（预期 `piadmin:piadmin 700`，dev 与数据盘相同），结果记入交付记录。

## 4. 恢复契约（两端相同）

输入：条目（Mac `entryId` 或 Pi `trashDir+name`）与目标目录（默认原父目录）、目标名（默认原名）。每项依次检查：

| 情况 | 结果 |
|---|---|
| 回收位置不存在（已清空/外部放回） | `missing`；Mac 若原路径 ino 相同记 `restored`（外部恢复） |
| 回收位置对象与记录身份不符（dev/ino/kind；文件 size/mtime） | `identity-mismatch`，不动 |
| Pi trashinfo 的 Path 与索引不一致或缺失 | 以 trashinfo 为准展示，需用户确认目标；缺失 trashinfo 时不自动恢复 |
| 目标父目录不存在 | `parent-missing`；不自动创建祖先目录；用户可另选同卷目录 |
| 目标与回收位置不在同一文件系统 | `cross-filesystem`，不复制 |
| 目标名已被占用（含后来写入的新文件） | 不覆盖、不询问：按 4.1 自动保留两份，结果记录“原名 → 最终名”（B-6 (2026-11-22)） |
| 成功 | 不替换 rename 到目标；Pi 再删除对应 trashinfo；Mac 条目 `restored` 并写 `restoredAs` |

- 不替换 rename 由内核保证，消除“检查后再 rename”的竞态；与 `renameItem` 共用实现。
- Pi 顺序：先 rename 文件，再删 trashinfo。中间崩溃 → trashinfo 残留而 `files/` 无项、目标 ino 符合 → 对账补删 trashinfo 并记 `restored`。对账时目标可能是自动改名后的名称，故每次尝试 rename 前先把该候选名写入任务状态。
- 恢复后核对：目标 lstat 的 dev/ino/size/mtime 与记录一致（rename 不改内容，不做全量哈希；验收用例另做逐字节比较）。

### 4.1 自动保留两份命名（B-6、B-12、B-13 (2026-11-22)）

- 适用：回收恢复的目标名被占用，以及移动（B2）的目标名被占用且内容不同。内容相同时按现有复制语义复用并核验，不改名（B-7 (2026-11-22)）。
- 样式（B-12 (2026-11-22)）：Finder 样式，原名之后依次尝试 `name 2.ext`、`name 3.ext`…；文件夹为 `Photos 2`、`Photos 3`…。取代 v0 与需求早期稿中的 `name (2).ext` 写法。
- 拆分规则：文件以最后一个 `.` 之后为扩展名（`a.tar.gz` → `a.tar 2.gz`）；以 `.` 开头且无其他 `.` 的名字（`.env` → `.env 2`）与文件夹不拆扩展名，编号接在整名之后。已带编号的名字不解析旧编号（`IMG 2.jpg` 冲突 → `IMG 2 2.jpg`），避免把用户自己的名字误当作 Dockyard 编号。**[待核对：与 Finder 对这两类边界名字的实际命名是否一致；不一致时以本规则为准并在 B1-local 交付中记录差异]**
- 算法：先用不替换 rename/创建尝试原名；EEXIST 时依次尝试第 2、3…个候选名，每次仍由内核不替换语义保证不覆盖；上限 999，用尽报 `name-exhausted`，原对象不动。不预先列目录挑名，避免竞态。
- 文件夹同名（B-13 (2026-11-22)）：移动或恢复的文件夹与目标处已有文件夹同名时，**整体改名**（如 `Photos 2`），从不合并；已有文件夹及其内容不被触碰。移动时先在改名后的目标路径下完成整个文件夹的复制与核验。同一任务中断后重试时复用本任务已记录的目标名（如已建立的 `Photos 2`），不另起新编号。
- 记录：每个改名项在 `itemResults` 写 `renamed: {from, to}`；任务结果页列出全部“原名 → 最终名”。

## 5. 任务模型

- 新任务 kind：`recycle`（回收）与 `recycle-restore`（从回收恢复）。**不要复用 `restore`**（已表示 restic 恢复，且契约禁止其 retry）。移动由 B2 定义独立 kind，回收步骤复用本节语义。
- 每个任务只针对一个设备的选择（1–1000 项，与 selected-copy 一致），`itemResults` 每项 `{index, source, status, trashPath|trashDir+name, renamed?, error?, errorCode?}`，status 为 not-started/running/completed/failed，completed 只在 rename 成功且记录持久化后写入。
- `executionOwner`：Mac 为 `local`；Pi 为 `remote`，复用 worker 的 launch/status/cancel 与 executionId（spec 增加 `kind`），使 SSH 结果不确定时进入 `awaiting-reconciliation` 并通过 status 对账，绝不重新 launch 同一 executionId 来“试一下”。
- 幂等：沿用 requestId；同一 executionId 已 completed 的 worker 直接返回原状态（现有行为）。新 attempt 重检每项：源已不在且本任务的回收条目存在 → 视为已完成，不重复回收；恢复项目标已是记录的 ino（含已记录的改名目标）→ 已完成，不再生成新的保留两份名称。
- 停止：每项 rename 原子，停止在项与项之间生效；已回收项保持回收（可恢复）并在 itemResults 中可见，不自动回滚。远端停止以 worker 确认为准。
- 自动重试：`recycle`/`recycle-restore` 不自动重试（权限、冲突、不可用均非瞬时）；人工继续按上面的幂等重检执行。
- 部分完成：任务 failed，但已完成项为 completed，并为已回收项提供恢复入口。

### 5.1 移动（B2）对本契约的使用

- 顺序（B-2 (2026-11-22)）：空间预检 → 复制 → 逐字节核验 → 确认源未变化 → 源端按本契约回收（Mac 源进系统废纸篓）。任一步失败，源保持原样；不永久删除源。
- 空间预检（B-10 (2026-11-22)）：任何复制或回收之前，目标可用空间 < 待移动总大小 + 64 MiB 时拒绝启动，整个任务不动任何文件。复用 PR #5（D3 修复）在 `src/file-operations.js` 中的 `NO_SPACE_MARGIN` 与 `lacksSpace({free, needed, present})`，不另设余量（已于 2026-11-22 合入 main）。预检通过不保证复制期间空间不被他人占用，复制中的空间不足仍按现有 DESTINATION_NO_SPACE 处理。
- 中断或部分失败的结果（B-11 (2026-11-22)）：结果页列出两组明细，不能只给数量：
  - **已移动**：目标已核验、Mac 源已在废纸篓，每项带恢复入口（及改名项的“原名 → 最终名”）；
  - **未移动**：仍在 Mac 原位置的项目（含已复制但源未回收的项，注明目标副本位置）。
- 目标同名：按 4.1 自动保留两份；重试同一任务时复用本任务已记录的目标名，不再生成新编号。

## 6. 非目标、用量显示与需用户授权

- 不做：清空系统废纸篓/Pi 回收区、按期或按容量自动清理、永久删除、删除备份版本、在回收失败时提供“直接删除”（B-8 (2026-11-22)）。
- 用量显示（B-8 (2026-11-22)）：Dockyard 只显示回收区大小与各项删除日期。Pi 端由 worker 只读统计 `/srv/pi5-data/.Trash-1001`（`files/` 大小、trashinfo 的 DeletionDate；`directorysizes` 可读不写）；Mac 端因 `~/.Trash` 不可列（TCC），只显示 Dockyard 自己回收的条目之和并注明范围。显示位置（文件页、设置或两者）在 B1-remote 界面评审时定。
- 以后的永久清除是独立功能：仅针对用户选中的项目，并二次确认；本契约不实现，届时单独立项并取得用户授权。
- 回收不释放空间（rename 留在同卷）。UI 在回收结果中说明；B1 可显示文件大小，目录大小可为“未计算”。磁盘将满时：rename 不需要额外数据空间；Pi 的 trashinfo 写入失败会在 rename 之前失败，原件不动。
- 不承诺：硬件损坏、其他软件同时改写或清空回收站、iCloud 同步语义、Finder 与 Dockyard 并发操作同一条目时的界面即时一致、2.4 所述助手进程在回执落盘前被杀或断电的窗口。

## 7. 产品决定与未决问题

### 7.1 v0 草案问题的决定

| v0 问题 | 决定 |
|---|---|
| Q1 恢复目标被占用时 B1 只“失败 + 输入新名称”，还是自动保留两份 | 自动保留两份，B1 恢复即启用，不留到 B2；不询问；结果列出原名 → 最终名（B-6 (2026-11-22)） |
| Q2 Pi 数据盘回收区位置 | (a) `/srv/pi5-data/.Trash-1001`（0700，属主 piadmin，规范位置），用户批准的一次性 sudo 创建（B-4、B-5 (2026-11-22)），命令见 3.6 |
| Q3 Mac 只能用 `shell.trashItem` 时是否接受 Finder 放回降级 | 不接受；两种助手都不可行则 B1-local 阻塞，回到用户（B-3 (2026-11-22)） |

另：首个实际迁移为 Mac→Pi 移动（B-1）；暂不提供替换与跳过（B-7）；回收区不自动清理（B-8）；执行顺序 B1-local → B2a（Mac→Pi 移动）→ B1-remote → B2b（B-9）；移动空间预检（B-10）与两组结果明细（B-11）。

### 7.2 后续决定的命名问题

| 问题 | 决定 |
|---|---|
| 保留两份的命名样式 | Finder 样式 `name 2.ext`、`name 3.ext`…，文件夹 `Photos 2`（B-12 (2026-11-22)），规则见 4.1 |
| 整个文件夹在目标处同名：整体改名还是合并 | 整体改名，从不合并，已有文件夹不动（B-13 (2026-11-22)） |

至此**没有未决问题阻塞 B1-local 或 B2a**。仍未决定但不阻塞：回收区用量显示位置（文件页、设置或两者），在 B1-remote 界面评审时定。

## 8. 任务拆分与验收

### 8.1 B1-local（Mac）

- 可写：新增 `src/mac-trash.js`（助手调用+条目存储+对账+保留两份命名）与 `src/mac-recycle.js`（任务与 API 接入；2026-11-22 实现时定名），`tools/` 下的回收助手（若选 Swift，含打包签名接入），`tests/mac-trash.test.js、tests/recycle-api.test.js`。`src/server.js`、`ui/app.js`、`src/tasks.js` 的接入由主代理或指定单一写入者完成。
- 首步（硬性关口）：实测两种助手至少一种能返回 resultingItemURL，包括同名冲突改名后的落点，并能从该落点 rename 回原位；外置卷能测则测，否则标未覆盖。都不可行 → 停止并报告，不进入后续实现。
- 验收（仅生成夹具，位于标识清楚的隔离目录；从废纸篓移回的夹具须放回隔离目录）：
  1. 生成文件与目录（含预设 mtime）→ 回收 → 退出并重开（新进程读取条目）→ 在 Dockyard 内恢复 → 逐字节哈希与 mtime 一致。
  2. 两个同名文件先后回收 → 两个条目落点不同 → 都能在 Dockyard 内恢复，内容对应正确（第二个恢复时原名已占用 → 恢复为 `name 2.ext`，结果列出原名 → 最终名）。同名文件夹恢复 → 整体为 `Photos 2`，已有文件夹内容与 mtime 不变。
  3. 恢复目标被占用 → 自动改名恢复，占用文件内容与 mtime 不变；重复提交同一恢复不产生第三份。
  4. 回收不可用（模拟：助手返回错误/不可写父目录）→ 原件不动，无删除调用，不调用 `shell.trashItem`。
  5. 条目落点被外部移走 → `missing`，无副作用；`trashing` 中途崩溃（注入：主进程在助手返回后、条目写入前退出）→ 按回执补记 `trashed`，对账结果符合 2.4。
- 不验收：清空系统废纸篓、iCloud、网络卷。

### 8.2 B2a（Mac→Pi 移动）与本契约的接口

- 依赖 B1-local 的回收与恢复；文件夹同名按 B-13 整体改名。源端回收即 8.1 的 Mac 回收；Pi 目标同名按 4.1。
- 必须验证：空间预检拒绝时无任何复制或回收（B-10）；复制/核验/源变化检查任一步中断后两组明细准确（B-11），已移动项可从 Dockyard 恢复；复制期间源变化时不回收该源。

### 8.3 B1-remote（Pi）

- 前提：3.6 的命令经用户批准并执行、核对结果记入交付记录；Pi 可达。
- 可写：`tools/worker.py`（新增 trash/untrash/trash-list/trash-usage 与 kind 分派）、新增 `src/recycle-remote.js`、`tests/recycle-remote.test.js`。`src/remote.js` 的调用扩展需与主代理确认接口。
- 验收：先在本机 Linux 隔离环境（或 Mac 上以临时目录模拟 home/topdir、Linux 专有调用由 Pi 实测）跑 worker 单元级场景，再在 Pi 的专属测试目录（`/srv/pi5-data/private` 下明确命名的子目录）实测：
  1. 文件与目录回收到 `/srv/pi5-data/.Trash-1001` → 断开 SSH/重启客户端 → 恢复 → 哈希与 mtime 一致；trashinfo 格式可被 `gio trash --list` 或 `trash-list` 识别（若已安装）。
  2. 同名重复回收 → 回收区内不同名称，各自 trashinfo 正确；先后恢复时第二个自动保留两份。
  3. 恢复目标被占用 → 自动改名且不覆盖；父目录缺失 → `parent-missing`。
  4. trash 目录不存在/不可写/不同设备（隔离环境注入）→ `trash-unavailable`，原件不动，trashinfo 不残留，不提权。
  5. 2–3 步和恢复两步之间注入中断 → 对账结果符合 3.3/第 4 节。
  6. SSH 在执行中断开 → `awaiting-reconciliation` → status 确认后不重复执行。
  7. 用量显示与回收区实际 `files/` 大小、trashinfo 日期一致；无任何自动清理。
