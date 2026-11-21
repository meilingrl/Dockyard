# Dockyard 项目交接

核对日期：2026-11-10（Asia/Singapore）。接收者是继续此项目的新会话、助手或开发者。本文件记录交接时的事实；后续状态以 [roadmap](roadmap.md) 和 [delivery](delivery.md) 为主。本次仅整理交接，不重跑业务测试、不访问 Pi、不部署或合并 PR。

## 1. 用户目标与继续工作的授权

做一个 Mac 优先的个人文件与设备工作台：像在一台机器里操作文件一样，在 Mac 与 Pi5 硬盘之间复制粘贴、迁移或备份；支持 Pi 不同硬盘之间处理文件，后续考虑 Mac↔Windows 和外网。用户数据包含照片、视频、代码、数据集、模型等，目标负载为两位数 GB。用户优先关注传输效率、资源占用与界面响应，小体积和易配置也重要，但安装部署复杂度不是当前首要约束。

用户的重要纠正与决定：

- 延时摄影只是应用示例，不是产品中心。设备功能可以从进程与资源占用、服务日志、已有 Web UI 入口做起，不要重做操作系统；通用 GUI 并非被禁止，而是尚未承诺实现。
- 拒绝“GPT 经典仪表盘皮肤”及只换主题的改造。已接受 Files 启发的实际文件工作台结构：单区域浏览、标签、地址栏、侧栏、列表/图标、上下文操作；不强制双栏，不把 QSpace 当作最终选定方案。
- 优先集成成熟开源组件，必须理解真实操作实现，不能只参考截图。测试文件由开发者生成；用户不能承担拿个人文件试验删除、剪切或故障恢复的工作。
- 用户不会持续监督，任务能完成、出错不丢有效文件比零碎测试数量重要。必要工程验证仍需保持，特别是冲突、部分完成、取消确认、重启恢复和真实引擎闭环。
- 用户明确要求 subAgent 分块开发。主代理负责架构、跨模块上下文、接口决定、集成与验收；按任务给必读文件和单一写入者，不给每个代理整段聊天。

已有授权继续有效：可自主推进既定目标下的可逆开发、生成夹具测试、建分支、提交、推送和开 PR；遇到实质产品决策再询问。用户已明确授权并完成 PR #1/#2 合并，**没有授权合并 PR #3**。交接不等于暂停，也不新增权限。保留功能分支与 PR 流程；真实永久删除、不可恢复覆盖或清理备份版本仍须明确授权。完整规则见 [AGENTS.md](../AGENTS.md)。

Electron/Node、rclone/restic/Glances 组合、协议 v2 和 Dockyard 名称是实施者选型；用户认可方向，不应把这些选型写成其不可变要求。Dockyard 意为“船坞”，表达文件在设备间转运、停靠、维护的意象。

## 2. 必须打开的位置与 Git 状态

**本机准确目录：`/Users/meilingluo/Developer/Projects/Dockyard/repo`。**

聊天原目录 `/Users/meilingluo/Documents/Codex/2026-11-04/macos-windows-agent-ssh` 不是源码仓库。项目父入口是 `/Users/meilingluo/Developer/Projects/Dockyard/README.md`。

| 项目 | 2026-11-10 实际核对 |
|---|---|
| 私有仓库 | [meilingrl/Dockyard](https://github.com/meilingrl/Dockyard)，origin 使用 SSH；接收者须有私有仓库访问权 |
| 当前分支 | `feat/pi-independent-tasks`，跟踪同名 origin 分支 |
| 交接前 HEAD | `3682600fcf6fe5464fac254a29b2df3aac13d6c7`（交付边界文档提交） |
| 业务实现提交 | `e827c03`，A2/A3；A0/A1 实现为 `d6278ca` |
| main | `3f83578729eddf9645997c28a31e08cb6e39137e`，PR #2 合并提交 |
| 祖先关系 | `git merge-base main HEAD` 等于上述 main；当前分支累积包含 A0/A1 |
| 远程事实 | 本次 `git ls-remote` 确认 main 与功能分支分别匹配上述 SHA，不仅依赖缓存跟踪引用 |
| PR | [PR #3](https://github.com/meilingrl/Dockyard/pull/3)：OPEN、draft、base main、head 3682600；本次通过 gh 在线核实 |
| 工作树 | 交接前无 staged、modified、untracked 文件；本次新文档及入口修改单独提交 |
| worktree | `git worktree list` 仅此 checkout，没有另一活动 worktree |

本地保留 `feat/desktop-foundation`、`docs/development-roadmap`、`feat/task-queue-recovery`，用于既有历史，不是当前接续入口。未清理或改写历史。交接文档提交 SHA 由交付回复给出，不反复把本文件自己的 SHA 写进文件。

当前存在三层不同版本，不能混淆：

1. 用户上次安装交付：0.2 文件工作台，不含后来 A1/A2/A3 全部变化。
2. main：A0/A1 已合并。
3. 当前功能分支与草稿 PR #3：含 A2/A3，Pi v2 尚待部署和实机验收。package.json 和 UI 仍标 0.2.0/preview，不能用版本标签判断功能一致。

## 3. 已实现、缺口与兼容边界

| 能力 | 当前源码行为与剩余边界 |
|---|---|
| 文件工作台 | 多选、标签、地址导航、复制粘贴、非覆盖重命名、创建目录、排序/筛选、列表/图标、属性。选中目录保留外层名称；不删除源、不静默替换不同内容 |
| A0/A1 | 持久串行队列、等待取消、停止确认、幂等提交、独立尝试和历史、逐项结果、重启恢复；已进入 main |
| A2 | 新建全 Pi selected-copy 使用独立 worker，Mac 退出仅断开观察，重开自动查询、可请求停止。源码和本机真实 worker 验证完成，**不是已部署 Pi 的能力** |
| A3 | 执行/排队/待处理/结束分组；失败路径及建议、历史尝试、折叠原日志；文件任务条跳转详情，刷新保留选择/展开。Mac 本地流程验收完成，真实 Pi 联动未验收 |
| 备份 | restic 手动备份、恢复到不存在的新目录。密码/仓库变化后旧任务不能使用新凭据；恢复任务不能直接重试进已有目录 |
| 设备 | Glances 真实指标、进程搜索/排序/列宽/详情/采样；服务及日志、已有 HTTP/HTTPS 入口。没有系统服务启停或通用原生应用 GUI |
| 后续意图 | A4 大文件与故障闭环；B0–B2 可恢复回收/移动/替换；C1 目录树/预览/Finder 互通；C2 定时与凭据；C3 工程发布；D1 Windows/外网等。详细依赖在 roadmap，不把列表当作全部已经实施 |

接续时必须保留的状态语义：

- `task.id` 稳定，`attemptId` 每次执行更新，新 `executionId=attemptId`；旧远端记录回退到任务 id。查询原任务从不 launch。迟到查询不能覆盖新尝试。
- 新 Pi→Pi selected-copy 由创建接口保存 `executionOwner: remote`、`protocolVersion: 2`；**旧 selected-copy 不根据 Pi 路径重新推断执行归属**，仍按 local 恢复。Mac↔Pi 仍依赖 Mac 在线；旧 transfer 是目录内容语义，与新选择对象语义不同。
- worker v2 检查协议，版本不符明确失败。已确认不存在的 executionId 保存 absent 墓碑，拒绝迟到 launch。互斥锁与身份检查防止重复执行及 PID 复用误杀。
- `awaiting-reconciliation` 配合 `remoteState=running` 表示已观察到远端仍执行；offline/unknown 不能显示已停止。`lastCheckedAt` 与成功观察的 `lastObservedAt` 不混用。未确认远端终态时阻塞后续队列。
- `itemResults` 为各项 completed/failed/not-started 等；整个批次不是事务。第三项失败时前两项仍保留。重试重新核验已有内容，不凭上次结果直接跳过。
- 本地队列/配置保存在 JSON，存储异常会暂停调度。备份使用非秘密 `credentialRevision`，密码不进入任务 API。

已知未解决的限制（不是已修历史问题）：

- 旧远端记录若缺原连接快照，没有绑定原连接 UI，会保守阻塞；不能改为当前连接或删记录绕过。
- worker 在子进程身份登记交接窗口遭硬杀，保留 `launchingChild`/unknown，需人工核查执行进程与目标。普通异常已有终止并等待子进程，但该硬杀窗口没有自动恢复保证。
- 没有数十 GB/万级小文件压力、真实硬件断电耐久性证据；轻量体积/内存目标尚未达成。字节核验正确不等于完整 ACL/xattr 等元数据迁移，不能承诺所有后端字节级续传。
- 删除、剪切、覆盖替换、回收恢复、Finder 剪贴板、完整树、媒体预览、Windows 和自动外网均未完成；不能把用户迁移愿景实现成直接删除源。

A1/A2 审查曾发现迟到对账覆盖新尝试、取消释放串行槽、子进程异常遗留、未知状态无停止入口、停止/完成竞态覆盖终态及失败显示运行文案。这些已在相关批次修复并复核，不能作为当前未修缺陷重复报告。细节见 delivery。

## 4. 验证证据与现在不知道的事

| 时间/基线 | 已有证据 | 不能据此推导 |
|---|---|---|
| 0.2 / `16138f1` | 历史 26 项测试；真实 Mac↔Pi、旧独立目录复制、restic 恢复、监控与正常启动记录 | 不代表新 selected-copy v2 已在 Pi 验收 |
| 2026-11-05 A1 / `d6278ca` | 46 项完整测试；真实 rclone 三批停止→重启→继续及哈希比对；Mac 正常启动部分冲突记录 | 不代表 A4 大文件验收 |
| 2026-11-05 A2/A3 / `e827c03` | 最终 53/53；真实本机 Python worker+rclone 的 detached→客户端关闭→重连完成/取消，五次并发 launch、Unicode/链接/协议/迁移/竞态；独立审查修复复核；打包成功、声明与签名 2/2 | 本机 worker 测试并非 Pi Linux 与真实网络断连测试；无 CI 通过声明 |
| 同批 Mac CUA | 四项复制第三项冲突、2/4 成功与路径；重试历史；返回文件页筛选、选择保留；磁盘源/旧目标保留。最后 worker 修复后重新打包，UI 未改变 | 不是用户对新交互的正式体验接受，也不是新安装版发布 |
| 2026-11-10 本次 | Git/远程/PR、指令/文档/源码入口、所列本地目录存在性、Node/Electron 已安装版本；文档链接检查 | **没有重跑 53 项、启动 GUI、核验应用包哈希或测试 Pi 可达性** |

2026-11-05 SSH 192.168.2.16:22 被关闭，用户明确说明“目前不在局域网”。这是最后一次环境信息，**不是 11 月 10 日重新确认的故障**。继续需要设备时先确定环境，不持续探测旧地址，不以此擅自部署外网网络。旧资料中“PR #1/#2 待合并”“A1 未实现”等有日期的内容保留为历史，应以本文件与当前 Git 状态理解。

## 5. 入口、运行与资产

先读 [AGENTS](../AGENTS.md) → 本交接 → [roadmap](roadmap.md) 对应任务卡；证据按需读 [delivery](delivery.md)，接口读 [task-execution-contract](task-execution-contract.md)，部署读 [deployment](deployment.md)，成熟实现入口读 [upstream-reference](upstream-reference.md)。旧 plan.md/files-rebuild-plan.md 是历史，不另起一遍已完成开发。

| 文件 | 责任 |
|---|---|
| [src/desktop.cjs](../src/desktop.cjs) | Electron 单实例、隔离 renderer、启动本地服务、退出行为 |
| [src/server.js](../src/server.js) | loopback HTTP/token/Host/Origin、配置、API、任务路由和 UI 静态映射 |
| [src/tasks.js](../src/tasks.js)、[src/store.js](../src/store.js) | 队列/尝试/停止/自动观察/持久化与故障保护 |
| [src/file-operations.js](../src/file-operations.js)、[src/engine.js](../src/engine.js) | 路径验证、rclone 非覆盖复制/核验、原子重命名、SSH/子进程封装 |
| [src/remote.js](../src/remote.js)、[tools/worker.py](../tools/worker.py) | 协议、独立执行、逐项结果、进程身份、取消/查询 |
| [src/backup.js](../src/backup.js) | restic 备份与恢复约束 |
| [ui/tasks.js](../ui/tasks.js)、[ui/app.js](../ui/app.js)、[ui/explorer.js](../ui/explorer.js) | 任务呈现/增量更新、导航/操作入口、文件与任务条；monitor.js 负责设备表 |
| [tests/pi-selected.test.js](../tests/pi-selected.test.js) | 本机真实 worker/rclone 与远端协议关键流程 |
| [tests/queue-recovery.test.js](../tests/queue-recovery.test.js) | 持久队列/部分结果/重启/并发与存储故障 |

本次已安装版本读取：Node v26.4.0、Electron 45.2.2。项目文档要求 Node 22+、Mac ARM64、Python 3；历史引擎 rclone 1.75.2、restic 0.19.1，远端 Glances 4.5.8。本次未重新调用引擎版本或验证依赖完整性；以 package-lock.json 锁定依赖，不能用 package.json 中 latest 作为实际版本。

以下为接续参考命令，**本次交接未执行**。工作目录均为 `/Users/meilingluo/Developer/Projects/Dockyard/repo`：

```sh
# 新机器且依赖缺失时按 README 准备依赖/引擎；不要盲目重装已有环境
npm ci
# 用专属隔离配置运行，避免默认载入用户真实排队任务
DOCKYARD_DATA="$PWD/work/handoff-sandbox/state" npm start
DOCKYARD_DATA="$PWD/work/handoff-sandbox/state" PORT=47831 npm run serve
npm test
npm run package
npm run test:release
```

桌面 HTTP 为随机 loopback 端口；serve 默认 47831。默认配置指向旧 Pi 地址，实际测试前将隔离配置指向明确的夹具位置。默认桌面状态通常在 `~/Library/Application Support/Dockyard/state`，config.json 含 restic 密码，tasks.json 是队列与历史；不要读出/复制秘密到交接、Git 或日志。SSH 使用现有用户密钥和 known_hosts，保持严格主机校验，不把最初 rclone 的主机校验 notice 当作当前修复方案。

工具会话的 GUI 验收使用 CUA；仓库虽有 Playwright 脚本，后续应服从当前宿主工具规则，不绕过 CUA 限制。打包内含局域网用途声明与 ad-hoc 签名，未做 Developer ID/公证；旧应用局域网权限曾获用户许可，不默认需重新设置，也不擅自重置系统权限。

本机专属资产（本次仅确认前三项路径存在；其余为历史记录）：

- `/Users/meilingluo/Developer/Projects/Dockyard/repo/work/a2-a3-acceptance`：生成源/冲突目标/隔离状态与 PR 正文，保留复查；不是正式备份。
- `/Users/meilingluo/Developer/Projects/Dockyard/repo/dist/Dockyard-darwin-arm64/Dockyard.app`：开发构建，非用户正式升级；运行前核对是否仍有隔离 LSEnvironment，不能假定默认安全。
- `/Users/meilingluo/Documents/Codex/2026-11-04/macos-windows-agent-ssh/outputs/Dockyard-darwin-arm64/Dockyard.app`：最后正式交付入口，历史为旧 0.2；本次未核验内容。
- 同 outputs 中 `Dockyard-A1-部分完成验收.png`、`Dockyard-A3-任务结果.png`；repo 的 work/queue-acceptance、work/files-acceptance 与旧 release 目录保留历史，未清理。
- 系统临时 dockyard-v2-*、dockyard-reconnect-* 等是生成夹具，当前存在性未知；不能据命名批量删除。

这些 ignored 资产、node_modules、引擎二进制和外部 outputs **不会随 Git clone 获取**。另一机器通过私有仓库取当前分支及本交接即可获得代码/测试/文档，但要重新准备依赖、凭据和硬件访问；不要把本机验收截图或实际配置宣称已随仓库分发。

Pi 历史地址 `piadmin@192.168.2.16`，数据 `/srv/pi5-data/private`；runtime `/srv/pi5-data/private/dockyard-runtime`，jobs/ 为持久执行状态。Glances loopback 61208，均为历史部署事实，本次未远端核对。A2 实机接续按 deployment.md：核对现有活动执行，保存旧 worker 与哈希回退副本，明确更新范围后安装 v2，验证 protocolVersion，再用专属 dockyard-validation 目录完成退出/重连/取消/冲突/去重。不得改 SSH、代理、Tailscale、路由、防火墙、用户服务或磁盘挂载来绕过连接问题。

## 6. 接续方式

优先保住本分支成果与未验收事实，核实接收时的新改动。PR #3 的 Pi 部署与实机闭环是现有 A2/A3 的剩余交付，不需从头重做本地实现；设备不可达时仍可依用户既定目标判断独立可推进工作，不把交接误解为等候命令。后续具体优先级以 roadmap、当前条件和用户新指示决定，不在此额外分配整条路线。

本机规则先读 `/Users/meilingluo/AGENTS.md`，项目规则见根 AGENTS；不扫无关个人目录、不自动清理资产。源码在现有 checkout 的功能分支工作，真有隔离需要再按项目约定建立 worktree。子代理按局部可验收流程给上下文，主代理统一共享接口和验收；不得把子代理报告直接当最终验收。

跨机器接收者无本机外层规则时至少保留项目 AGENTS 的用户约束，取得所需私有仓库/SSH 权限后再执行相应工作。GitHub CLI 在本次可读取 PR；先前 connector 对此私有仓库访问不全，必要时沿用已有 gh，不把历史 connector 404 当作仓库不存在。
