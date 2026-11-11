# 回收与恢复契约 v0（B0 草案）

范围：Dockyard 对本机（macOS）与 Pi（Linux aarch64，`/srv/pi5-data/private`，经 SSH 调用 `tools/worker.py`）的“回收”（可恢复删除）和“恢复”。B1（可恢复删除与恢复入口）和 B2（剪切移动、保留两份/可恢复替换）按本契约实现。任务语义沿用 [任务执行契约](task-execution-contract.md)，上游入口见 [参考](upstream-reference.md)。

证据标记：**[实测]** = 本轮 Mac 生成夹具实测；**[上游]** = 读到的上游源码/规范；**[待核对]** = 未验证，B1 开工时先核对。

## 1. 结论

| 设备 | 采用 | 恢复记录 | 不采用 |
|---|---|---|---|
| Mac | 系统废纸篓，经 `NSFileManager trashItemAtURL:resultingItemURL:error:` 取得实际落点；Dockyard 在应用状态目录保存回收条目 | Dockyard 条目（原路径、落点、身份） | Dockyard 自建 `.dockyard-trash`；回收失败时任何删除 |
| Pi | 在 worker.py 中用 Python 标准库直接实现 freedesktop Trash 1.0 的“回收”（info 先写、同文件系统 rename） | 设备端 `.trashinfo` 为准，Mac 侧保存索引 | `rm`；跨文件系统复制再删除；依赖 `gio`/`trash-cli` 的返回值 |

共同原则：回收和恢复都只做**同一文件系统内的原子 rename**；恢复使用已有的不替换 rename（macOS `renamex_np(RENAME_EXCL)`、Linux `renameat2(RENAME_NOREPLACE)`，见 `src/file-operations.js` renameScript）；任何失败只报告失败，不降级为永久删除，不改为跨卷复制。

## 2. Mac：系统废纸篓

### 2.1 Electron shell.trashItem 是否够用

- **[上游]** Electron v45.2.2 `shell/common/platform_util_mac.mm`：`PlatformTrashItem` 调用 `MoveItemToTrashWithError(full_path, false, error)`，内部 `[[NSFileManager defaultManager] trashItemAtURL:url resultingItemURL:nil error:&err]`。`delete_on_fail=false`，即**失败时不会回退为 removeItemAtURL**——满足“不降级永久删除”；但 `resultingItemURL:nil` 丢弃了落点。
- **[实测]** `shell.trashItem()` 的 Promise resolve 值为 `undefined`，不给最终路径；无冲突时落点为 `~/.Trash/<原名>`，文件 mtime 保留（预设 2020-01-02 的 mtime 恢复后一致），目录可整体回收。三次调用分别约 32 ms（首次）、0.6 ms、0.5 ms（APFS 同卷）。
- **[实测]** 同名第二个文件回收后**不在** `~/.Trash/<原名>`，也不是 `名 2.txt`、`名 copy.txt`、`名 HH.MM.SS.txt` 等常见形式；由于本进程 `readdir(~/.Trash)` 返回 EPERM（TCC 保护，`stat` 已知路径与 rename 移出可用），无法确认冲突命名规则。
- 结论：只用 `shell.trashItem` 时，Dockyard **无法可靠找回**冲突改名后的条目，也无法靠列目录找回（TCC）。它可以作为“系统已回收，但 Dockyard 无恢复入口”的退路，但不能满足 B1“退出重开→从 Dockyard 恢复”。

### 2.2 采用方案：取得 resultingItemURL 的本机回收适配器

- 调用同一个系统 API，但传入 `resultingItemURL` 取得落点。实现形式由 B1-local 首步选择并实测，候选：
  1. 随应用打包签名的小型 Swift 命令行助手（放 `tools/`，`npm run package` 已解包 tools 并签名）；
  2. 与现有 renameScript 一致的 `python3` + ctypes 调用 Objective-C runtime（无需构建，但需验证 objc_msgSend 调用与错误处理）。
  两者都可在 `npm run serve`/测试（纯 Node，无 Electron）下运行，这也是不直接依赖 `shell.trashItem`（仅 Electron 主进程可用）的原因之一。渲染进程隔离不变：只由 server 端（主进程）调用，UI 经现有 `/api/*` 发起。
- 适配器契约：输入绝对路径；输出 `{trashPath}` 或结构化错误 `{code}`；**不得**在任何错误分支调用删除。若 B1 实测两种形式都不可行，退路为 `shell.trashItem` + “预期落点”核对（见 2.4 的 located-unknown），并在 UI 明确“只能在 Finder 中放回”，须主代理确认后才能采用。

### 2.3 Mac 回收条目（Dockyard 状态目录）

存于 Dockyard 状态目录（`userData/state`，测试为 `DOCKYARD_DATA`）的 `trash-entries.json`，用 `src/store.js` writeJSON（临时文件、fsync、rename、目录 fsync）。每条：

| 字段 | 内容 |
|---|---|
| `entryId` | UUID；与 `taskId`、`index` 对应 |
| `device` | `local` |
| `originalPath` / `originalName` | 回收前的规范化绝对路径与名称（lstat 解析后，不跟随符号链接） |
| `kind` | `file` / `directory`（符号链接与特殊文件暂不支持，与 copy 校验一致） |
| `identity` | 回收前 lstat：`dev`、`ino`、`size`、`mtimeMs`；目录另记直接子项数（可选） |
| `volume` | 卷挂载点与卷 UUID（`diskutil info` 或 statfs；B1 定） |
| `trashPath` | resultingItemURL 的路径；未取得时为 null |
| `deletedAt` | ISO 时间 |
| `state` | `trashing` → `trashed` → `restored`；异常为 `not-trashed` / `located-unknown` / `missing` |

rename 保持 inode，故恢复前以 `dev+ino+kind`（文件再加 size、mtime）核对 `trashPath` 处仍是同一对象 **[上游：POSIX rename 语义；本轮未单独记录 ino]**。

### 2.4 操作顺序与重启对账

回收（每项）：

1. lstat 原路径，冻结 `identity`；写条目 `state=trashing`（持久化失败则不回收）。
2. 调用适配器。
3. 成功：写 `trashPath`、`state=trashed`。失败：原路径仍为同一对象 → `not-trashed` 并报告错误。

重启或写入失败后对 `trashing` 条目对账：原路径仍是同一 `ino` → `not-trashed`；原路径不存在且 `~/.Trash/<originalName>`（或卷废纸篓同名）`ino` 相同 → 补写 `trashPath`；否则 `located-unknown`：“已不在原位置，可能在系统废纸篓，请用 Finder 放回”。不得把 `trashing` 当作成功或失败。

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
- `gio trash`、`trash-put` 能回收，但不把最终名称作为结构化结果返回，且 Pi 上是否安装未知；`trash-cli` 需 pip/apt，运行时不安装依赖。故在 worker.py 用标准库实现规范的回收与恢复部分。写出标准 trashinfo 的好处是：桌面文件管理器、`gio trash --list`、`trash-list` 也能看到这些条目（互操作 **[待核对]**）。
- 不实现：清空、按时间清理、`directorysizes` 缓存维护（可读不写）。

### 3.2 回收目录选择

对每个源：`st_dev(源的父目录)` 与候选回收目录所在设备比较。

1. 与 `$HOME` 同设备 → home trash。
2. 否则求挂载点 topdir（逐级向上直到 `st_dev` 变化）→ 合格的 `$topdir/.Trash/$uid`，否则 `$topdir/.Trash-$uid`（不存在则以 0700 创建）。
3. 无法创建/不可写/与源不同设备 → 本项失败 `trash-unavailable`，提示具体目录；**不复制、不删除**。
4. 源本身是挂载点（`st_dev(源) ≠ st_dev(父目录)`）→ 本项失败 `unsupported-mountpoint`；不回收整个卷。

### 3.3 回收一项（顺序与原子性）

1. lstat 源，拒绝符号链接/特殊文件；记录 `dev, ino, size, mtime`。
2. 选名：`<原名>`，冲突时 `<原名>.2`、`.3`…（只需在该 trash 内唯一）；以 `O_CREAT|O_EXCL` 写 `info/<名>.trashinfo`，fsync 文件与 info 目录。ENOSPC/EACCES → 失败，源未动。
3. 用 `renameat2(RENAME_NOREPLACE)` 把源移到 `files/<名>`（同设备，原子；不用会静默替换的 `os.rename`）。`files/<名>` 已存在（外部写入）或 EXDEV → 本项失败。
4. rename 失败 → 删除第 2 步自己刚创建的 trashinfo（仅元数据），报告失败。
5. 成功 → 在任务状态文件写该项结果 `{trashDir, name, originalPath, identity, deletedAt}`。

崩溃窗口：第 2–3 步之间崩溃 → 有 trashinfo、`files/` 无对应项、源仍在。对账时识别为 `not-trashed`，清除该孤立 trashinfo（只针对状态文件记录的本任务名称）。第 3–5 步之间 → 源不在、`files/<名>` 在，按状态文件中预留的名称补记为 `trashed`。

### 3.4 记录位置

- 设备端 trashinfo 是事实来源；worker 在 `dockyard-runtime/jobs/<executionId>.status.json` 的 `itemResults` 保存每项的 `trashDir`、`name`、`identity`（与现有 copy 作业同一目录与保存方式；当前 `save()` 无 fsync，B1-remote 应补 fsync）。
- Mac 侧保存索引条目（字段同 2.3，`device=remote`，附任务冻结的 `connection`）。Mac 状态丢失时，可用 worker 新增的只读 `trash-list`（读取相关 trash 目录的 trashinfo）重建，不影响恢复能力。

### 3.5 Pi 实机核对清单（只读，Pi 可达后执行）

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

**2026-11-12 实机只读核对结果**：uid 1001，`HOME=/home/piadmin` 位于 SD 卡根分区（`/dev/mmcblk0p2`，dev 45826）；`/srv/pi5-data` 为独立 ext4 挂载（`/dev/sda1`，rw,noatime，dev 2049），topdir 属主 root、0755，**piadmin 不可写**；`.Trash`、`.Trash-1001`、home trash 均不存在；gio、trash-put/list/restore 均未安装；Python 3.11.2，glibc 2.36，`renameat2` 符号可用；可用 1.7T。因此 home trash 与数据盘不同设备，不能用于数据盘；数据盘回收需要第 7 节问题 2 的决定（管理员一次性创建 `/srv/pi5-data/.Trash-1001`，或改用非规范但同盘的 `/srv/pi5-data/private/.Trash-1001`，后者桌面工具不可见）。

需要确认：`/srv/pi5-data` 是否独立挂载（决定用 home trash 还是 topdir trash）；topdir 对 `piadmin` 是否可写（不可写则须一次性管理员创建 `.Trash-$uid`，属于用户决定）；文件系统是否支持 `renameat2(RENAME_NOREPLACE)`（ext4/btrfs/xfs 支持；exFAT/NTFS-3G/网络文件系统可能不支持 → 恢复无法安全进行，应报不支持）。

## 4. 恢复契约（两端相同）

输入：条目（Mac `entryId` 或 Pi `trashDir+name`）与目标目录（默认原父目录）、目标名（默认原名）。每项依次检查：

| 情况 | 结果 |
|---|---|
| 回收位置不存在（已清空/外部放回） | `missing`；Mac 若原路径 ino 相同记 `restored`（外部恢复） |
| 回收位置对象与记录身份不符（dev/ino/kind；文件 size/mtime） | `identity-mismatch`，不动 |
| Pi trashinfo 的 Path 与索引不一致或缺失 | 以 trashinfo 为准展示，需用户确认目标；缺失 trashinfo 时不自动恢复 |
| 目标父目录不存在 | `parent-missing`；不自动创建祖先目录；用户可另选同卷目录 |
| 目标与回收位置不在同一文件系统 | `cross-filesystem`，不复制 |
| 目标名已被占用（含后来写入的新文件） | 不覆盖；默认 `target-exists` 失败；用户可指定新名称再次提交（仍用不替换 rename） |
| 成功 | 不替换 rename 到目标；Pi 再删除对应 trashinfo；Mac 条目 `restored` |

- 不替换 rename 由内核保证，消除“检查后再 rename”的竞态；与 `renameItem` 共用实现。
- Pi 顺序：先 rename 文件，再删 trashinfo。中间崩溃 → trashinfo 残留而 `files/` 无项、目标 ino 符合 → 对账补删 trashinfo 并记 `restored`。
- 自动“保留两份”命名（如 `名 (恢复).ext`）属于 B2 冲突命名的一部分，B1 不默认启用（见第 7 节）。
- 恢复后核对：目标 lstat 的 dev/ino/size/mtime 与记录一致（rename 不改内容，不做全量哈希；验收用例另做逐字节比较）。

## 5. 任务模型

- 新任务 kind：`recycle`（回收）与 `recycle-restore`（从回收恢复）。**不要复用 `restore`**（已表示 restic 恢复，且契约禁止其 retry）。
- 每个任务只针对一个设备的选择（1–1000 项，与 selected-copy 一致），`itemResults` 每项 `{index, source, status, trashPath|trashDir+name, error?, errorCode?}`，status 为 not-started/running/completed/failed，completed 只在 rename 成功且记录持久化后写入。
- `executionOwner`：Mac 为 `local`；Pi 为 `remote`，复用 worker 的 launch/status/cancel 与 executionId（spec 增加 `kind`），使 SSH 结果不确定时进入 `awaiting-reconciliation` 并通过 status 对账，绝不重新 launch 同一 executionId 来“试一下”。
- 幂等：沿用 requestId；同一 executionId 已 completed 的 worker 直接返回原状态（现有行为）。新 attempt 重检每项：源已不在且本任务的回收条目存在 → 视为已完成，不重复回收；恢复项目标已是记录的 ino → 已完成。
- 停止：每项 rename 原子，停止在项与项之间生效；已回收项保持回收（可恢复）并在 itemResults 中可见，不自动回滚。远端停止以 worker 确认为准。
- 自动重试：`recycle`/`recycle-restore` 不自动重试（权限、冲突、不可用均非瞬时）；人工继续按上面的幂等重检执行。
- 部分完成：任务 failed，但已完成项为 completed，UI 显示“N 项已回收，M 项未处理”，并为已回收项提供恢复入口。

## 6. 非目标与需用户授权

- 不做：清空系统废纸篓/Pi trash、按期自动清理、永久删除、删除备份版本、在回收失败时提供“直接删除”。这些都需要用户另行明确授权并单独立项。
- 回收不释放空间（rename 留在同卷）。UI 在回收结果中说明；B1 可显示文件大小，目录大小可为“未计算”。磁盘将满时：rename 不需要额外数据空间；Pi 的 trashinfo 写入失败会在 rename 之前失败，原件不动。
- 不承诺：硬件损坏、其他软件同时改写或清空回收站、iCloud 同步语义、Finder 与 Dockyard 并发操作同一条目时的界面即时一致。

## 7. 待用户决定的产品问题

1. 恢复目标被占用时，B1 是只“失败 + 用户输入新名称”，还是同时提供自动“保留两份”命名？（建议 B1 先前者，B2 统一冲突命名后再加。）
2. Pi 上 `/srv/pi5-data` 已确认为独立挂载且 topdir 对 `piadmin` 不可写（2026-11-12）。选项：(a) 一次性以管理员身份创建 `/srv/pi5-data/.Trash-1001`（0700，属主 piadmin，符合规范）；(b) 在 piadmin 可写的 `/srv/pi5-data/private/.Trash-1001` 放回收区（同盘、无需 sudo，但不是规范位置，其他工具看不到）；(c) 数据盘回收报不可用。
3. Mac 适配器若只能用 `shell.trashItem`（无落点），是否接受“冲突改名项仅能在 Finder 放回”的降级入口？（建议不接受，作为 B1-local 阻塞。）

## 8. B1 拆分

### B1-local（Mac）

- 可写：新增 `src/recycle-local.js`（适配器+条目存储+对账），`tools/` 下的回收助手（若选 Swift，含打包签名接入），`tests/recycle-local.test.js`。`src/server.js`、`ui/app.js`、`src/tasks.js` 的接入由主代理或指定单一写入者完成。
- 首步：实测 resultingItemURL 获取（两种候选之一），记录冲突落点名称；外置卷能测则测，否则标未覆盖。
- 验收（仅生成夹具，位于标识清楚的隔离目录；从废纸篓移回的夹具须放回隔离目录）：
  1. 生成文件与目录（含预设 mtime）→ 回收 → 退出并重开（新进程读取条目）→ 恢复 → 逐字节哈希与 mtime 一致。
  2. 两个同名文件先后回收 → 两个条目落点不同 → 分别恢复到各自原位，内容对应正确。
  3. 恢复目标被占用 → `target-exists`，占用文件与回收项都不变；用新名称恢复成功。
  4. 回收不可用（模拟：适配器返回错误/不可写父目录）→ 原件不动，无删除调用。
  5. 条目落点被外部移走 → `missing`，无副作用；`trashing` 中途崩溃（注入）→ 对账结果符合 2.4。
- 不验收：清空系统废纸篓、iCloud、网络卷。

### B1-remote（Pi）

- 可写：`tools/worker.py`（新增 trash/untrash/trash-list 与 kind 分派）、新增 `src/recycle-remote.js`、`tests/recycle-remote.test.js`。`src/remote.js` 的调用扩展需与主代理确认接口。
- 首步：执行 3.5 核对清单并记录结果，再定回收目录策略。
- 验收：先在本机 Linux 隔离环境（或 Mac 上以临时目录模拟 home/topdir、Linux 专有调用由 Pi 实测）跑 worker 单元级场景，再在 Pi 的专属测试目录（`/srv/pi5-data/private` 下明确命名的子目录）实测：
  1. 文件与目录回收 → 断开 SSH/重启客户端 → 恢复 → 哈希与 mtime 一致；trashinfo 格式可被 `gio trash --list` 或 `trash-list` 识别（若已安装）。
  2. 同名重复回收 → 不同名称，各自 trashinfo 正确。
  3. 恢复目标被占用、父目录缺失 → 失败且不覆盖。
  4. trash 目录不可写/不同设备（隔离环境注入）→ 原件不动，trashinfo 不残留。
  5. 2–3 步和恢复两步之间注入中断 → 对账结果符合 3.3/第 4 节。
  6. SSH 在执行中断开 → `awaiting-reconciliation` → status 确认后不重复执行。
