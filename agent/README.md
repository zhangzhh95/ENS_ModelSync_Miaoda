# Model Sync 统一 Agent

此 Agent 是 Windows 单文件应用，部署后无感运行，同时负责妙搭模型上传落盘和原模型备份任务。妙搭云端不能直接访问企业共享盘或用户电脑文件，真实文件操作必须由提交用户电脑上的本机 Agent 完成。

## 文件

- `unified_agent.py`: 可维护源码。
- `ENSModelSyncAgent.spec`: PyInstaller 打包配置。
- `../server/assets/ENSModelSyncAgentSetup.exe`: 妙搭应用内置下载包。
- `model-sync-agent.js`: 早期 Node 示例，仅保留作接口参考，不作为当前部署入口。

## 多用户规则

- 所有上传任务都绑定提交用户。已登录网页创建任务后，通过 `127.0.0.1` 将任务直接交给当前电脑的 Agent，Agent 执行完成后由网页以当前飞书用户会话回写结果。
- Agent 不再依赖妙搭应用的免登录公网接口，也不保存或模拟飞书用户登录凭证。
- 页面不再区分 Home 区和 Public 区；本机 Agent 会在用户 Home 常用目录及已配置的 Public 源目录中寻找所选文件夹。
- 同名文件夹存在于多个源目录时，Agent 使用网页预检保存的 SHA-256 哈希确认实际源文件，不按目录顺序盲目上传。
- 有效 Agent 身份优先使用绑定的飞书用户 ID；机器名只作为本机诊断信息，不应作为用户权限边界。
- 后台云轮询默认关闭，避免妙搭登录网关导致无效重试和日志膨胀；本机 API 只允许正式应用域名及项目预览地址跨域访问。
- 运维页只展示绑定到系统用户的有效 Agent 心跳，不展示历史测试心跳或未绑定机器名。

## 构建

在应用仓库根 `E:\ENS_ModelManager\miaoda_model_sync_app` 执行：

```powershell
python -m PyInstaller agent\ENSModelSyncAgent.spec --noconfirm --clean --distpath agent\dist
```

构建结果 `agent\dist\ENSModelSyncAgentSetup.exe` 复制到：

```powershell
E:\ENS_ModelManager\miaoda_model_sync_app\server\assets\ENSModelSyncAgentSetup.exe
```
