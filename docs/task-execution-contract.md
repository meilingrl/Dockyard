# 任务执行契约 v1（A0）

本契约覆盖 A1 持久串行队列，A2 远端独立 selected-copy 与 A3 专门交互仍另行实施。沿用 rclone 1.75.2 的 copy/copyto/check；不实现传输器或删除源。上游入口与语义见 [参考](upstream-reference.md)。

## 身份与持久状态

任务 `id` 恒定，`requestId` 可选；同 requestId 与同规范提交返回原任务，参数不同拒绝。`executionOwner` 为 local 或 remote，仅旧 transfer Pi→Pi 为 remote；selected-copy（包括 Pi→Pi）、backup、restore 均为 local。连接 host/user/port、源目标、备份仓库在提交时冻结。旧记录无连接快照且涉及远端时不绑定当前设备，保持待人工处理。

每次实际执行有 `attemptId`，新尝试 `executionId=attemptId`；旧远端记录 `executionId=id`，远端适配器只用 executionId 调用 worker。`attempts` 是次数，`attemptHistory` 保存前次状态、时间、错误、result/progress/logs/itemResults。排队重试清空这些当前字段，执行时才计数。重复 retry 对已经排队/运行的同任务返回原记录，不追加尝试。任务不是文件系统事务，历史完成结果不能当作本次完成证据。

状态：queued → running → completed/failed/stopped；运行取消先 cancelling，执行器返回或异常退出后才 stopped。排队取消直接 stopped（从未启动）。关闭客户端时本机活动尝试 interrupted；等待任务保持 queued，下次启动恢复队列；本机 interrupted 需人工继续，重检已有内容，不凭旧结果跳过核验。远端运行、取消或断开结果不确定时 awaiting-reconciliation，阻止重试启动。远端不确定状态同时阻止队列后续执行，以免全局串行失效。

旧远端记录没有 `schemaVersion: 1` 时，failed/stopped 也可能是旧客户端误判，启动时同样进入 awaiting-reconciliation；迁移后写 schemaVersion=1，后续只有执行端确认才记录远端终态。

## 远端对账边界

重启仅调用可选 `reconcile(task)` 观察接口，绝不调用 launch。返回 `{status, result?, error?, progress?}`：completed/failed/stopped/interrupted 是执行端确认结果；running/queued/verifying/cancelling 或无法查询均保持 awaiting-reconciliation。确认终态后才允许 retry；新尝试使用新的 executionId，避免旧 worker 的 completed 去重吞掉新尝试。远端取消必须由执行端明确确认，signal.aborted 本身不等于停止。执行器 resolve 的 remoteStatus=completed/stopped 或异常的 remoteStatus 终态表示确认；取消与完成竞态以执行端确认为准。缺少冻结 connection 的旧远端记录不得调用观察 hook，也不得 launch，精确提示需补回原 host/user/port 后对账；新建任务不能解除阻塞，本轮未提供绑定 UI。A1 对旧 worker 的不确定记录保守封锁，不扩展 A2 协议。

## 逐项结果与存储

selected-copy 的 `itemResults` 按输入索引保存 `{index, source, target, status, error?, errorCode?}`，status 为 not-started/running/completed/failed。completed 只在内容核验通过后写入；第三项冲突保留前两项 completed，后续 not-started。失败可能已有部分目标内容，不能解释为没有写入。回调 `onItemResult(item)` 由 TaskManager 持久化；失败或取消仍保留当前尝试逐项结果。重试重建结果并重新检查全部项目，源保持不变，不覆盖已有不同内容。

创建、排队、开始、停止意图和终态写入失败不得报告成功。持久化采用同目录临时文件、文件 fsync、rename、目录 fsync；失败暂停调度，设置内存 `storageError`，活动控制器中止。磁盘旧记录可能仍为运行/排队，重启按执行归属对账；不能声称失败写入已经持久化。日志/进度回调捕获存储异常并触发中止，不让异常逃逸到子进程事件回调造成未捕获崩溃。

## 自动重试

restore 不允许原任务 retry 或自动重试，必须选择不存在的新目标重新创建。其余仅本机执行、结构化错误 code 为 EAGAIN 或 EBUSY，且最多两次自动重试（共三次尝试），固定短退避，保留每次历史。rclone/SSH 文本、退出码、权限、冲突、主机身份异常和远端任务均不自动重试；现有 rclone 内部重试是上游行为，与任务层重试独立。没有结构化错误就保留失败及人工继续入口。不通过文本猜测可重试性。

## 四类任务的恢复审查

| 类型             | 异常退出                | 继续方式                                      | 完成证据                   |
| ---------------- | ----------------------- | --------------------------------------------- | -------------------------- |
| selected-copy    | 本机 interrupted        | 人工继续；逐项重检/非覆盖复制                 | 各项 rclone check          |
| transfer 本机    | 本机 interrupted        | 人工继续；原目录内容语义                      | rclone check               |
| transfer Pi→Pi   | awaiting-reconciliation | 先 status 确认，未知不 launch                 | worker confirmed completed |
| backup / restore | 本机 interrupted        | backup 人工继续；restore 选择新目标创建新任务 | restic 退出及现有校验      |

此表为设计约束；真实平台、故障注入及正常启动证据另记交付记录，不把契约当作验收。

接口：`new TaskManager(dir, execute, {reconcile, write, retryDelayMs})`；`reconcile(id)` 是手动状态检查；`findRequest(requestId)` 用于 API 在文件检查前定位已接受提交，随后 `create(spec)` 验证完整规范输入一致；`lookupRequest(spec)` 提供同样的规范输入验证。`write`/`retryDelayMs` 注入仅用于隔离故障验证。


## A2/A3 扩展：选中项目远端执行（协议 v2）

新提交的 selected-copy 只有在全部源和目标均为 Pi 时，持久保存 `executionOwner: remote`、`protocolVersion: 2`；旧 selected-copy 不按路径重新推断归属，仍按创建时的本机执行语义恢复。worker 先进行协议检查；不兼容时给出 PROTOCOL_MISMATCH，不回退为旧目录内容复制。executionId 对同一规范幂等，互斥锁阻止并发重复 launch。

查询仍不启动任务。自动有界间隔查询更新逐项结果、进度、remoteState 和 lastObservedAt；重连后确认远端仍运行时，任务保留 awaiting-reconciliation，remoteState=running，界面明确“远端仍在执行”。连接失败为 offline/unknown，不伪装终态。已重连的执行可以请求 cancel，收到执行端终态才显示已停止；detach 仅结束观察。

worker 对明确不存在的 v2 execution 返回 absent，适配层将其解释为 EXECUTION_ABSENT，而 SSH 失败不是执行不存在。新执行、取消与查询均保留尝试身份核对；迟到响应不能改写新尝试。队列顺序用 queuePosition 展示，状态、逐项结果、上次尝试和原始日志分别呈现，刷新保留交互状态。

此扩展的实测平台与未覆盖项见交付记录；没有真实 Pi 连接时不能将本机 worker 验证写成 Pi 部署验收。
