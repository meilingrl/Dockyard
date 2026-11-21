# 2026-11-04 Dockyard 首轮交付记录

## 实现与运行位置

独立仓库：`/Users/meilingluo/Developer/Projects/Dockyard/repo`；分支 `feat/desktop-foundation`，本地保存，不 push。

集成 rclone 1.75.2、restic 0.19.1、Glances 4.5.8；Electron 45.2.2。此前候选中的 Cockpit/Copyparty 未安装，保留为后续界面/功能参考，本轮优先复用引擎与监控 API。

已实现：Mac 原生窗口，双栏目录浏览和建目录、双向目录复制、完整内容读取核验、冲突不覆盖、持久任务/日志/停止/重试、Pi 本机独立任务、手动版本备份/恢复、真实监控、服务列表/日志和已有应用链接。

迁移源文件保留；不提供永久删除、服务启停或格式化。完整范围见 README。

## 已观察验证

- 单元与真实引擎集成测试 16 项通过；覆盖同尺寸同时间戳冲突、特殊字符路径、目录互含（含根目录）、EPIPE、UTF-8 分块、取消重试、旧版本恢复、持久状态、queued 取消、启动失败重试及 PID 复用保护。
- 浏览器实际点击完成目录复制、核验和任务历史检查。
- Electron 开发窗口读取真实 Pi 目录，renderer 无 Node require 权限。
- Pi 实机：Mac→Pi、Pi→Mac 字节核对、Pi 内部独立复制、远端 restic 备份与本机恢复通过。32 MiB 随机数据 + 中文/引号文件名。
- 16 MiB 实际 SSH 传输中途停止，再执行同一任务完成核验。
- 修复后 Linux 远端 worker 再次真实执行复制与核验通过。
- 独立代码审查发现的管道错误、PID 身份、queued 恢复、queued 取消、根目录互含均修复并回归；限定复查未发现新阻塞问题。
- npm audit 全依赖为 0 已报告漏洞；打包工具的 glob/minimatch 依赖通过 overrides 更新，实际打包流程验证兼容。

打包版本实际点击通过：Pi 监控/文件/服务列表、包内 rclone 复制核验、包内 restic 初始化/备份/恢复。启动至真实监控表出现约 2.96 秒（单次观察）。证据 `work/packaged-validation.json`。

打包时修复 ASAR 内二进制不可直接执行的问题：引擎解包到 app.asar.unpacked/tools，查找路径同步修正。已对最终应用包重跑上述流程。

当前应用包约 369 MiB。Electron 各进程 workingSetSize 单次求和约 442.5 MiB，可能重复计算共享内存，不等同于独占物理内存。这一轮没有证明“轻量”，后续应将桌面外壳占用列为明确优化项。

## 性能基线

相同 Mac、Pi 和网络，对 128 MiB 随机文件交错执行两轮：

| 方式 | 第一次 | 第二次 |
|---|---:|---:|
| 直接 rclone | 16.777 秒 | 20.236 秒 |
| Dockyard 引擎封装 | 19.381 秒 | 16.752 秒 |

以上均包含复制和完整内容读取核验；不是单纯网卡吞吐。样本波动大于观察到的封装差异，不能据此声称更快。未进行数十 GB 长时压力、多数十万文件或弱网/断电测试。原始数据 `work/benchmark.json`。

## 环境变更与保留资产

- Mac：安装 Homebrew rclone/restic 和项目 npm 依赖。Homebrew 默认自动更新/清理被安装流程触发，清理了旧 formula 版本与缓存；没有进行项目资产清理。后续安装命令应关闭自动清理。
- Pi：新增 `/srv/pi5-data/private/dockyard-runtime` 和 `/srv/pi5-data/private/dockyard-validation`；前者正在使用，后者为验证数据，暂保留复查。没有修改现有网络、SSH、挂载或用户服务。
- `work/wheels`、`work/downloads`：依赖安装与校验材料，安装完成，暂保留复查；不是运行必需。
- `work/validation-*`、`work/interruption-*`、`work/benchmark-*`：本轮生成的测试文件，暂保留复查。验证备份密码在相应 validation 目录的私有文件，不是正式备份密码。
- 单元/界面测试使用系统临时目录 `dockyard-*`；只包含测试生成数据，未自动清理。
- 测试用浏览器和 Electron 窗口均关闭；最终交付可打开正式打包窗口。

## 下一步

先由用户在自己的目录上试用当前交互。待反馈后优先补单文件/多选与预览、定时备份、自动恢复策略，随后评估 Windows 与外网连接。当前不声称完成这些后续能力或用户验收。

## 0.1.1：正常启动时的局域网连接修复（2026-11-04）

用户报告 SFTP 初始化 unexpected EOF。复现发现正常启动的打包应用 SSH 报 No route to host，而终端中的相同 SSH 和配置成功。此前打包界面验证从终端启动 Electron，未覆盖 macOS 对正常应用启动的局域网权限限制；此前通过记录不能作为这一启动方式已通过的证据。

修复：补充 NSLocalNetworkUsageDescription、明确 local.dockyard.desktop 标识并对完成的 bundle 做 ad-hoc 签名。打包命令现已包含签名和签名验证。用户明确授权后，在系统设置中添加并开启 Dockyard 的本地网络访问。保留 SSH StrictHostKeyChecking，同时为 rclone 指定 known_hosts 路径，消除误导性的未校验主机提示。没有改变 Tailscale、Clash、路由、防火墙或 SSH 服务配置。

本轮实际观察：正常启动的输出目录应用读取 /srv/pi5-data/private 返回 6 个条目，界面显示真实目录；监控 API 返回 200，界面显示 CPU、内存与进程。通过该应用后端执行新建 1 MiB 随机中文文件 Mac→Pi 复制，任务 679cc480-4742-43c5-a81f-c7f363223078 completed，完整读取核验 verified=true，0 differences；原 EOF 和主机校验提示均未出现。源码测试 16/16，交付包权限声明与签名检查 2/2 通过，签名自动化脚本在候选包执行成功。

交付目录已替换为 0.1.1，原启动入口及用户配置不变。work/release-0.1.0 是旧包回退材料，当前不再使用；work/release-fix 是修复候选包，保留复查；work/permission-validation-* 与 Pi dockyard-validation/permission-* 是本轮生成测试数据，保留复查，不是正式备份。仍未进行 Developer ID 公证或数十 GB 压力验证。


## 0.2：文件工作台与活动监控重构（2026-11-04）

依据 Files 官方实际截图 https://files.community/screenshots/home/hero-app-light.webp 重新组织窗口，旧三主题预览已作废。新增全宽标签、独立地址导航、位置侧栏、上下文命令条、详细信息/图标视图、底部任务反馈、属性与右键操作。源码没有复制上游 UI 资产。实际视觉接受仍由用户验收，不能以技术测试代替。

新 selected-copy API 按选中对象复制，保留目录自身名称；真实逐字节核验、重复内容复用、冲突拒绝覆盖。重命名用 Darwin renamex_np / Linux renameat2 原子禁止覆盖。选中根级符号链接/特殊文件及控制字符名称暂拒绝；目标悬空/目录符号链接有回归测试。新任务持久保存并冻结连接。新的选中项目任务均需 Mac 在线，包括 Pi→Pi，不声称具备第一轮旧目录任务的远端脱离能力。

活动监控支持搜索/排序、列宽、稳定 PID 选择/滚动、详情、暂停和采样间隔；曲线仅使用本次实际数据。真实 Pi 当前返回约 198 个进程，界面不再截断为 30 项。

验证：npm test 26/26，通过真实文件多选/目录、重复/冲突、停止/重试、原子重命名、symlink、实际字节统计以及旧引擎测试；交付包权限/签名 2/2。浏览器 CUA 实际完成导航、选择、Mac→Pi 1 MiB 粘贴、重复粘贴、Pi 重命名。正常启动的 0.2 桌面包通过 ⌘C / ⌘V 从本机到 Pi5，任务 f26ebd66-efb4-4f81-baec-25558caeaf37 completed、verified=true；新包仍可正常连接局域网。独立审查发现并修复初始化未加载配置、旧目录请求污染、连接变化剪贴板漂移、轮询生命周期及快速完成不刷新；限定复查无阻塞问题。旧 UI/desktop/packaged 自动化脚本已按新选择器更新，仅语法检查，本轮 UI 验证以 CUA 实际操作为证，不声称这些脚本已重跑。

原输出入口已更新到 0.2.0。work/release-0.1.1 保留旧包回退，不在运行；work/files-acceptance 保留生成测试文件与隔离配置，Pi /srv/pi5-data/private/dockyard-validation/文件工作台验收-2305 保留本轮验收文件。未删除正式源数据，未更改网络配置，没有 push。旧输出三风格 HTML / 截图保留历史，不再用于验收；请查看 Dockyard-0.2-* 截图及实际应用。

尚未验证数十 GB 压力、Finder 系统剪贴板、覆盖/删除、媒体缩略图、完整目录树、独立远端选中任务及真正任务队列。安装体积/内存仍未达成轻量化目标；本轮优先解决交互和正确性。


## GitHub 仓库接入（2026-11-05）

用户授权补齐 Git 与远程仓库管理。本地既有三次实现提交保留，创建私有远程 https://github.com/meilingrl/Dockyard ，remote 名称 origin。main 作为当前可用基线，feat/desktop-foundation 保留开发分支。源码、测试与项目说明纳入版本控制；安装包、依赖、测试素材、实际应用配置与引擎二进制不上传。上文“不 push”是各轮当时的历史状态，本次授权开始远程同步。


## 开发任务与代理协作落地（2026-11-05）

新增 AGENTS.md、docs/roadmap.md、docs/upstream-reference.md，记录用户关于分块委派、精简上下文、主代理协调跨模块依赖、按数据损失风险测试、生成隔离夹具验收及优先复用开源实现的要求。下一批先统一持久任务/远端执行契约，再做队列、Pi 独立复制和 UI 恢复反馈；删除/移动在可恢复方案与恢复实测之后实施。

已由子代理只读核对当前任务/远端架构，主代理查阅 rclone/Electron/restic 官方接口及部分源实现、Files 的具体文件操作/恢复入口和 Trash 规范，保留明确的已读/未读边界。本轮仅文档变更，不运行业务测试、不修改应用包、不改 Pi 或用户配置、不执行删除/移动。历史计划的“不 push”等描述继续保留为当时事实；现行开发入口为 docs/roadmap.md。

本轮文档已提交 PR #1（https://github.com/meilingrl/Dockyard/pull/1），尚未合并；work/roadmap/pr-body.txt 为 PR 提交正文，提交完成后不再运行依赖，保留复查。


## 第一批 A0/A1：持久队列与恢复（2026-11-05）

用户授权合并 PR #1；已合并为 `ca5fcc8c716eaf7b8d871ebc306a0e02098ad54c`。本批在 `feat/task-queue-recovery` 开发。主代理定稿契约与集成验收；queue_engine 负责任务/存储/逐项结果，queue_integration 负责 API/旧远端适配/必要 UI 状态，queue_review 独立检查跨模块。子代理使用局部上下文与明确文件归属，没有加载整段聊天。

实现：串行持久队列、等待取消、运行停止确认、任务幂等提交、独立尝试 ID 与前次记录、逐项目结果、重启恢复和旧远端状态对账。selected-copy 仍调用 rclone copy/copyto/check，保留外层目录名、源文件和已有不同目标。旧远端查询不 launch，新执行使用独立 executionId；不确定结果阻塞后续队列。配置备份凭据使用非秘密 revision，变更后旧备份任务不能串用新密码；restore 需新任务与不存在的新目标。JSON 持久化增加文件和目录 fsync；写入失败暂停调度，回调不抛出未捕获异常。自动重试仅本地结构化 EAGAIN/EBUSY，最多两次，恢复任务及未知 SSH 文本不自动重试。

验证流程：真实 rclone 三批各两文件，第一批完成一项后关闭，记录为 interrupted/queued/queued；重启后第二、第三批及人工继续的第一批完成，源目标 SHA256 一致，先前成功文件 mtime 不变。四项复制在第三项制造冲突，记录 completed/completed/failed/not-started，与磁盘一致，旧目标与所有源保留。覆盖等待取消、API 重放、凭据变化、远端取消确认/完成竞态、存储写入失败；空间故障用隔离写入注入，没有填满真实磁盘。

原生验收：通过 LaunchServices 正常打开 dist 包，Info.plist 的临时 LSEnvironment 仅将 DOCKYARD_DATA 指向 `work/queue-acceptance/state`；未使用用户正式配置。CUA 在文件页选择四个生成文件、复制粘贴进入隔离目标，任务页显示 2/4 部分成功。磁盘复查前两项哈希一致、第三项原目标保留、第四项未执行。首次审查发现并发迟到对账覆盖新尝试及终态仍显示运行阶段，已纳入同一修复轮；最终测试与复核结果见本节后续记录。

边界：本批没有修改或部署 Pi worker，没有 A2 远端选中项目脱离 Mac 能力，没有大文件 A4 压力/硬件断电验证。旧远端缺失连接或 launch 回执丢失且状态无法确认时保守阻塞，尚无补绑连接或自动附着/停止 UI。A3 完整队列与恢复交互仍待开发，本次只接入必要状态和明细。安装输出保持既有 0.2，不把本分支验收包作为用户正式升级。

临时资产：`work/queue-acceptance` 为生成文件、冲突目标和隔离配置，保留复查；系统临时目录 `dockyard-queue-*`、`dockyard-api-*`、`dockyard-files-*`、`dockyard-task-*` 是本批测试夹具；dist 为隔离原生验收包。上述资产不是真实备份，未授权自动清理。原有 `work/ui-tasks.png` 被集成代理的既有 UI 脚本更新；主代理另用 CUA 原生操作验收，不将该脚本代替桌面正常启动证据。


最终复核：两项审查问题均修复，补充并发查询与迟到响应的回归，独立限定复核通过。最终 `npm test` 46/46；`npm run package` 成功；最终隔离包局域网声明/签名检查 2/2。正常重开最终包仍读到原 2/4 部分成功记录；终态不再显示正在核验，逐项展开后刷新保持展开。截图在聊天 outputs 的 `Dockyard-A1-部分完成验收.png`。未据此宣称 Pi 实机或数十 GB 验收完成。

实现提交 `d6278ca` 已推送；功能 PR #2：https://github.com/meilingrl/Dockyard/pull/2 ，待合并。`work/queue-acceptance/pr-body.md` 是本次提交正文，提交后不再运行依赖，保留复查。后续入口为 A2/A3，不从头重复 A0/A1。


## 第二批 A2/A3：Pi 独立复制与任务交互（2026-11-05）

用户授权合并 PR #2，main 合并提交为 `3f83578`；功能分支 `feat/pi-independent-tasks`。pi_worker_v2 子代理单写 worker/适配器/任务管理/API/桌面退出行为，task_experience 单写任务页/文件页任务条；主代理确定共享字段、文档和整体验收，pi_review 独立审查。

实现：协议 v2 的 Pi 选中复制、executionId 锁和去重、逐项核验结果、重连自动观察、重连后确认停止。确认 absent 会保存执行 ID 墓碑以拒绝迟到启动；旧 selected-copy 不重解释为远端任务。任务页按执行/排队/待处理/结束分组，提供当前项进度、失败路径、操作建议、原始日志与历史尝试；文件页任务条可直接跳转详情。增量更新保留展开、滚动、筛选与选择。沿用 rclone，不引入自写数据传输器；UI 参考 Files 固定源码中按操作身份跟踪进度、逐项回调及上下文操作资格，未复制上游源码。

验证：最终 npm test 53/53，通过真实 Python worker + rclone 混合复制/空目录/冲突/五个并发启动只执行一次、退出 client manager 后执行继续、新 manager 自动读取终态、重连后确认取消、Unicode/#/空格与链接保护。覆盖协议不兼容、旧记录归属、取消串行占位、迟到查询、缺失任务墓碑及停止/完成竞态。主代理正常打开隔离 Mac 包，用 CUA 实际复制四项，第三项冲突后显示 2/4 成功与明确路径；再次重试保留上轮结果，原日志默认折叠，历史可展开。回到文件页仍保留 ready 筛选、选中项与路径；重开读到同一任务记录。磁盘检查两项 SHA256 一致、原冲突目标和全部源保留。

审查修复：远端停止期间占用串行槽；worker 异常终止并等待子进程；启动交接记录 unknown 而非伪终态；未知/离线提供请求停止；取消遇完成时保留真实完成结果；查询失败不更新“远端确认”时间。限定复核无剩余重要问题。硬杀发生在子进程身份登记交接窗口仍需人工核查，保守阻塞而不自动重启。

环境与边界：首次 SSH 探测被关闭，用户明确 Pi 不在当前局域网，此后停止探测。没有部署 Pi worker、没有更新正式安装版，没有真实 Linux/网络断连验收或 A4 数十 GB 压测。本批完成实现、本机真实执行器和 Mac 本地交互验证；Pi 联动验收仍待设备可达。部署步骤及回退要求已追加到 deployment.md。

临时资产：work/a2-a3-acceptance 为本批生成源、冲突目标和隔离状态，保留复查；系统临时 dockyard-v2-*、dockyard-reconnect-* 等为生成 worker 夹具。截图在聊天 outputs 的 Dockyard-A3-任务结果.png。dist 为开发打包产物，不是已发布升级；无用户资产清理。

最终构建 `npm run package` 成功，局域网声明与签名检查 2/2。Mac CUA 验收后最终额外修改仅为 worker 取消竞态与对应后端回归；UI 代码未变化，最终包已重新生成。真实 Pi 不可达，功能 PR 保持草稿，待部署/实机闭环后转为可合并。

实现提交 `e827c03` 已推送，草稿 PR #3：https://github.com/meilingrl/Dockyard/pull/3 。work/a2-a3-acceptance/pr-body.md 为提交正文，提交后不再有运行依赖，保留复查。设备可达后从此 PR 的 Pi 实机验收继续，不重做已完成的本机开发。

## A2/A3 Pi 实机验收（2026-11-12）

环境：Mac 回到 Pi 所在 Wi-Fi，按本机网络规则（`~/Documents/Codex/AGENTS.md`）只读核对后经 en0 直连，未改代理/TUN/PF。worker v2 部署与回退见 [deployment](deployment.md)。分支 `feat/pi-independent-tasks`，业务代码未改。

真实 Pi 脚本验收（验证子代理编写 `tests/pi-selected-acceptance.mjs`，手动运行，不入 `npm test`；主代理抽查证据）：七项全部通过。① TaskManager + 真实 ssh 混合选择：completed/completed/failed，冲突原文件、外层名、空目录保留，哈希一致；② 有 childPid 时 SIGKILL 客户端进程组，Pi 上 rclone 以同一 /proc 启动时间继续，新客户端经 awaiting-reconciliation 自动 completed，未再次 launch，1 GiB 复制+核验约 16 s；③ 重开后停止，worker 确认后才 stopped，Pi 上子进程消失，身份字段含启动时间；④ 5 路并发 launch 同 pid，一次执行，不同 spec 同 id 被拒（EXECUTION_ID_CONFLICT）；⑤ 未启动 id 为 absent 并拒绝迟到 launch；⑥ 旧 `validation-1793800599925` 按旧记录查询为 completed，未 launch；⑦ 协议检查通过。命令日志共 11 次 launch，与场景设计一致。`npm test` 53/53。证据：`work/pi-v2-acceptance-20261111-160918/run-1794413358103/`（目录时间戳为 UTC）。

UI 联动（主代理，`npm run serve` + 隔离 `DOCKYARD_DATA=work/a3-pi-ui-20261112/state`，内置浏览器操作）：Pi 标签浏览夹具、多选三项复制、粘贴到含不同同名文件的目标；任务记录为 remote/protocolVersion 2，Pi 上 worker 独立执行。停止服务器后重开，任务页“需要处理”显示部分成功 1/3、待检查冲突路径、Pi 独立执行与逐项 已核验/未完成/未执行。磁盘核对：源未变，原 `note #1.txt` 未覆盖，大文件哈希一致，无残留进程。该次复制在停止服务器前已结束，因此 UI 未截到“观察断开→仍在执行”的中间态；该路径由脚本场景②覆盖。

观察：同类型文件冲突报 COPY_OR_VERIFY_FAILED 而非专门冲突码，item error 含原始 rclone 多行日志（含 “Config file not found” notice），只影响展示，UI 已给出可读说明。

未覆盖：Pi 运行中重启、真实 Wi-Fi 断开、磁盘满、worker 登记子进程窗口硬杀、核验阶段停止、Pi 上目标链接拒绝（仅本机测试）、v1 回退演练、打包应用正常启动下的 Pi 流程（本次为 serve 模式浏览器）、用户体验接受。

临时资产（保留复查，非备份）：Pi `/srv/pi5-data/private/dockyard-validation/a2-v2-20261111-160918/`（约 2.1 GiB）与 `a3-ui-20261112/`（约 0.6 GiB，含 manifest-before/after）；runtime `jobs/` 新增本次验收执行记录；本机 `work/pi-v2-acceptance-*`、`work/a3-pi-ui-20261112/`。B0 Pi 只读核对结果记在 B0 分支的 recovery-contract。

## A3.1 用户实测反馈修复（2026-11-12）

用户用 `npm start`（隔离 `DOCKYARD_DATA=work/user-test-20261112/state`）按测试清单完成 Pi→Pi、退出重开、冲突与重试、停止、Mac→Pi。肯定：启动快、整体好用。问题：新建/重命名不能回车确认；返回上一级难发现、首次使用不知道点哪里；任务记录无法移除（因列表反馈滞后多粘贴了一次）；排序箭头大小不一致；图标粗糙。

修复（两个子代理按文件分工，主代理定移除契约并集成 ui/app.js）：
- 任务“移出列表”：仅 completed/failed/stopped/interrupted 可移出，执行中/排队/待确认返回 TASK_ACTIVE；只设 `dismissedAt` 隐藏，tasks.json 保留记录，文件不动，requestId 重放仍返回原任务、不重复执行；移出后不能重试。若远端任务重启后回到 awaiting-reconciliation 会重新显示，避免隐藏记录阻塞队列。确认对话框说明文件保留。撤回已完成复制（删除目标文件）依赖 B1 可恢复删除，未做。
- 对话框 Enter 确认、Esc 取消、自动聚焦，重命名预选主文件名（原 Enter 实际触发取消）。
- 地址栏可点击路径段（点击空白/⌘L 编辑），图标按钮均有含快捷键的提示，Backspace/⌘↑ 上一级、⌘[ ⌘] 前进后退，空文件夹说明与“返回上一级”，状态栏操作提示，粘贴按钮显示“粘贴 N 项到此处”。
- 粘贴提交中禁用并显示“正在加入任务…”，提交后立即刷新任务栏（实测 paste 0.8 s 后即刷新；原先依赖 2.5 s 轮询），目标为当前文件夹的任务完成时自动刷新列表；已有相同未结束任务时先确认（默认焦点在取消）。
- 图标换为 Lucide（lucide-static@0.460.0，ISC，逐个 SVG 内嵌，无新依赖，许可证 `ui/vendor/LUCIDE-LICENSE.txt`）；排序方向统一为同一 chevron；一致性：图标 16px/描边 1.75、控件高 30px、全局 label 边距导致的错位、近白通知文字、次级按钮边框、旧绿灰色、10px 小字等。

验证：`npm test` 57/57（新增 4 项移出相关）；`node tests/ui.mjs` 通过（顺带修正其已过时的完成文案断言）。主代理在 serve 模式内置浏览器连接真实 Pi（状态为用户测试记录的副本 `work/ui-verify-20261112/state`）：路径段、移出确认与 tasks.json 保留、Pi 上新建文件夹回车确认（`a3-ui-20261112/enter-test`）、空文件夹提示与粘贴标签、粘贴后任务栏刷新与完成后自动刷新均通过。子代理截图在 `work/ui-polish-20261112/`。

未验证：Electron 窗口下的观感（用户复测）、窄窗口布局、重复粘贴确认在真实 Pi 未结束任务上的触发（子代理以模拟排队任务验证）。界面无深色模式。

用户体验接受（2026-11-12）：用户表示 A3.1 属小改动，不再实机复测，同意继续推进；据此记 A3 用户体验接受。A3.1 在 Electron 窗口中的观感仍仅有主代理 serve 模式浏览器证据。此确认不包括合并 PR #3。

## 合入前补充修复与 PR #3 合并（2026-11-13 / 2026-11-21）

`9c2e507`（2026-11-13，验收后补充）：D1 本机 APFS 克隆失败时 rclone 只报 errno -1，现于本机目标做正向可写/剩余空间检查后给出 DESTINATION_NOT_WRITABLE / DESTINATION_NO_SPACE 与建议，原始输出留在日志；检查是尽力而为，失败时保留原错误。D2 客户端重启时把本机中断任务里仍为 running 的项目标为 failed/INTERRUPTED，远端项目仍由 worker 判定。

合并前复核（2026-11-21，主代理）：阅读该提交源码；`npm test` 59/59，`npm run test:ui` 通过。未在真实 Pi 或 Electron 窗口复测该小改动；D1 磁盘满路径只有单元测试，由 A4 隔离卷场景实测。

用户在 2026-11-21 会话中同意“先审查合并 PR #3，再做 A4”的优先级并授权主代理自主推进，据此合并 PR #3。安装版仍为 0.2，替换须经打包与正常启动验证。

## A4 本机复测与 D3 空间不足诊断（2026-11-21/22）

A4 本机复测（验证子代理，main `2993055`，复用 `work/a4-20261113-114905/` 夹具，报告见 `test/a4-workload` 分支 `docs/a4-report.md` §7）：s4 冲突、s5 SIGKILL→重启→重试、s7 不可写均通过；D2（中断项残留 running）与 D1 不可写诊断已验证修复。s8 空间不足仍显示 `errno -1`，记为 D3。Pi 预检 No route to host，Pi 场景未执行；11-13 的 p1 Mac→Pi 曾中途中断，Pi 上可能残留约 9 GB 测试数据（未核实，未删除）。

D3（文件操作子代理，`fix/d3-no-space-diagnosis` 9135c4b）：根因为 APFS 的 statfs 可用空间含不可写保留（实测 300 MiB 卷 7 MiB、1 GiB 21 MiB、4/16 GiB 约 32 MiB；cat/cp/rclone 均在同一点失败，仅 clone 路径报 errno -1）。规则改为 `free < needed - present + 64 MiB` 且文件按 4 KiB 块取整；仅在复制已失败且可写检查未命中后判断，原始错误仍写入日志。验证：`npm test` 60/60；A4 s8 默认规模（clone）返回 DESTINATION_NO_SPACE，前 9 项哈希正确；s7 tiny 仍为 DESTINATION_NOT_WRITABLE。主代理审阅源码并复跑 `npm test`。

未覆盖：16 GiB 以上卷、HFS+/exFAT 的保留量；bytes 路径 s8b 未复跑；Pi 端全部场景。

## B0：回收与恢复方案选型（2026-11-10）

分支 `docs/b0-recovery-contract`（基于 main `3f83578`，worktree `Dockyard/worktrees/b0-recovery-contract`）。Pi 经本机代理隧道（utun，198.18.0.1）TCP 可连但 SSH 握手被关闭，视为仍不可达；没有部署或探测 Pi，A2/A3 实机验收仍待执行。上游研究子代理起草，主代理审查并补充“源为挂载点”边界后集成为 [回收与恢复契约](recovery-contract.md)。

结论：Mac 用系统废纸篓，但经本机助手调用 `NSFileManager trashItemAtURL:resultingItemURL:` 取得落点并由 Dockyard 保存回收条目；不采用自建 `.dockyard-trash`。Pi 由 worker.py 用标准库实现 freedesktop Trash 1.0 回收/恢复部分。两端恢复均为同文件系统不替换 rename，失败不降级为永久删除。新任务 kind 为 `recycle`/`recycle-restore`。

实测（仅生成夹具，Electron 45.2.2，APFS 启动卷）：`shell.trashItem` 返回 undefined；无冲突落点 `~/.Trash/<原名>`；同名第二项改名规则未知；`readdir(~/.Trash)` EPERM，`stat`/rename 已知路径可用；移回后内容与预设 mtime 一致。未验证：resultingItemURL 两种取法、外置/exFAT/网络卷、Finder 放回、打包应用 TCC、Pi 全部情况（只读核对清单在契约 §3.5）。

临时资产：`work/b0-spike/run-c9e23a72`（worktree 内，ignored）保留两个已从废纸篓移回的夹具与日志。**一个 10 字节夹具 `dockyard-b0-spike-c9e23a72.txt`（内容 `B-c9e23a72`）在 ~/.Trash 中被系统改名，无法定位，仍在用户废纸篓**；子代理未绕过 TCC 列目录。需用户在 Finder 放回或自行删除；Dockyard 不清空废纸篓。

待用户决定：恢复目标被占用时 B1 是否只做“失败+输入新名称”；Pi topdir 不可写时是否允许一次性管理员创建 `.Trash-<uid>`；Mac 取不到落点时是否接受仅 Finder 放回的降级（建议不接受）。B1 按契约 §8 拆为 B1-local 与 B1-remote。

### B0 契约 v1 修订与路线整合（2026-11-22）

需求会话与用户对齐的决定写入 [后续方向需求](requirements/next-direction.md)（B-1–B-13），本分支并入该文件并据此把契约修订为 [v1](recovery-contract.md)：v0 §7 三问已决（自动保留两份含恢复；Pi 回收区 `/srv/pi5-data/.Trash-1001`；不接受 `shell.trashItem` 降级，两种助手都不可行则 B1-local 阻塞）；Finder 样式 `name 2.ext`、文件夹整体改名不合并；暂无替换/跳过；回收区只显示用量、不自动清理；移动空间预检（+64 MiB，复用 PR #5 的 `NO_SPACE_MARGIN`）与“已移动/未移动”两组结果。没有未决问题阻塞 B1-local/B2a。创建 Pi 回收区的一次性 sudo 命令写在契约 §3.6，**尚未执行**，须用户在聊天中批准该条命令。路线表按需求 §2 重排，B1 拆为 B1-local/B1-remote，B2 拆为 B2a（Mac→Pi）/B2b，C3 拆为 C3a/C3b。纯文档批次，未改代码、未运行引擎测试、未接触 Pi。
