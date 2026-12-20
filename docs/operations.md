# 在本机运行主管理信箱

## MCP 工具

三端使用同一 stdio 服务，命令是本机 Node 可执行文件，参数为 `--no-warnings` 和 `src/mcp.mjs` 绝对路径。直接调试可用 `npm run --silent mcp`。服务没有网络监听。客户端加载后先用 ask_tasks 查本端最近 50 张单，无需发单。CLI 等价命令为 `node src/ask.mjs tasks`。

| 操作 | 参数 | 行为 |
|---|---|---|
| ask_whoami | 无 | 返回工作区、当前端、当前会话是否为收件人及可用目标 |
| ask_join | 无 | 登记当前会话为该项目本端收件人，重复调用不替换 |
| ask_invite | target, title | 邀请同项目指定反重力主管登记，仅支持 antigravity |
| ask_resume | id, digest | 仅经用户确认同号误报后恢复暂停单 |
| ask_ack | id | 确认已取件，保留回执 |
| ask_cancel | title | 原邀请方撤销未登记的邀请，已送达的消息无法撤回 |
| ask_recover | id, digest | 按本次状态摘要恢复确定未发送的请求 |
| ask_abandon | id, digest | 明确放弃本次未决请求，保留原有证据 |
| ask_hold | id | 原发起会话永久隔离仍未领取、已另行手动处理的反重力单 |
| ask_review | target, id, body | 提交获准的复核文本 |
| ask_feedback | id, body | 从业务会话向专用反馈会话提交脱敏故障报告 |
| ask_ping | target, id | 真实唤醒挑战 |
| ask_tasks / ask_inbox | 无 | 读最近任务或本端已完成回执 |
| ask_status / ask_audit | id | 查本地状态或核实原生证据 |
| ask_reconcile | id | 原号查证并补记，绝不重新发单 |
| ask_run | id | 继续已获授权的排队请求 |

MCP 沿用 CLI 的目标和单号规则。等待回复约 25 秒，另有启动和接口耗时。未完成时按原号对账。调用方由宿主环境或每次调用的会话元数据识别，仅限可信本机客户端。反重力已核验的一次性钩子凭条优先于共享进程继承的反重力环境变量。显式会话元数据冲突、跨宿主冲突或身份缺失时拒绝执行。DSH 本机共享 MCP 的 callTool 只传工具名和参数，可能缺少 DSH_SESSION_ID，此时在原主管理会话中调用 CLI。禁止把某个主管理的会话 ID 固定到全局配置。

注册前备份客户端配置。可参考本机使用的配置位置 Codex 的 `.codex/config.toml`、反重力的 `.gemini/config/mcp_config.json`、DSH 的 `profiles/web/cordis.patch.yml`。按客户端格式添加名为 `harness-ask` 的 stdio 服务，使用上面的命令和参数，不写入凭据。停用时仅移除该服务。反重力 Sidecar 独立管理。

日常操作见[三端工具速查](../AGENTS.md)。只检查一个目标时运行 `node src/ask.mjs doctor codex`（也可改为 dsh 或 antigravity）。发送到 Codex 时，App Server 和 queue 同用本机绑定的 codexExe。客户端升级导致路径失效时，先在能运行 Codex 的可信终端用 `(Get-Command codex.exe).Source` 核实新路径并更新绑定。未配置该字段时才使用 PATH。

## 工具故障反馈

0.6.1 的反馈默认关闭。需要启用时，在工具仓库另建一个由用户指定的 Codex 主会话，在本机配置顶层加入 `"feedback":{"threadId":"<专用 UUID>"}`，不可复用主管理或业务会话。空白专用会话仅在原生状态明确为 idle 时可首投。若返回 notLoaded，先由管理员在该会话完成一次初始化对话。MCP 重载后应有 18 个工具，业务会话用 `ask_whoami().feedback` 检查。反馈走 Codex 队列，不依赖反重力 Sidecar。发起端仍须通过原生身份核验，DSH 仍需有效的本机授权。

在原业务会话按[反馈指南](../AGENTS.md#反馈-harness-ask-自身故障)操作。禁止指定收件地址、项目或会话。反馈正文会写入本地信箱及管理员指定的专用反馈会话，发送前由发起方脱敏。工具不会自动识别敏感内容。回复仅供诊断，不表示已修复。

新反馈地址为 `codex/support`。旧版 `codex/feedback` 只沿原绑定恢复。专用反馈会话每次处理一单，不会占用主管理的执行名额。`blocked` 只说明通道有未决单，不暴露其他项目详情。由对应发起方按原号对账，不得超时解锁。排队单需原会话在通道恢复后用 `ask_run(id)` 续跑。

## 无控屏首联与升级

0.6.1 需要发起端加载新版 MCP 或使用新版 CLI，反重力端需要已安装、启用并重新加载的 Sidecar。心跳应有 protocol 4，只有 online 的旧心跳无法证明跨项目队列可用。新版 ask_whoami 的 antigravitySidecar 字段会将旧心跳标为 outdated。升级前核查所有未完成单，特别是曾通过其他路径手动处理的单。先停止旧消费者，再启用新版。沿用 0.6.0 的消费授权表。更早版本缺少授权的排队单按 legacy 处理，不自动迁移。升级后通过 ask_recover、ask_cancel 和 ask_abandon 是否均可见确认工具版本。

1. 在原发起会话调用 ask_whoami。若反重力缺席，使用用户指定的完整标题调用 ask_invite。只查询本机反重力索引，严格匹配单工作区、主会话、完整标题和真实目录。无唯一匹配则不投递。邀请不需要发起方先当收件人。
2. Sidecar 在投递前复核目标，五分钟内等候空闲。原子领取后通过 agentapi 发送固定登记邀请，不含业务单号和正文。重复调用同名 invite 查询进度。过期且未尝试投递的邀请允许重新申请。sent 表示命令成功，dispatching 或 uncertain 时需核查原生记录，不自动重发。目标可拒绝登记。经用户同意，原邀请会话可用 `cancel "<完整标题>"` 撤销未登记邀请。已登记席位不变。sent 的邀请满五分钟后可改邀其他目标，同名查询不重发。dispatching 和 uncertain 均不允许改邀或取消。
3. 目标会话在明确获准后调用 ask_join。发起方确认 targets 已有 antigravity 再提交原单。该流程不支持跨目录自动发现，也不替其他端登记。反重力宿主未运行时，先恢复宿主和 Sidecar。
4. queued 时看 reason 和 action。offline 或 outdated 需要恢复消费者，busy 会自动复查，preflight 需检查原生目录、对话历史和 agentapi，blocked 需先处理前序单。legacy 表示没有新版消费许可，核对 worker 和 workerAction。已手动处理时经用户确认后用原发起会话执行 hold。仅确认未手动提交且新版在线时才 run。reconcile 不领取 queued。
5. 消费前发现原生用户输入已包含独立的同号标识时，暂停为 paused，原发起会话按 status 的 evidence 核对次数、末次步骤和摘要。经用户确认误报后执行 `resume <id> <digest>`，历史命中变化会再次暂停。确认已手动提交则执行 hold。短单号可能误命中，建议用唯一长单号。历史检查不能杜绝人工并发提交。已领取的请求以原生完整提问、尝试令牌、回复前缀和原生步骤核验结果。received 只证明投递命令返回，done 才能取结果。必要时用 audit 核验证据。手工同号回复不能导入为工具回执。

隔离验收运行 `node --test test/first-contact.test.mjs`。真实验收须使用单独获准的测试项目、全新单号和空闲主管。关闭控屏，确认双方无预先登记或互发消息。执行邀请、目标自主登记、一次 ping、原号查单及 audit，并在原生记录核对只有一次输入。模拟测试不能替代宿主验收。

## 业务项目

CLI 对应命令为 `whoami` 和 `join`。在业务会话内用工具脚本的绝对路径调用。安装更新后重新加载 MCP 服务，工具列表应包含 ask_whoami。旧服务仍在运行时可直接用 CLI。反重力收件端需要重新加载新版 Sidecar。

反重力更新后，在 **Plugins → Installed → MCP Servers → harness-ask → ⋯ → Restart** 单独重启服务。等到 Ready 后展开工具列表。0.6.1 应有 18 个工具，包含 ask_resume 和 ask_ack。若缺少这些工具，或仍提示“仅在 AI-harness_ask 原主管理的项目终端执行”，先检查服务进程和注册脚本路径。重新打开对话不会保证重启 stdio 子进程。

反重力共享 MCP 缺少会话身份时，先在可信工具目录运行 `node src/install-agy-hook.mjs` 安装 [PreToolUse 钩子](https://antigravity.google/docs/hooks/)，并按上面的路径重启 harness-ask 加载 0.3.1 或更高版本。安装器保留已存在的用户配置，向 ~/.gemini/config/hooks.json 添加 harness-ask-identity。卸载时只移除该项。钩子会接收共享 MCP 工具调用事件，其他服务的调用直接放行。保持工具目录可信。

该钩子检查反重力主会话和工作区，在工具参数中注入一次性 askTicket。调用方始终省略这个字段。凭条绑定工具名和参数，60 秒有效，使用时原子删除。过期记录在下次访问时清理。临时库 .local/agy-tickets.sqlite 保存凭条摘要、参数摘要、会话 ID 和过期时间，不保存原文。钩子不自动批准工具调用。该机制面向同一用户下可信的本机进程。

回到原业务会话调用 `ask_whoami()`。registered 仅表示当前会话是否为收件端，false 时依然能向 targets 发单。如果仍提示宿主未传会话身份，在该会话自己的原生终端按错误提示运行绝对路径的 CLI，禁止手填会话 ID。确认项目和 targets 后再用原号查单。原先在身份检查阶段被拒的请求没有入队，此时 `unknown request` 表示当前发起会话查不到该单。

业务会话通过 Codex thread/read、反重力单工作区主会话元数据或 DSH session/list 核对真实目录。路径规范化后生成项目键，同名目录互相隔离。原工具项目仍锁定各已启用端的主管理。受信任的本机客户端中，同目录的主会话可发单，各自只查自己的任务。每端只有一个收件席位，登记冲突时停止，禁止自动改投。发单权限仍限用户批准的材料。

收件人也可以由本机管理员在桌面端按项目和完整对话名唯一定位后，用 src/routes.mjs 的 registerRecipient 核对原生工作区并登记。跨目录 DSH 仅在明确授权时使用 registerDshBridge，传入指定原生会话、原生目录和业务目录。该会话双向使用业务信箱，收件前仍核对 DSH 原生目录。其他会话没有这条映射。工具调用参数不能指定发件身份、路径或映射。

本机配置的可选 dshLaunchFiles 按指定 DSH 会话保存启动文件路径，环境变量优先。令牌只在请求时读取。撤销自动读取时删除对应路径项。不要提交 .local 目录。DSH 跨目录映射不使用工具项目的离线存档。

## 宿主与接收进程

反重力由 App 管理的 `harness-ask` Sidecar 接单。它在 App 运行期间读取本项目的 SQLite，使用官方 agentapi，未开放网络端口。它直接运行工作区中的代码，请保持该目录可信。DSH 走已运行的 Web Host，Codex 用本机 CLI 队列。无需启动第二个 DSH Host，也无需全局安装 Harlink。

`npm run doctor` 检查会话和工作区，不发起模型回合。反重力的 hosted 是当前检查进程是否处于宿主环境，sidecar.status 表示单独运行的接收进程。自己作为 Codex 发送者时 Codex 不接自己的单。DSH 缺少凭据时显示未就绪。

## 发单与回执

从项目主管理会话的工具中运行。发起端由本地进程的 CODEX_THREAD_ID、DSH_SESSION_ID 或 ANTIGRAVITY_CONVERSATION_ID 与本机绑定比对。普通终端不自动拥有主管理身份。它们是本机协作标识，均不能作为跨用户鉴权机制。

```powershell
node src/ask.mjs ping antigravity example-01
'复核这段材料里的边界条件，说明依据和未验证项。材料……' | node src/ask.mjs review antigravity example-02
node src/ask.mjs status example-02
node src/ask.mjs audit example-02
node src/ask.mjs inbox
```

目标可选 codex、antigravity、dsh。ping 会触发一次真实推理。review 从 UTF-8 标准输入读取最多 6000 个字符，只提交用户授权的非敏感文本。请勿把外部内容插进 shell 命令。可以用 `Get-Content -Raw -Encoding UTF8 <材料文件>` 管道传入。只读要求通过消息指令传达，没有给现有主管理增加强制沙箱。业务仓库的自主工具执行仍未开放。

正常情况下进程直接返回含 id、status、recipient、result 的 JSON，当前发起会话可读取。调用进程先退出时，结果不会自动唤醒发起人。反重力工作进程仍可完成落库。DSH 和 Codex 需用 reconcile 恢复采集。inbox 列出当前发起端的已完成回复，重复读取不会删除或新增条目。

## DSH 授权

使用该实例正式提供的启动链接。只在获得授权的进程中设置 `ASK_DSH_URL_FILE` 为现有启动链接文件的绝对路径，或传入短期 `ASK_DSH_TOKEN`。不要把链接、令牌、Cookie 写到仓库或命令行参数中。启动链接必须属于同一本机端口，不跟随跨站重定向。复核前由 doctor 核对绑定。Host 重启后使用新的启动链接。API 认证仅留在当前进程，不导入浏览器登录态。

### DSH 本地存档

若 Host 离线或消息已超出最近 32 条，可在本机明确选择存档模式。在本机绑定中填写 dshSessionFolder（项目会话父目录）和 dshDecoder（可信 DSH 源码中的 session-persistence-jsonl/src/zstd.ts）。该模式会载入本机的 TypeScript 模块，勿使用他人提供的脚本路径。核实文件头中的原生 ID 和工作区后，只允许 audit、reconcile 读取，不会发单或交换凭据。

```powershell
$env:ASK_DSH_ARCHIVE='1'
node --experimental-transform-types src/ask.mjs audit dsh-01
Remove-Item Env:ASK_DSH_ARCHIVE
```

## 回执和提醒

`status` 的 events 从升级后开始记录，时间为 Unix 秒。running 表示已找到原生完成证据，done 表示回执已落库。回到原会话调用 whoami，notices 最多列出 50 条未确认单号，含升级前尚未确认的完成单。读完 result 后执行 `ack <id>` 记录 acknowledged，重复确认不删除回执。仅原发起会话能查单和确认。

需要独立观察已投递请求时，在原会话的另一个终端运行 `node src/ask.mjs watch <id>`，保持该命令运行。它只对账，不发送，最多观察一小时，完成后在交互终端响铃并输出单号。终端关闭后没有系统推送，重新上线按原号 reconcile。

## 中断处理

先在原发起会话查 `status <id>`，只使用最新 digest。CLI 和 MCP 均核对发起身份、状态和尝试记录。

- 仅当 canRecover 为 true，才表示进程在获得发送许可前中断。用户确认后运行 `recover <id> <digest>`。旧进程随即失去发送权，任务回到 queued，反重力可能立即领取。旧版无阶段证据的单禁止恢复排队。
- 其余未决单先 reconcile。仅用户明确放弃、原发送进程已停止且核实目标无在途操作后，运行 `abandon <id> <digest>`。此操作释放队列，保留尝试与处置记录，不能撤销已发送的消息。禁止换号重发。之后 reconcile 可将核实过的迟到结果单独记入 lateResult，不写入完成信箱。
- hold 或 resume 未生效时 CLI 返回退出码 1。摘要失效必须重新核实，不能自动重试。


| 状态 | 操作 |
|---|---|
| queued | 已持久化。DSH、Codex 就绪后用 `node src/ask.mjs run <id>` 继续。反重力由 Sidecar 自动领取。 |
| dispatching / received / running / uncertain | 用 `node src/ask.mjs reconcile <id>` 只读查找原尝试的结果。没有证据就保持未决，阻塞同一收件端的下一单。 |
| paused | 同号待核，不自动隔离。见上方 resume 和 hold 步骤。 |
| held | 永久隔离，保留记录，不再执行。 |
| done | 直接读取 status 或 inbox。audit 重新核对原生记录和回复内容，不发送。DSH 只取最近 32 条消息，超窗需另行对账。 |

同一请求号不能改变正文或地址。等待窗口通常为 60 秒，超时或退出码 2 不代表远端未启动。退出码 1 后先查 status。禁止为绕过未决状态换号重发、删除数据库或清锁。只在绑定与原请求一致时采信结果。当前没有自动断额改派、原生消息撤回与超窗历史分页。

## 在新环境准备

以下按 Windows 和 Node.js 22.13+ 说明。仅运行 `npm run demo` 或 `npm test` 可跳过本节。真实接入按以下顺序操作。

1. 仅在需要接入的宿主打开工具仓库，核实各自主管会话。下方是全量示例。仅接反重力与 DSH 时删除 `managers.codex`、`codexExe` 和可选的 `feedback`，无需安装 Codex。未启用的宿主不填占位值。
2. 在工具仓库创建 Git 已忽略的 `.local/manager-discovery.json`。将下方示意值替换为本机实际值。`project` 保持固定，`cwd` 填工具仓库根目录，业务项目通过单独的路由登记。

```json
{
  "project": "ai-harness_ask",
  "host": "<本机 hostname>",
  "cwd": "<项目绝对路径>",
  "dshPort": 3081,
  "codexExe": "<本机 Codex CLI 绝对路径>/codex.exe",
  "agentApiExe": "<反重力安装目录>/resources/bin/language_server.exe",
  "managers": {
    "codex": {"threadId": "<UUID>"},
    "dsh": {"sessionId": "session-<UUID>"},
    "antigravity": {"conversationId": "<UUID>"}
  }
}
```

3. Windows 版直接调用 agentapi.bat 指向的可执行文件并传入参数数组。先核对已启用端的会话归属和安装路径。首次连接会将绑定固定到 .local/managers.sqlite，后续改绑会拒绝复用旧信箱。迁移前先完成对账。

4. 仅接入反重力时需要此步。`node src/ask.mjs stage-sidecar` 只生成本地清单。经用户允许，再用 `node src/install-sidecar.mjs` 安装至用户的 .gemini/config/sidecars/harness-ask 并启用。已有同名目录或设置时拒绝覆盖。安装器备份原有 config.json，其他配置保留。用反重力 Automations 页面停用 Harness Ask 即可停止自动接单。更新工作区代码后，可在空闲时停用再启用使常驻进程加载新版本。不要用旧备份覆盖其他后续设置。

5. 按 [MCP 工具](#mcp-工具)注册并重新加载服务。访问 DSH 前完成 [DSH 授权](#dsh-授权)。运行 `npm run doctor` 检查各端，核对反重力 Sidecar 心跳为 protocol 4。
6. 回到原业务会话，按[代理操作指南](../AGENTS.md#首次联系)核对身份和收件人。仅在用户授权后执行真实邀请或测试。
