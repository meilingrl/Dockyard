# A4 工作负载与恢复验收报告（草稿）

> 2026-11-13 初稿（基于 `feat/pi-independent-tasks` b2bc304）；2026-11-21 复测（分支 `test/a4-workload`，基线 main `2993055`，含 PR #3 / `9c2e507`）。
> 状态：**本机部分已执行；D2 已修复并复测通过；D1 不可写已修复并复测通过，D1 空间不足仍未生效（见 §7）；Mac↔Pi / Pi→Pi 未完成（Pi 当前不可达，见 §7.3）**。
> 脚本：`tests/a4-workload.mjs`（手动运行，不在 `npm test`）。证据：`work/a4-20261113-114905/`（gitignored）。§1–§6 为 2026-11-13 的原始记录，未改写；更正和后续结果见 §7。

## 1. 范围与缩减

- 路线图要求约 20 GiB 大文件；本次 **缩减为 9.93 GiB**（1×4 GiB、3×1 GiB、30×100 MiB，共 34 个文件，名称含中文、空格、`#`、单引号）。原因：Mac 可用空间约 103–106 GiB，本次运行上限为 work/ 峰值 ≤35 GiB，同时还要放下源、Dockyard 目标、rclone 基线目标和磁盘映像。实测峰值约 21 GiB（源 10.4 GiB + 一份字节复制目标）。
- 小文件：10,000 个，1 KiB–256 KiB 对数均匀分布（共 445 MiB），4 层嵌套，681 个目录，含 11 个空目录（包括嵌套的空目录），名称含中文、`#`、`'`、`"`、空格和非 ASCII 拉丁字母。
- 所有夹具都是用 `crypto.randomFillSync` 生成的真实随机字节，并已 fsync，不用稀疏文件。生成耗时：大文件集 5.3 s，小文件集 0.8 s。
- 本次只执行本机场景（目录间复制）。Pi 当时按要求视为不可达；Mac→Pi、Pi→Mac、Pi→Pi 已写成 `--pi` 模式，待执行（见 §6）。
- 没有修改产品代码。

## 2. 方法

- 通过真实代码路径执行：以子进程启动 `src/server.js`，使用隔离的 `DOCKYARD_DATA`（`state-clone/`、`state-bytes/`），经 HTTP `POST /api/paste` 提交，轮询 `GET /api/tasks`（250 ms），由 TaskManager 持久队列调用 copySelection 和 rclone 1.75.2 的 copy/copyto + check。
- **重要发现：rclone 1.75 本地后端在同一 APFS 卷内默认用 reflink 克隆**（任务进度 `serverSideCopies=34`），几乎不写入实际数据。产品默认行为按此路径测试（“clone 服务”）。为了得到真实写入吞吐量，并让进程中止测试有足够长的窗口，另起一个服务进程，只在测试环境变量中设置 `RCLONE_LOCAL_NO_CLONE=true`（“bytes 服务”），不改代码。
- 每个场景前后都对源、原有目标和输出做清单（path/size/sha256/mtime/ctime/inode/mode），保存在 `manifests/`。
- 复制和核验分开计时：以任务 `progress.phase` 从 copying 切到 verifying 的时刻为界，精度约 ±250 ms；总时长取任务的 startedAt/endedAt。
- 资源采样：每秒对服务进程组（pgid）执行一次 `ps`，用累计 CPU 时间差计算 CPU%，同时记录 RSS；同一时刻测量 `GET /api/tasks` 和 `GET /api/files`（小目录 `src/small/层1 #0`）的延迟。
- 基线：直接调用 `tools/rclone`，参数与 copySelection 完全相同（`--ignore-existing --links --create-empty-src-dirs --transfers 2 --checkers 4 --retries 2`，check 用 `--one-way --download --links --checkers 2`），同一台机器、同一份样本。

## 3. 结果

| # | 场景 | 结果 | 关键证据 |
|---|---|---|---|
| s1 | 本机目录→目录（大/小，clone 与 bytes 两种路径） | 通过 | 34/34、10000/10000 个文件哈希一致；外层名为 `large`、`small`；空目录 11→11；无多余文件；源未变化 |
| s2 | 直接 rclone 基线 | 通过 | 两种路径的大小文件集哈希都一致 |
| s2r | 交替重复（Dockyard ↔ rclone，真实字节复制） | 通过 | 小文件集各 3 次、大文件集各 2 次，每次哈希一致 |
| s3 | 重复复制到同一目标 | 通过 | 10034 个文件 + 685 个目录的 inode/mtime/ctime/sha 全部未变；任务 completed，只做核验 |
| s4 | 同名冲突（目标已有不同内容的 02） | 通过 | itemResults=`completed,failed,not-started,not-started`；原 02 文件的 inode/mtime/ctime/sha 未变；01 哈希正确；03 和目录未写入 |
| s5 | 复制中途 SIGKILL 服务进程组 → 重启 → 重试 | 通过（有缺陷 D2） | 在 32.7%（3.49 GB）时 kill；rclone 随进程组退出，无残留进程；重启后任务为 interrupted；重试第 2 次尝试 completed，哈希全部一致 |
| s6 | 重复提交 | 通过并记录行为 | 同一 requestId 顺序提交 2 次、并发 3 次，各自只产生 1 个任务；同一 requestId 搭配不同规格时返回 400「请求标识已用于不同任务」；**不带 requestId 快速提交 2 次 → 2 个任务**，第二个跳过已存在文件（transfers=0），也 completed |
| s7 | 目标不可写（chmod 555，clone 路径） | 通过（有缺陷 D1） | 任务 failed，item0 failed，写入 0 项，源未变化，权限已恢复为 755；错误只有 `errno -1` |
| s7b | 同上（bytes 路径） | 通过 | 错误为 `openat …partial: permission denied`，清楚 |
| s8 | 无空间（1 GiB APFS 映像，15×100 MiB，clone 路径） | 通过（有缺陷 D1） | 9 项 completed 且哈希正确，第 10 项 failed，其余 not-started；没有残留 .partial；剩余 121 MiB；没有自动重试（attempts=1）；已 detach |
| s8b | 同上（bytes 路径） | 通过 | 错误为 `no space left on device`，rclone 报告 "Removing partially written file"；结果同上 |

s5 细节：kill 后目标中残留 2 个 rclone 临时文件（`巨型 4GiB 文件.bin.5d00aaae.partial` 1.89 GB、`1GiB 文件 2.bin.4ce9c0eb.partial` 794 MB），最终文件名下没有不完整文件。重试完成后，目标中已没有这两个 `.partial`（extra=0）；本次只观察到这个结果，没有单独确认是 rclone 的哪项机制清理了它们。

## 4. 性能与资源（Apple M5 / 10 核 / 16 GiB，APFS）

大文件集 9.93 GiB（10,661,920,768 B），小文件集 445 MiB / 10,000 个文件。单位为秒。

| 运行 | 复制 | 核验 | 合计 |
|---|---|---|---|
| Dockyard bytes 大（s1，紧接夹具生成） | 11.9（851 MiB/s） | 4.8 | 17.0 |
| rclone bytes 大（s2） | 11.2（908 MiB/s） | 3.5 | 14.7 |
| Dockyard / rclone bytes 大，s2r 中位数 | 8.1 / 8.9 | 3.3 / 3.5 | 11.6 / 12.3 |
| Dockyard bytes 小（s1，紧接 10 GiB 写入） | 8.4 | 0.5 | 9.0 |
| rclone bytes 小（s2） | 3.9 | 0.5 | 4.4 |
| Dockyard / rclone bytes 小，s2r 中位数 | 3.03 / 3.03 | 0.51 / 0.47 | 3.62 / 3.51 |
| Dockyard / rclone clone 大 | 7.1 / 7.7 | 3.5 / 3.4 | 10.7 / 11.1 |
| Dockyard / rclone clone 小 | 3.0 / 3.2 | 0.5 / 0.5 | 3.7 / 3.8 |
| s3 重复复制（Dockyard，只核验）大 / 小 | — | 3.8 / 1.5 | 4.1 / 1.8 |

- **Dockyard 的额外开销可以忽略**：交替重复后的中位数差别在 ±5% 以内，单次波动可达 ±50%（例如 rclone 大文件集第 1 次 16.5 s），来源是写回和缓存，不是 Dockyard。s1 中小文件集慢 2 倍，是因为它紧接 10 GiB 写入之后运行，s2r 已经排除了 Dockyard 本身的原因。每个任务开始时有一段 ≤0.25 s 的无阶段时间，在轮询精度之内。
- clone 路径同样耗时约 7 s：rclone 克隆后仍对两侧做哈希比对（rclone copy 进程约 27 CPU 秒，峰值约 400%），所以那段时间不代表实际写入。
- 核验速度达到 2–3 GB/s，明显受益于页缓存（10 GiB 样本 < 16 GiB 内存），没有 sudo 无法清空缓存，**这不是冷缓存数据**。
- 资源（s9，bytes 大文件集复制期间，17 个样本）：服务 node 进程 CPU 峰值 9%，RSS 61 MiB；rclone copy 峰值 387%，RSS 88 MiB；rclone check 峰值 827%，RSS 78 MiB；整组峰值 836% / 149 MiB。
- 响应：`GET /api/tasks` p50 2.0 / p95 2.7 / 最大 2.7 ms；`GET /api/files` p50 48 ms，**p95=最大 1513 ms**（每次请求都会启动 `rclone lsjson`，大量写入期间进程启动变慢）。小文件集复制期间 files p95 为 191 ms；clone 路径为 556 ms。所有请求都成功。

## 5. 缺陷

- **D1（中，错误可读性）**：默认 clone 路径下，目标不可写和空间不足在任务及逐项错误中都只显示原始 rclone JSON 日志和 `couldn't copy … .partial: errno -1`，用户无法判断原因。复现：`node tests/a4-workload.mjs --local --work work/a4-20261113-114905 --only s7`（或 s8）；证据在 `evidence/local.json` 的 `scenarios.s7.task.error` 和 `s8.task.error`。同一操作在 `RCLONE_LOCAL_NO_CLONE=true` 下给出 `permission denied` / `no space left on device`（s7b/s8b）。数据安全不受影响（任务正确 failed，没有写入，也没有残留）。建议归属：file-operations 的错误归纳 + A3 文案；可以考虑在 clone 失败时回退，或者在失败消息中附上前置检查结果（目标可写、剩余空间）。是否为 rclone 上游行为尚未确认。
- **D2（低，状态一致性）**：进程被 SIGKILL 后重启，任务正确变为 interrupted，但 `itemResults[0].status` 仍为 `running`，界面（ui/tasks.js:111）会对该项显示「处理中」。复现：s5，证据为 `scenarios.s5.afterRestart.itemResults`。正常 SIGTERM 不受影响，因为 copySelection 会把该项写成 failed。建议由 tasks.js 在 init 时把本机 interrupted 任务中 running 的项标为中断，或由 UI 根据任务终态显示。
- 观察（不判为缺陷）：不带 requestId 快速重复粘贴会生成两个任务（s6），第二个无害地跳过已有文件；UI 已有提醒。复制大量数据时 `/api/files` 可能慢到 1.5 s。

## 6. 未覆盖与后续

- **Pi 部分全部未执行**：Mac→Pi、Pi→Mac、Pi→Pi 远端执行，中途关闭观察端，传输 ssh 中断，重复复制，冲突，不可写。脚本已写好，但从未对真实 Pi 运行，执行时可能还要调试。在 Pi 上没有可隔离的小卷，因此 Pi 端无空间场景不做。
- 运行方式：`node tests/a4-workload.mjs --pi --work work/a4-20261113-114905`（复用本机源和清单）。脚本先检查本地夹具，再只做一次 `ssh -o BatchMode=yes -o ConnectTimeout=8 piadmin@192.168.2.16 true`，失败时写 `evidence/pi-preflight.json` 并以退出码 2 结束（已用模拟不可达的 ssh 验证）。远端只写 `/srv/pi5-data/private/dockyard-validation/a4-20261113-114905/`，该目录已存在时拒绝运行（`--resume` 可复用）；可用空间不足约 57 GiB 时中止；不在 Pi 上删除任何内容。p5/p6 用 3 GiB 的 `GiB 组` 缩短时长。
- 未覆盖：冷缓存吞吐、20 GiB 规模、真实断电/硬件故障、整机断网（只准备了只杀本任务 ssh 子进程的 p6）、Electron 应用重开（本次只重启 server 子进程，没有走 desktop.cjs）、跨物理磁盘复制（只有映像卷）、源在复制过程中被改写。
- 临时资产：`work/a4-20261113-114905/` 约 12 GiB（src 10.4 GiB 留给 `--pi` 复用；`full.dmg`、`s8b-full.dmg` 各 1 GiB，已 detach；manifests/evidence/logs/state-*）。复制目标已全部删除。不需要 `--pi` 后可整体删除。

## 7. 2026-11-21 复测（基线 main `2993055`）

运行时间：2026-11-21 16:02–16:04 UTC（本机 2026-11-22 00:02–00:04 +08:00）。复用 `work/a4-20261113-114905/src/` 的 9.93 GiB 大文件集和 10,000 个小文件夹具（`reusing fixtures full`）。命令：

```
node tests/a4-workload.mjs --local --work work/a4-20261113-114905 --only s4,s5,s7,s8 --tag rerun-20261121
```

`--tag` 是本次给脚本加的选项：证据写到 `evidence/local-rerun-20261121.json`，清单为 `manifests/rerun-20261121-*`，服务日志为 `logs/server-rerun-20261121-*`，使用全新的隔离状态目录 `state-{clone,bytes}-rerun-20261121/`，磁盘映像为 `rerun-20261121-s8-full.dmg`，不覆盖 11-13 的证据。控制台输出：`run-rerun-20261121.log`。

脚本断言更新：s7 要求 item0 `errorCode=DESTINATION_NOT_WRITABLE`；s8 要求失败项 `errorCode=DESTINATION_NO_SPACE`；s5 要求重启后没有 `running` 项，且中断项为 `failed` + `INTERRUPTED`，并新增“无残留进程、源未变化”。原有数据安全断言保持不变。

### 7.1 结果

| # | 结果 | 关键证据（`evidence/local-rerun-20261121.json` → `scenarios.<id>`） |
|---|---|---|
| s4 冲突（回归） | 通过 | itemResults=`completed,failed,not-started,not-started`；原 02 文件的 ino/mtime/ctime/sha 未变（`conflictOriginal`）；源未变化 |
| s7 不可写（clone 路径） | 通过 | task failed；item0 `errorCode=DESTINATION_NOT_WRITABLE`，error「目标文件夹不可写，未能写入此项目；已完成的项目保留」；task.errorCode 同为 DESTINATION_NOT_WRITABLE；写入 0 项；权限已恢复为 755；源未变化 |
| s8 无空间（1 GiB APFS 映像，clone 路径） | **未通过（D1 空间不足部分）** | 前 9 项 completed 且哈希正确，第 10 项 failed，其余 not-started；没有残留 `.partial`；映像已 detach。但失败项**没有 errorCode**，error 仍是 rclone 原始 JSON `… .partial: errno -1`，task.errorCode 为空 |
| s5 SIGKILL → 重启 → 重试（bytes 路径） | 通过 | 在 30.1%（3.21 GB）时 kill；kill 后无存活 rclone 进程；重启后任务 interrupted，item0 为 `failed` / `INTERRUPTED`（「客户端在处理此项时退出，目标可能有部分内容，继续时会重新检查」），`d2.runningAfterRestart=0`；重试 attempts=2，completed，34 个文件哈希一致，extra=0（两个 `.partial` 在重试后已不存在）；结束时无残留进程；源未变化 |

所有场景的源清单均与初始清单一致；`processesLeft=[]`；`out/` 已清空；本次没有挂载中的映像。

### 7.2 D1 / D2 状态

- **D2：已修复并验证。** 证据为 `scenarios.s5.afterRestart.itemResults` 和 `scenarios.s5.d2`。
- **D1 目标不可写：已修复并验证**（clone 路径，`scenarios.s7.task.itemResults[0]`）。bytes 路径（s7b）本次未重跑。
- **D1 空间不足：未修复（新缺陷 D3，中）。** `diagnoseLocalFailure` 只在 `剩余空间 < 所需 − 已有` 时给出 DESTINATION_NO_SPACE。s8 中失败项为 100 MiB（104,857,600 B），失败后卷上剩余 126,578,688 B（约 121 MiB，`scenarios.s8.freeAfter`、`df`），剩余空间大于该项大小，因此诊断不会触发，用户仍然只看到 `errno -1`。实际写入在剩余约 121 MiB 时就失败了；原因可能是 APFS 的保留空间或元数据开销，或者 rclone 临时文件的额外占用，尚未确认。数据安全不受影响：已完成项哈希正确，没有残留；任务未自动重试（attempts=1，rclone 自身按 `--retries 2` 尝试了 2 次）。修复方向（由主代理决定）：给空间判断留余量（例如按卷大小比例或固定值），或者在 errno -1 且剩余空间接近所需大小时也提示空间不足。本代理没有修改 `src/`。
- s8b、s7b（bytes 路径）本次未重跑。

### 7.3 Pi 状态与更正

- 2026-11-21 16:04:39 UTC 只执行了一次预检（新增 `--preflight-only`，即使能连通也只做 ssh 检查）：`node tests/a4-workload.mjs --pi --work work/a4-20261113-114905 --preflight-only` → 退出码 2，`ssh: connect to host 192.168.2.16 port 22: No route to host`。证据：`evidence/pi-preflight.json`。没有改动网络、代理或路由，也没有重试。
- **更正 §1 / §6 的“Pi 部分全部未执行”：** 11-13 12:03（+08:00）实际启动过一次 `--pi` 运行。`evidence/pi.json` 记录预检通过，远端目录为 `/srv/pi5-data/private/dockyard-validation/a4-20261113-114905`，可用空间 1.76 TB，worker 协议为 2；p1 于 04:03:47 UTC 开始，`run-pi.log` 只有这一行，没有结束记录。`state-pi/tasks.json` 中 p1 的 Mac→Pi 大文件集任务停在 `running`，已传 9.32 GB / 10.66 GB（12:11 最后写入）。由此推断，Pi 上该目录下的 `up/large` 应留有约 9 GB 的部分数据，本次无法连到 Pi，**未核实**。后果：(1) 下次 `--pi` 会因远端目录已存在而拒绝运行，需要 `--resume` 或换新的 work 目录；(2) 这份部分数据是否保留，由用户或主代理决定（脚本不会在 Pi 上删除任何内容）；(3) 用新代码启动 `state-pi` 时，这个旧任务会按 D2 的修复被标为 interrupted。
- Pi 场景（p1–p6）仍全部未完成。

### 7.4 临时资产

本次新增：`rerun-20261121-s8-full.dmg`（1 GiB，已 detach）、`state-*-rerun-20261121/`、`manifests/rerun-20261121-*`、`logs/server-rerun-20261121-*`、`evidence/local-rerun-20261121.json`、`evidence/pi-preflight.json`、`run-rerun-20261121.log`。复制目标已删除。work 目录合计约 13 GiB，src 仍保留给 `--pi` 复用。

