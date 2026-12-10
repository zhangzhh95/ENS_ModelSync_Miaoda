# 妙搭应用修改记录

> 本文档用于记录对飞书妙搭应用（`miaoda_model_sync_app/`）的所有修改，方便后续 Codex 或其他开发者快速了解变更历史。

---

## 修改记录

| 序号 | 日期 | 修改人 | 修改类型 | 涉及文件 | 修改说明 |
|------|------|--------|----------|----------|----------|
| 1 | 2026-06-22 | Claude | UI | `client/src/index.css`, `client/src/pages/ModelSync/ModelSyncApp.tsx` | 消除水平滚动条、缩小结果框、工具栏响应式 |
| 2 | 2026-06-22 | Claude | UI | `client/src/index.css`, `client/src/pages/ModelSync/ModelSyncApp.tsx` | 加载更多按钮移位、侧边栏蓝色hover |
| 3 | 2026-06-22 | Claude | UI | `client/src/index.css` | 彻底消除水平滚动条、侧边栏hover/active区分颜色 |
| 4 | 2026-06-22 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx` | 记录查询权限、卡片排序、搜索按钮改下拉框 |
| 5 | 2026-06-22 | Claude | UI | `client/src/components/searchable-select.tsx`(新增), `client/src/pages/ModelSync/ModelSyncApp.tsx`, `client/src/index.css` | 创建人/上传人改为可搜索下拉组件 |
| 6 | 2026-06-22 | Claude | UI | `client/src/components/extensions-dropdown.tsx`(新增), `client/src/index.css`, `client/src/pages/ModelSync/ModelSyncApp.tsx` | 项目配置表单重做、文件类型多选(NX/SW/Creo+自定义) |
| 7 | 2026-06-22 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx`, `client/src/index.css` | 系统运维日志移底、限制10条、用户搜索 |
| 8 | 2026-06-22 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx`, `client/src/index.css` | 取号/复制提示移结果栏居中加粗绿色，5s自动消失 |
| 9 | 2026-06-22 | Claude | UI | `client/src/index.css` | 记录查询筛选框与按钮统一排布 |
| 10 | 2026-06-22 | Claude | UI | `client/src/index.css` | 三区域弹性flex-wrap自动换行 |
| 11 | 2026-06-22 | Claude | UI | `client/src/index.css`, `client/src/pages/ModelSync/ModelSyncApp.tsx` | 按钮打包成span靠右紧挨 |
| 12 | 2026-06-22 | Claude | UI | `client/src/index.css` | 三工具栏flex-wrap弹性+按钮推右 |
| 13 | 2026-06-22 | Claude | UI | `client/src/index.css` | 改为grid+display:contents（照抄UploadPanel） |
| 14 | 2026-06-22 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx` | 恢复20条卡片高度+表格列头排序 |
| 15 | 2026-06-22 | Claude | UI | `client/src/index.css` | 左侧边栏固定、右侧独立滚动 |
| 16 | 2026-06-22 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx` | 模型上传"选择完整模型文件夹"改为按钮"选择文件夹" |
| 17 | 2026-06-22 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx` | "选择完整模型文件夹"标签下新增"选择文件夹"按钮 |
| 18 | 2026-06-22 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx`, `client/src/index.css` | 选择文件夹按钮颜色改为ms-primary、俩按钮文字加粗、模型上传按钮宽度100%居中 |
| 19 | 2026-06-23 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx`, `client/src/index.css` | 选择文件夹按钮选定后变为浅绿色(#86efac)，新增.ms-folder-picked样式 |
| 20 | 2026-06-23 | Claude | 修复 | `client/src/pages/ModelSync/ModelSyncApp.tsx` | 修复上传时未选择项目/系统导致SQL空查询参数的500错误 |
| 21 | 2026-06-23 | Claude | 记忆 | `memory/project-conventions.md` | 将本地预览启动步骤写入项目全局记忆 |
| 22 | 2026-06-23 | Claude | UI | `client/src/index.css`, `client/src/pages/ModelSync/ModelSyncApp.tsx` | 提示消息改为header内居中（标题和刷新按钮之间），保持深灰白字 |
| 23 | 2026-06-23 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx`, `client/src/index.css`, `server/modules/model-sync/model-sync.service.ts` | 上传面板：文件提示移入选择文件夹label内/删除底部提示；最近上传记录增加状态列 |
| 24 | 2026-06-25 | Claude | UI | `client/src/index.css` | 记录查询-上传记录和取号记录筛选工具栏均移除背景框/边框/圆角 |
| 25 | 2026-06-25 | Claude | 修复 | `client/src/pages/ModelSync/ModelSyncApp.tsx` | 错误/告警提示不再自动消失，手动关闭或操作覆盖；成功提示仍4.5s自动消失 |
| 26 | 2026-06-25 | Claude | 功能 | `client/src/pages/ModelSync/ModelSyncApp.tsx` | 系统配置新增"粘贴数据"按钮：从Excel复制表格数据粘贴导入，解决加密软件导致文件上传乱码问题；弹窗内显示解析/导入结果，导入中显示加载状态 |
| 27 | 2026-06-25 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx` | 全局下拉选项格式统一：项目/系统/子系统改为"CODE（名称）"，模型类型改为"P（正式件-零件）"、"A（正式件-装配体）"、"S（试制件）"，子系统默认值改为"000（系统级）" |
| 28 | 2026-06-25 | Claude | UI | `client/src/pages/ModelSync/ModelSyncApp.tsx`, `client/src/index.css` | 用户管理：列表不再显示用户ID数字，所有列内容上下居中 |

---

## 项目基准信息

- **基准版本**: 由 Codex 克隆桌面版 v2.0.0 的妙搭初始版本
- **桌面版参考**: `E:\ENS_ModelManager\` (Python/Tkinter + SQLite)
- **妙搭应用路径**: `E:\ENS_ModelManager\miaoda_model_sync_app\`
- **技术栈**:
  - 后端: NestJS 10 + PostgreSQL (Drizzle ORM)
  - 前端: React 19 + Radix UI + Tailwind CSS 4
  - Agent: Node.js (model-sync-agent.js) + Python (modelsync_agent.py)

### 关键文件索引

| 文件 | 说明 |
|------|------|
| `client/src/pages/ModelSync/ModelSyncApp.tsx` | 前端主页面（~1850行，7个面板） |
| `server/modules/model-sync/model-sync.service.ts` | 后端核心业务逻辑（~1200行） |
| `server/modules/model-sync/model-sync.controller.ts` | REST API 控制器 |
| `server/modules/model-sync/model-sync-agent.controller.ts` | Agent 通信控制器 |
| `server/modules/model-sync/model-sync.types.ts` | 类型定义 |
| `server/database/schema.ts` | Drizzle ORM 数据表 Schema |
| `db/init.sql` | PostgreSQL 建表脚本 |
| `agent/model-sync-agent.js` | Node.js 内网 Agent |
| `client/src/index.css` | 全局样式 |
| `client/src/tailwind-theme.css` | Tailwind 主题 |
