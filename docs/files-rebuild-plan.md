# Dockyard 文件工作台重构计划 · 2026-11-04

用户已批准 Files 方向，否决仅换主题的预览。采用现有 feat/desktop-foundation checkout；不修改正式应用配置，不 push。

目标：真实文件工作台替代两侧目录传输表单。参照 https://files.community/screenshots/home/hero-app-light.webp 的结构：全宽标签页、独立地址栏、位置/目录侧栏、上下文命令条、细节列表或图标布局、状态栏。去除品牌大卡片和宣传文字；默认单区域，可选标签切换。Mac 快捷键不变。

- [x] 文件后端：新增 src/file-operations.js，POST /api/paste（sources:[{device,path}],destination:{device,path}）创建 selected-copy 持久任务；按对象名复制，目录保留外层。重复同内容复用，不同内容不覆盖。POST /api/rename（source,newName）同父目录不覆盖重命名。测试真实文件/目录、多选、重复、冲突和非法名称。不提供删除或替换。
- [x] 文件界面：新增 ui/explorer.js、ui/icons.js 和 ui/explorer.css；根窗口重新组织。真实目录、地址导航、历史、标签、多选/范围选择、复制粘贴、右键、重命名、新建目录、排序筛选、列表/网格、属性面板、后台任务状态；异步响应不能污染后来的目录。保留备份与设置入口。
- [x] 监控：新增 ui/monitor.js 与样式；进程搜索排序、稳定选择、列宽、刷新暂停、真实采样曲线，不用虚构历史数据。root 集成现有总览入口。
- [x] 集成验证：真实引擎测试，CUA 正常界面操作验证本机及 Mac→Pi 文件粘贴和重复操作；打包保留权限声明及签名，正常启动验证。交付截图及当前功能边界。

不包含本轮：Finder 系统剪贴板、跨设备删除源文件、覆盖替换、自动备份调度、远程桌面。旧界面方向预览不再作为基线。work/files-reference 为参考素材；work/ui-direction 旧预览已不再采用，保留历史。

验收记录见 docs/delivery.md 的 0.2 节。源端数据未删除，未部署新 Pi 服务。当前目录链可点击，但不是完整可展开目录树。
