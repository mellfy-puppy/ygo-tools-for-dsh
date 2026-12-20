# Changelog

## 1.6.0 — 2026-12-20

### 适配 DSH 0.3.x

适配 DeepSeek Harness 0.3.x（已在 `0.3.0-rc.4` 上验证）。DSH 0.2.x 请继续使用 1.5.1，DSH 0.1.x 请继续使用 1.4.0。

- 兼容范围：在 `engines.dsh` 与 `peerDependencies` 中声明 `>=0.3.0-rc.1 <0.4.0-0`，`@deepseek-ai/cordis` 更新至 `^4.2.0`，Node.js 版本要求对齐为 `^24.22.3 || >=26.13.1`。
- 游戏王模式预设按 DSH 0.3.0-rc.4 标准组合对齐：移除 0.3 已删除的 `@deepseek-ai/dsh-tool-subagent-control/list-agents`，更新 `tool-subagent-control`（`interrupt: false`）与 `tool-subagent`（`modelSelection`、`modelDiscovery`）配置，补充 `tool-cordis` 与 `tool-document`。
- 工具取消与后台任务：取消执行时按 0.3 约定抛出 `AbortError`；开房后台监视任务在可用时同步透传 `toolCall` 关联信息。
- 测试与发版流水线：集成测试迁移至 0.3 的 `@deepseek-ai/dsh-tool-registry-native`、`ctx.tools.execute()` 批处理入参及 `SessionData` / `SessionProjections` 服务链，同步更新兼容范围与预设解析测试。

### 修复：路线校验、增量更新与联机稳定性

- **路线保存校验 (`saveArtifact` / `route-validation.js`)**：改成读取引擎宿主按对局代次、活跃卡组、资源版本与检查点分支记录的结构化推进证据，不再依赖 DSH 未填充的 `conversationHistory`；修正函数构造器名导致无法识别 `SelectIdleCmd` 豁免、联机残留 `currentDecision`、`is_error: true` 结果误判成功，以及同名卡/衍生物/对手卡/迁移卡导致的误报。
- **增量更新与缓存失效**：保持 HTTP Range 增量下载架构，移除 `?refresh=` ESM 缓存泄漏写法，并在数据提交或失败回滚后关闭两处内存卡库缓存；为对局 `runner` 与检查点标记资源版本（正在进行的对局继续使用启动时资源，下一次 `resetGame` 或开房切换新库）。禁卡表改为按规范化表名整块替换并保持一致的默认表选择；卡片数据与文本改为按层成对更新并安全处理升级/部分损坏行；补齐 `RemoteZip` EOCD/中央目录边界校验、瞬态 HTTP（`408/429/502/503/504`）退避重试、Windows `curl.exe` 超时透传及 `patches/*.lua` 基础脚本更新，并用唯一临时文件名与写前回滚避免半提交。同步清理 `card-data-updater.js` 中旧整包安装路径的无用私有代码。
- **YGOPro2 联机开房与 `duelWatcher`**：使 `YGOPro2DuelRunner` 的 `dispose()`/`destroyDuel()` 可重入等待端口、策略连接、子进程退出和临时目录清理；开房、重开、关房、清理与宿主退出会先等待旧房间释放；修复等待报错返 `ok: true`、吞 `spawn` 报错及关房后状态残留问题，并同步客户端所需的 `strings.conf` 与 `test-strings.conf`。房间与 `duelWatcher` 绑定唯一 `roomId`，单会话仅保留一个监视任务并在换房、关房、重置与插件卸载时静默取消旧任务。
- **并发安全性与对局原子性**：去掉异步过程修改全局 `process.cwd()` 与替换全局 `console` 的写法，合并同会话并发首次创建；`resetGame` 改为先整体校验目标卡组与固定起手再切换对局，失败时保留原有对局；`executeAction` 合并预动作快照与自动检查点（先校验合法动作，再只取一次快照，最多保留 32 个自动点并阻止跨对局/跨资源版本误还原），并拦截引擎 `MSG_RETRY`/`STATUS_END` 等失败返回；`exportSessionDeck` 增加配置目录范围校验。
- **DSH 插件与客户端适配**：`convertNode` 保留 `object`/`array`/`oneOf` 参数节点的说明注解；为长耗时更新/对局等待工具对齐超时预算；显式 `learnDeck({action:"activate"})` 在压缩历史后也可重新注入卡组攻略并限制会话映射大小；优化 Windows YGOPro2 客户端探测与常驻宿主冷启动锁/日志；YRP 兼容脚本缓存按源包内容隔离；补充并重构增量更新、路线校验、重置检查点、并发安全、常驻启动与联机生命周期测试，清理重复的 `skill/references/references`、空 `skill/backend/backend` 目录及过期说明。

## 1.5.1 — 2026-10-24

### 修复：效果编号标错

- 卡库里没有效果提示文本的卡，插件按顺序把引擎效果序号对应到卡面①②，并先筛掉文本中没有“发动 / 才能 / 场合 / 时”等词的效果。魔法卡①常被筛掉，序号整体前移，例如手卡「流星辉巧群」的①被标成②并附上墓地效果文本，模型因此不发动①。
- 现在结合卡片当前区域对应，卡面写明在其他区域发动的效果不再参与；仍不能确定时显示引擎提示文本或“不要按序号猜测”。全卡库核对 4493 个情形，区域不符从 72 处降到 0。

### 其他

- `observeDuel` 状态新增 `monsterDetails`：场上怪兽的区域、表示形式、当前攻守与原本攻守（embedded 后端）。对方里侧怪兽不显示攻守。
- 修正 `QUERY_POSITION` 解析：只取最高字节作为表示形式。
- 测试：新增效果标签与怪兽攻守的测试。
## 1.5.0 — 2026-10-17

### 适配 DSH 0.2.x

适配 DeepSeek Harness 0.2.x（已在 0.2.1-rc.1 和 0.2.1-rc.2 桌面版上验证）。工具、卡库和对局功能与 1.4.0 相同。

- 兼容范围：`peerDependencies` 改为 `>=0.2.1-rc.1 <0.3.0`。0.2 会拒绝 1.4.0 声明的 `<0.2.0`；DSH 0.1.x 请继续使用 1.4.0。
- 游戏王模式预设按 0.2.1 标准组合对齐：新增 `time-context`、`tool-schedule`，以及默认关闭的 `tool-plugin-market`；移除 0.2 标准组合已不再配置的子代理 `backgroundMode`、codex / claude-code 子代理和 ralph；工作目录改由 DSH 自带的工作目录插件提供，删去 persona 里的 `{{cwd}}` 后缀；plan mode 提示与 0.2.1 一致。
- 开房后的后台等待任务：`owner` 改为会话 id。0.2 用会话 id 查找对应的 Agent，原来传的是 Agent id。
- 测试：新增预设插件在当前 DSH 中都能解析的检查，以及兼容范围、后台任务 owner 的测试。

## 1.4.0 — 2026-10-09

### 修复：连接怪兽的箭头与指向格子

- 箭头读取：引擎 `QUERY_LINK` 先返回连接值、再返回箭头，旧代码把连接值当作箭头。例如交织绵羊（LINK-2，箭头左下/右下）被显示为“箭头下”。
- 指向格子：额外怪兽区箭头的对应格子原先整体偏移一格，例如额外怪兽区 5 的左下误指向主怪兽区 1，正确应为主怪兽区 0。现在按 ocgcore `card::get_linked_zone` 计算，并补全额外怪兽区指向对方主怪兽区、主怪兽区 0/4 斜上指向额外怪兽区的情况，双方的连接怪兽都会计算指向格子。

### 新增：在 YGOPro2 里和模型对局

- `manageYgoPro2` 增加 `host` / `wait` / `chat` / `close`。DSH 在本机开房，模型控制的 WindBot 入座，用户用 YGOPro2 客户端进房即可对局；等待真人操作期间工具不会超时报错，游戏内聊天双向转发。默认只监听 `127.0.0.1`，开放到局域网需显式指定 `bindAddress:"0.0.0.0"`，房间不设密码。
- 内置服务端：插件自带 AI.Server（`skill/resources/ygopro2-bridge/server`，GPLv3），开房时用插件自己的卡库和脚本组装服务端目录，不读取用户的 YGOPro2 安装；卡库刷新后，下一次开房自动使用新数据。
- 自动进房：开房后自动打开 YGOPro2 并加入房间（`launchClient`，默认开启）。按完整路径判断客户端是否已在运行，不会把自带客户端和本机另装的 YGOPro2 混淆。
- 开局自动接续：开房时登记一个 DSH 后台任务，用户在 YGOPro2 里开始对局后任务结束并唤醒会话，不需要再在 DSH 里说“开始”。
- 单选项自动应答：只有一个合法选项的决策（如只有“不连锁”的连锁窗口、唯一可选的卡）由插件直接应答，返回结果的 `autoResolved` 列出自动处理的项目；有两个及以上选项时仍交给模型。连续自动应答超过 200 次时交还模型，防止死循环。内置规则引擎的推演不受影响。
- 两种发布包：`integrated` 内含 YGOPro2 客户端（YGOProUnity_V2，GPLv3，不含卡图），开房优先用自带客户端并同步插件卡库，不搜索本机 YGOPro2；`external` 只含插件，沿用本机 YGOPro2。打包脚本为 `scripts/build-release.mjs`。
- WindBot 外部策略客户端：后台线程读取策略连接，支持模型聊天、无限等待（`AgentTimeoutMs=0`）、完整对局（`FullDuel=true`）、固定先后手（`TurnOrder`）和预发布卡库（`ExtraDbPaths`），并修正先后手互换后聊天发送者的识别。

### 修复：卡库刷新

- 基础脚本（`constant.lua` / `utility.lua` / `procedure.lua` 等）现在每次都与来源比对并更新，卡片脚本仍只补缺失。此前只补缺失，导致新卡脚本引用的 `FusionSpell`、`CATEGORY_DECK_SPSUMMON` 等定义不存在。
- 随包卡库已更新到 2026-10-08 的官方数据。

## 1.3.0 — 2026-10-06

本版本主要适配 DeepSeek Harness (DSH) `0.1.7-rc.2` 运行时体系，将“游戏王模式”迁移至新版 bundle 预设架构，并新增基于 YRP 决斗录像的卡组操作提取与上下文技能（Skill）固化机制。

---

## 核心更新

### 1. 游戏王模式预设重构与 Bundle 架构迁移
- **Bundle 预设分发**：预设注册机制迁移至 DSH 推荐的 bundle 体系并随插件包内置分发，废弃原有基于 `.agent-presets/ygoai` 的文件注册路径。
- **基线能力集成**：安装插件后，Web 界面在新建会话时即可直接选用“游戏王模式”。该模式在 DSH 0.1.7-rc.2 标准能力基线上，叠加注入专属游戏王工具链。

### 2. 卡组录像学习与 Skill 上下文动态注入（`learnDeck`）
工具集总数由 14 项扩充至 15 项，新增 `learnDeck` 工具，为模型引入自动化卡组经验归纳与复用能力：
- **操作提取与策略复盘**：从 YRP 决斗录像中提取可见操作流，由模型结合对局复盘提炼策略要点（`strategyNotes`），并持久化为与卡组强绑定的 Markdown Skill 文件。
- **系统边界与定位**：本方案属于“外部持久化 Skill 存储与动态会话上下文检索注入”，不改动模型底层权重；录像提取的操作与模型总结提供策略指导，实际对局仍以运行时生成的合法动作集为准进行动态核验。若录像解析中断或不完整，系统将明确标注为仅覆盖前缀操作。
- **卡组指纹与精准匹配**：卡组指纹覆盖主卡组（Main）、额外卡组（Extra）与副卡组（Side），采用多重集比对（忽略构筑排列顺序，严格保留同名卡数量）。卡表调整将自动切断旧 Skill 匹配；当 YRP 录像未包含副卡组数据时，支持降级绑定主卡组与额外卡组完全一致的当前会话卡组。
- **全生命周期管理**：`learnDeck` 提供学习（`learn`）、检索（`list`）、查看（`get`）、激活（`activate`）及删除（`delete`）五项核心操作，策略复盘支持二次更新保存；覆盖存量记录与物理删除必须显式传入对应参数。


[完整更新说明](./docs/release-1.3.0.md)

## 1.2.0 — 2026-08-21

- 项目更名为 **YGO Tools for DSH**。
- 包名改为 `ygo-tools-for-dsh`，DSH 挂载 ID 统一为 `ygo-tools`。
- 发布目录、安装包文件名和 GitHub Release 资源名称统一为 `ygo-tools-for-dsh`。

## 1.1.2 — 2026-08-20

- 放宽 DSH peer 兼容范围至 `>=0.1.0-rc.6 <0.2.0`，兼容 rc7/rc8 的预发布版本。
- 保持 14 个聚合工具和多效果卡编号映射修复不变。

## 1.1.1 — 2026-08-19

- 修复多效果卡的 `Stringid` 与卡面①②③编号错位：不再把引擎序号直接当作卡面效果序号。
- 发动/连锁动作现在携带明确的卡面效果引用或引擎效果标识；无法唯一映射时保留完整卡牌原文，不显示空效果或猜测编号。
- 新增真刀竹光、守护者之力、太阳神之翼神龙-不死鸟等多效果卡的通用回归校验。

## 1.1.0 — 2026-08-19

- 将模型可见工具收敛为 14 个功能域工具，降低 DeepSeek 上游的工具数量与 schema 负担。
- 卡组、数据源、YGOPro2、观察、检查点、录像、Combo、导出和引擎管理通过显式 `action` 参数聚合；底层规则能力保持不变。
- 固定起手合并进 `resetGame.fixedOpening`，录像解析与上下文构建可由 `analyzeReplay({action:"analyze"})` 一次完成。
- 删除旧公开工具名称的技能指引和发行说明，DSH 仅注册新的 14-tool schema。

## 1.0.2 — 2026-08-16

- 修复通用多卡选择标签：枚举式 `SelectCard` 选择现在在标签中按响应顺序列出每个候选序号与卡名，不再把全部组合显示为相同的“选择 N 张卡片”。
- 同名卡通过候选序号保持可区分；超大选择集继续使用原有 factorized 分页提交机制，避免组合爆炸。
- 新增 6 个候选选 2 张的 30 组合回归测试，并验证模型可见的合法动作输出中全部标签唯一。

## 1.0.1 — 2026-08-14

- 修复卡库更新的跨盘 EXDEV：数据根目录（cache/replays/routes/decks）默认改为 `$DSH_HOME/ygoai`，确保与插件资源目录同盘，更新器可以完成原子 rename。
- 导出 `resolvePluginConfig` 便于集成测试。

## 1.0.0 — 2026-08-14

首个 DeepSeek Harness 发布版。

- 内嵌完整 YGOagentskill v1.0.0（backend、runtime、resources、vendor、references、integrations、tests、examples）。
- DSH 插件 `ygoai`：注册完整模型工具集与 `ygoagentskill` skill（带 references 资源基目录）。
- 热拔插引擎：薄客户端 + detached 引擎主机进程（127.0.0.1:19981），按需启动、显式主机停机、崩溃后自动重启。
- 会话按 DSH agent id 隔离（`dsh-<agentId>`），跨插件重载与 DSH 重启保留（引擎进程存活期内）。
- 输入 schema 从后端 JSON Schema 转换为 DSH 参数 DSL，权威校验仍在引擎主机。
- 输出目录（cache/replays/routes/decks）默认落在 `~/.dsh/ygoai`，全部可通过配置或环境变量覆盖。
