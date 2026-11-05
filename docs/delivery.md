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
