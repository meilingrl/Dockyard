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
