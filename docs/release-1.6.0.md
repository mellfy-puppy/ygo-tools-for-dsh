# v1.6.0

## 适配 DSH 0.3.x

更新插件与预设以兼容 DeepSeek Harness 0.3.x（已在 `0.3.0-rc.4` 上验证）。

- 兼容范围：`engines.dsh` 与 `peerDependencies` 更新为 `>=0.3.0-rc.1 <0.4.0-0`，`@deepseek-ai/cordis` 更新至 `^4.2.0`，Node.js 要求与 DSH 0.3 对齐（`^24.22.3 || >=26.13.1`）。DSH 0.2.x 请继续使用 [v1.5.1](https://github.com/mellfy-puppy/ygo-tools-for-dsh/releases/tag/v1.5.1)，DSH 0.1.x 请继续使用 [v1.4.0](https://github.com/mellfy-puppy/ygo-tools-for-dsh/releases/tag/v1.4.0)。
- “游戏王模式”预设与 DSH 0.3.0-rc.4 标准模式对齐：移除 0.3 已删除的 `@deepseek-ai/dsh-tool-subagent-control/list-agents`，更新 `tool-subagent-control`（`interrupt: false`）和 `tool-subagent`（`modelSelection` / `modelDiscovery`）配置，新增 `tool-cordis` 与 `tool-document`。
- 工具取消与后台任务：取消执行时按 0.3 约定抛出 `AbortError`；开房后台监视任务在可用时同步透传 `toolCall` 关联信息。
- 集成测试与发版工作流同步迁移至 DSH 0.3 的可组合工具注册表（`@deepseek-ai/dsh-tool-registry-native`）、`ctx.tools.execute()` 批处理接口及 `SessionData` / `SessionProjections` 服务链。

## 路线校验、增量更新与联机稳定性修复

合并自 v1.5.1 以来的核心引擎与联机修复：

- **路线保存校验（`saveArtifact`）**：改为消费引擎宿主按对局代次、活跃卡组、资源版本与检查点分支记录的结构化推进证据，不再依赖未填充的会话历史，修正待决策类型识别、联机残留状态与精确卡名归属核对。
- **增量更新与缓存一致性**：保持 HTTP Range 增量下载，提交或失败回滚后刷新两处 `cards-db` 内存缓存并对 `runner` 与检查点做资源版本隔离；禁卡表按规范化表名整块替换，卡片数据与文本按层成对更新，补齐 ZIP EOCD 边界校验、`curl.exe` 超时透传、瞬态 HTTP 重试与 `patches/*.lua` 基础脚本更新。
- **YGOPro2 联机与 `duelWatcher`**：关房、重开、清理与宿主退出会等待端口、策略连接、子进程和临时目录完整释放；房间与监视任务按唯一 `roomId` 绑定并在换房、关房、重置及卸载时静默取消旧任务；内置客户端同步 `strings.conf` 与 `test-strings.conf`。
- **并发安全与对局原子性**：去除异步流程中修改全局 `process.cwd()` 与替换全局 `console` 的做法；`resetGame` 先校验目标卡组与固定起手，失败保留原局；`executeAction` 合并预动作快照与自动检查点（最多保留 32 个）并拦截引擎错误码；补齐卡组导出目录越界检查、YRP 兼容缓存隔离与常驻引擎冷启动锁。
- **DSH 接入层细节**：保留复合参数节点的 Schema 描述注解；显式 `learnDeck({action:"activate"})` 在压缩历史后也可重新注入卡组技能；长耗时更新与重置工具对齐超时预算。

## 安装包

本版本提供两个安装包，插件代码相同：

- `ygo-tools-for-dsh-1.6.0-integrated.tgz`：附带 YGOPro2 客户端（不含卡图），不需要另装 YGOPro2。
- `ygo-tools-for-dsh-1.6.0-external.tgz`：不含客户端，使用本机已安装的 YGOPro2。

```powershell
dsh plugin --profile desktop add "https://github.com/mellfy-puppy/ygo-tools-for-dsh/releases/download/v1.6.0/ygo-tools-for-dsh-1.6.0-integrated.tgz"
dsh plugin --profile desktop add "https://github.com/mellfy-puppy/ygo-tools-for-dsh/releases/download/v1.6.0/ygo-tools-for-dsh-1.6.0-external.tgz"
```

桌面版默认 profile 为 `desktop`；命令行启动的 Web 版一般为 `web`。也可以在 DSH 设置的插件页面填入上面的地址安装。

## 其他

- YGOPro2 客户端和 AI.Server 为 GPLv3，许可证在包内；插件代码仍为 0BSD。
