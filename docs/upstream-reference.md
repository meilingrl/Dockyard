# 上游实现参考与复用边界

核对日期：2026-11-05。用途：给每个子任务提供准确入口，避免独立重写成熟机制。**这是依据与待验证点，不是完成清单。** 任务执行时如版本变化，重新核对涉及的实现；采用代码/资产前记录对应文件许可证与署名，不把项目首页“开源”理解为无限制复制。

## 已定位并抽查的参考

| 任务 | 上游与入口 | 本次确认的内容 | Dockyard 的采用方式与必须补的验证 |
|---|---|---|---|
| A1/A2：复制与恢复 | [rclone v1.75.2 operations.go](https://github.com/rclone/rclone/blob/v1.75.2/fs/operations/operations.go)，查 Copy / Move / move；[copy 文档](https://rclone.org/commands/rclone_copy/) | 目录 copy 采用目录内容语义；单文件用 copyto；Move 存在服务端移动与复制后删除分支 | 继续调用 rclone，不自写传输器。Dockyard 选中目录须保留外层；相同内容/冲突、核验和重试要通过真实调用验证 |
| B2：移动 | [rclone move 文档](https://rclone.org/commands/rclone_move/)，同上 Move 实现 | move 可能移走源，或复制成功后删除源；dry-run 是预演，不是恢复机制 | 不直接把 move 命令接到跨设备“剪切”。先确定源变化检测、内容核验、源端可恢复处理和部分完成记录，验证中断后状态 |
| B0/B1：本机回收 | [Electron shell.trashItem](https://www.electronjs.org/docs/latest/api/shell#shelltrashitempath)、[v45.2.2 electron_api_shell.cc](https://github.com/electron/electron/blob/v45.2.2/shell/common/api/electron_api_shell.cc)，查 TrashItem | API 将路径交给平台回收机制；代码转交 platform_util::TrashItem，通过 Promise 成功/失败返回 | 本机先评估直接调用，保持 renderer 隔离。该 API 不是完整“列出/恢复”接口；恢复入口、外盘权限、失败不降级删除，须单独验证。2026-11-10 B0 核对 v45.2.2 `shell/common/platform_util_mac.mm`：PlatformTrashItem → MoveItemToTrashWithError(delete_on_fail=false)，调用 `NSFileManager trashItemAtURL:resultingItemURL:nil`，失败不回退删除但丢弃落点；生成夹具实测 Promise 值为 undefined、同名冲突改名后位置无法推测、`readdir(~/.Trash)` 被 TCC 拒绝。改为本机助手调用同一 API 取得 resultingItemURL，见 [回收与恢复契约](recovery-contract.md) |
| B0/B1：Pi 回收 | [freedesktop Trash 1.0](https://specifications.freedesktop.org/trash/1.0/)，第 5/6 节 | 规范区分回收与擦除，包含卷内回收位置、唯一名称、原路径和删除时间记录；回收不可用时不能无确认擦除 | 在 Pi 上先调查现有实现与挂载，优先设备端成熟机制。SFTP 本身不意味着有回收站。不能只把文件扔进隐藏目录就声称可恢复；按隔离挂载验证恢复和同名冲突。B0 决定：worker.py 用标准库实现规范的回收与恢复部分（先 O_EXCL 写 trashinfo，再 renameat2 NOREPLACE；topdir 依次 `.Trash/$uid`、`.Trash-$uid`），不实现清空与 directorysizes；gio/trash-cli 不返回结构化最终名称，仅作互操作核对，Pi 是否安装待实机确认 |
| A3/C1、B1：操作体验 | [Files 固定提交](https://github.com/files-community/Files/tree/11e44223a4bc1a0a21e0fc39de2a46160cda95f4)；下方两个具体文件 | 文件操作辅助层调用 Windows Shell；恢复 Action 使用回收条目的原路径并交给恢复 helper | 借鉴操作分层、选择上下文、逐项结果和恢复入口。Windows Shell/WinUI 代码不能直接当成 Mac/Pi 实现；不再仅参考配色 |
| 界面图标（2026-11-12） | [lucide-static 0.460.0](https://cdn.jsdelivr.net/npm/lucide-static@0.460.0/icons/)，许可证 ISC（附 Feather MIT 部分），副本 `ui/vendor/LUCIDE-LICENSE.txt` | 逐个下载所用 SVG；24px 网格、统一圆角线帽 | 仅把用到的 32 个图标内层标记复制进 `ui/icons.js`（保留 `icon(name)` 接口，统一 stroke-width 1.75），活动监控 3 个字符图形以同源路径写入 `ui/monitor.css` 遮罩；不加 npm 依赖、不加载字体。文件/文件夹彩色图仍为自绘 |
| C2：备份策略 | [restic 0.19.1 Removing backup snapshots](https://restic.readthedocs.io/en/stable/060_forget.html) | forget 移除快照，prune 回收不再引用的数据；prune 会锁仓库 | 沿用 restic。备份、策略预览和删除版本分开；已存在数据块不等于用户还保有可访问快照。清理前授权与后续 check/恢复验证单独处理 |

Files 已实际抽查（非完整源码审计）：

- [FileOperationsHelpers.cs](https://github.com/files-community/Files/blob/11e44223a4bc1a0a21e0fc39de2a46160cda95f4/src/Files.App/Utils/Storage/Operations/FileOperationsHelpers.cs)：剪贴板方法、创建项目流程和 Shell 操作对象；该文件头标注 MIT。
- [RestoreRecycleBinAction.cs](https://github.com/files-community/Files/blob/11e44223a4bc1a0a21e0fc39de2a46160cda95f4/src/Files.App/Actions/FileSystem/RestoreRecycleBinAction.cs)：恢复命令可用条件、所选项目与原路径映射，再调用 RestoreItemsFromTrashAsync；该文件头标注 MIT。
- 同提交下 `src/Files.App/Utils/Storage/Operations/FilesystemHelpers.cs`、`src/Files.App/Utils/Shell/ShellFileOperations2.cs` 和 `src/Files.App.Server/Services/RecycleBinService.cs` 已定位，**尚未做实现审阅**；B0/B1/A3 按需要深入。仓库包含 MIT/MPL 文件，复制前以实际文件及上游条款为准。

## 每次复用的简短交付记录

写入本次已有任务/交付记录即可，不另建大型登记系统：

1. 采用的版本和具体源码/API，实际读到哪一层。
2. 是直接调用、薄适配，还是仅参考交互/算法；若自行实现，说明成熟方案不能覆盖的具体差异。
3. 上游保证什么，Dockyard 额外承担什么，例如跨设备身份、核验后源变化、恢复记录、UI 状态一致性。
4. 在哪些生成夹具和真实平台上验证了完整流程，哪些平台/故障仍未验证。

本轮只建立文档和阅读入口，没有引入新的依赖、复制上游源码、修改实际文件操作或安装回收站服务。

## A1 补充核对（2026-11-05）

核对 [rclone check](https://rclone.org/commands/rclone_check/)：`--download` 读取两端内容核对，`--one-way` 只要求所选源在目标匹配，不将目标额外文件当作错误。继续直接调用该能力，Dockyard 保存逐项核验结果与队列历史；不将复制命令成功单独视为核验通过。任务层结构化错误的有界重试与 [rclone 内部 retries](https://rclone.org/docs/#retries-int) 分开，SSH/rclone 错误文本不用于猜测自动重试安全性。
