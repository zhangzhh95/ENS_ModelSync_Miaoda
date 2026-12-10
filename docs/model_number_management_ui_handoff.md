# 模型号管理模块 UI 优化交接文档

日期: 2026-06-27 ~ 2026-06-29
修改人: Claude
基准: 2026-06-26 Codex 交接版本（`model_number_management_implementation_log.md`）

## 改动范围

所有改动均为前端 UI 优化，未修改后端数据模型或 API 逻辑。

### 涉及文件

- `client/src/pages/ModelSync/ModelSyncApp.tsx`（主要）
- `client/src/index.css`
- `client/src/api/index.ts`
- `client/index.html`
- `server/modules/model-sync/model-sync.service.ts`

---

## 一、表格列结构变更

列顺序（从左到右）：**模型号 | 描述 | 类型 | 状态 | 备注 | 系统状态 | 操作**

- 删除了"项目、系统、子系统"三列
- 删除了"来源"列（主记录/复用）
- 类型和状态互换位置
- 新增"备注"列（可编辑输入框，支持 optimistic update）

## 二、工具栏

### 任务块选择
- 打开模块时自动读取 localStorage 中用户保存的默认任务块，直接定位
- 首次加载检测 `modelManageDefaultTask:<userId>` key

### 筛选框
- TargetSelectors（项目/系统/子系统） + 任务块 + 状态 + 设为默认/使用默认
- 子系统下拉新增 `000（系统级）` 选项（使用 `__system__` 内置值，后端 `resolveNumberFilters` / `loadTarget` / `subsystemCodeFromId` 均已处理）

### 添加模型号
- "+" 按钮放在模型号列表头文字后（浅蓝底圆角方形，20x20，font-weight 700）
- 每行模型号后也有 "+" 按钮（12x12 浅蓝底，2/3 原大小）用于添加子模型号
- 新增弹窗宽度 860px，候选列表限制 320px 高度滚动，底部有"取消"+"确认添加"按钮

## 三、树组件 (ModelManageTree)

### 折叠展开
- 每行前有 ▸/▾ 三角按钮（18x18），默认展开所有子级（`initialExpandDone` ref 控制首次展开）
- 手动折叠后不会被数据更新覆盖
- 移动节点成为子项后，父节点自动展开

### 多选逻辑
- **Ctrl+Click**：切换选中
- **Shift+Click**：范围选中（基于 `allRowIds` 和 `rowIndexMap`）
- **单击**：单选
- **Esc**：取消所有选中
- **点击表格外空白区域**：取消选中（closest('table') 判断）

### 拖拽排序
- **stopPropagation 修复**：行 onDrop 加 `event.stopPropagation()` 阻止冒泡到 tbody（根因：tbody handler 用 `parentNodeId: null` 覆盖了行 handler 的正确位置）
- **三区定位**：
  - 行上方 30%：同级插入到该行之前（sortOrder - 1）
  - 行中间 40%：成为该行的子项（parentNodeId = 目标 id）
  - 行下方 30%：同级插入到该行之后（sortOrder + 1）
- **Ctrl+拖拽**：复制记录（调用 `createModelManageReference`），非移动
- 视觉反馈：绿色泛光线条（box-shadow，border-collapse: separate 支持）

### 选中高亮
- 选中行蓝色 outline（2px #3b82f6）+ 蓝底 #bfdbfe
- 行级 outline（非单元格级）

## 四、列功能

### 可调列宽
- 模型号列、描述列、备注列支持拖拽右边缘调整宽度
- 状态管理：`colW1`(360)、`colW2`(200)、`colW5`(150)
- resize 手柄：5px 宽，`.ms-col-resize`，flex-shrink: 0, align-self: stretch
- 表头使用 `.ms-th-inner` flex 容器包裹内容（height: 34px, padding: 0 12px），th 上 padding: 0

### 列排序
- 每列表头最右侧有排序按钮（深灰底 14x14，⇅/▲/▼）
- 激活列蓝底白色文字
- 同级内排序（childMap 按 parentNodeId 分组，组内排序）
- 未激活时按 sortOrder 排序
- 状态：`sortCol`、`sortDir`(asc/desc)

## 五、行内控件

### 描述 / 备注输入框
- 主记录行：`<input>` 可编辑，onBlur 触发 updateMaster
- 引用行：只读文本
- 样式：22px 高，padding 1px 4px

### 状态下拉框
- 主记录行：`<select>` 带状态 class (`ms-status-{create,ready,under-review,approve}`)
- 引用行：`<span>` 同样状态 class
- 四种状态颜色：Create 浅灰、Ready 浅紫、UnderReview 浅蓝、Approve 浅绿
- 22px 高，padding 1px 4px

### 操作按钮
- 复制文件名：浅蓝底 `#dbeafe`，hover `#bfdbfe`
- 删除：浅红底 `#fef2f2`，hover `#fee2e2`
- 22px 高，padding 1px 8px

## 六、表格样式

- 行高：34px（td padding 6px，原 42px 的 4/5）
- 交替行：偶数行 `#edf2f7`
- 行边框：box-shadow inset 在 tr 上（border-collapse: separate; border-spacing: 0）
- td 上 border-bottom: none，th/td vertical-align: middle
- sticky 表头：thead th position: sticky; top: 0; background: #fff; z-index: 1

## 七、操作列

- 固定宽度 180px（`table-layout: fixed` 下），始终对齐页面右边缘
- 模型号列 `min-width: 360px`（无固定 width，自动伸缩吸收多余空间）
- 操作列内联布局，无特殊 flex 容器，普通 td + 两个按钮

## 八、全局功能

### 消息提示优化
- 切换 Tab 时清除顶部消息（onClick 中 `setMessage(''); persistRef.current = false`）
- 错误/告警消息不自动消失（`persistRef` 控制）

### 子系统系统级选项
- 前端：TargetSelectors 和 HistoryFilters 均添加 `000（系统级）` 选项（value 为 `__system__`）
- 后端三处处理：`loadTarget`、`resolveNumberFilters`、`subsystemCodeFromId`

### 图标
- 侧边栏 logo 使用 `/desktop_logo.png`（48x48）
- favicon 同步更换

## 九、DDL 问题备注

云端 PostgreSQL 不支持运行时 DDL（ALTER TABLE / CREATE TABLE 全部失败）。`ensureModelManageSchema()` 和 `ensureUploadRoutingSchema()` 使用 safeExecute 静默捕获。模型号管理功能依赖数据库中已存在的表结构。如需新增字段（如 `notes`），需要通过平台迁移 init.sql。

## 十、预览方式

按照 Codex 交接文档定义的脚本启动：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\preview-windows.ps1
```

预览地址：`http://127.0.0.1:5175/app/app_4kdhcp0vhyv59/`

## 十一、2026-10-21 模型号管理交互补充

- 拖动记录到树表格可视区上下边缘时自动连续滚动，支持把单行或多行记录挂到原本在屏幕外的父项。滚动速度随鼠标接近边缘逐步加快；结束拖动、放下或窗口失焦时停止。
- 拖动时悬停在折叠父项中央 650 毫秒会自动展开，继续使用既有的前插、后插、挂子项以及同层级排序快照逻辑。
- 任务块工具栏增加“删除任务块”，弹窗确认后删除本人任务块及块内记录（兼容历史子任务块）。主记录若仍被本次删除范围外的任务块引用，会整体拒绝，不会发生部分删除。只删除引用的任务块时，其他任务块的主记录不变。
- 删除已保存为默认的任务块时，一并清除该用户对应的本地默认任务块配置；不删除取号历史、上传记录或共享盘文件。
- 页面顶部刷新按钮左侧增加“导出”，导出所选任务块全部节点（不受折叠、状态筛选影响），保留同层级顺序并增加层级编号和 Excel 大纲。文件名为 `项目名称-系统代号子系统代号-任务块名称_YYYYMMDD.xlsx`，日期使用上海时区，文件名非法字符替换为下划线。
- 导出实现位于 `client/src/pages/ModelSync/modelManageExport.ts`；边缘滚动位于 `client/src/pages/ModelSync/useDragAutoScroll.ts`。原有页面仅负责接线，使用说明已同步更新。
- 无表结构变更；后端删除通过一条带引用保护的 PostgreSQL CTE 完成。

验证命令：

```powershell
npm.cmd test -- --runInBand
npm.cmd run type:check
$env:NODE_ENV='production'
node node_modules/@nestjs/cli/bin/nest.js build
node node_modules/vite/bin/vite.js build --config vite.config.ts
```

独立本地 PostgreSQL 删除集成验证（仅内存测试库，无生产连接）：

```powershell
npm.cmd install --prefix .tools/model-manage-validation --no-save --package-lock=false @electric-sql/pglite@0.3.14
node test/integration/model-manage-task-delete.cjs
```
