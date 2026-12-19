# 实现调研与证据

## M2 首轮验证

stdio 服务参考同一版 Harlink 的 src/mcp.ts 与 src/identity.ts。独立 MCP 客户端通过 tools/call 调用 ask_ping，反重力主管理在步骤 77、78 收发 mcp-agy-01。重放与查单均返回 a712855d，audit 核对原生记录通过。三端均已注册，未强制重启，尚未验证三端各自的工具菜单与会话身份。

隔离试验 `node src/smoke-queue.mjs --disconnect` 首次运行会触发初始化和一次真实挑战。独立发送进程在 codex queue 成功返回后以 73 退出，SQLite 保留 dispatching。另一进程只观察原生回合，恢复到 done，c5a8dc05 对应 50cd8a5c。首次复查因 thread/resume 遇到 active writer，改为 thread/read 后两组试验均确认只有两轮。该试验验证队列受理后的进程退出，不代表所有网络断线和断额情形。

## 2026-12-20 主管理补测

以下四条均已通过 audit 原生记录核验。cross-03 是已通过方向的复测。反重力 → DSH 首次预检因缺少凭据停止，未发单。后续 agy-dsh-01 已完成，DSH 第 9 轮输入事件 361、输出事件 364 通过离线存档核验。反重力原会话第 76 步的最终回复含相同请求号和正确答案。

| 请求 | 方向 | 挑战 | 回复 |
|---|---|---|---|
| agy-dsh-01 | 反重力 → DSH | d1dcb35b | b53bcd1d |
| cross-02 | DSH → Codex | 03acfcf1 | 1fcfca30 |
| agy-codex-01 | 反重力 → Codex | d51d3799 | 9973d15d |
| cross-03 | DSH → 反重力 | 307e3c7d | d7c3e703 |

## 2026-12-20 Windows 原生联调

已拉取 [Harlink fd61df1](https://github.com/stilldash/harlink/tree/fd61df140ac98f9b43bdc93812b753e080da5d4c)，对照 extension/agy-sidecar.mjs、src/adapters/agy.ts、codex.ts 与 src/install.ts 实现。保留 [MIT 声明](../third_party/harlink/LICENSE)。本机采用 SQLite 交接与精确绑定，省去 Unix socket、ps、lsof 和全局安装。未安装 Harlink 的 MCP、技能或其他客户端配置。

| 请求 | 本机证据 | 已核对结果 |
|---|---|---|
| agy-01 | 反重力步骤 6 → 7 | 倒序正确，已完成请求重放命中原记录 |
| review-01 | 反重力步骤 8 → 9 | 中文复核回到 Codex，289 字符 |
| dsh-01 | DSH 第 4 轮，事件 115 → 118 | 倒序正确，重放命中原记录 |
| review-02 | DSH 第 5 轮，事件 125 → 127 | 中文复核回到 Codex，281 字符 |
| cross-01 | DSH 第 6 轮调用本地 ping，反重力步骤 10 → 11，DSH 事件 144 | 原发起会话返回相同结果 |

以上五单均另用 audit 从原生记录比对通过。反重力 App 已启用本项目 Sidecar，它在宿主环境中通过 agentapi 投递，通过只读索引核对工作区和空闲状态，再按原输入与步骤读取 transcript.jsonl。未安装 Stop Hook。DSH 按授权在联调进程内交换 API Cookie，以 session/page 读取终态事件，未改 DSH 配置。dsh-01 和 review-02 还通过 DSH 原生多帧 Zstd 存档再次核验，过程中不依赖 Web Host 认证。

隔离 Codex 接收端保持已加载，独立进程执行 codex queue。queue-01 和初始化共两个回合，重开后仍为两个。这个测试没有向正在执行任务的 Codex 主管理发单，也不证明卸载后的桌面线程可被唤醒。

## 2026-12-20 无控屏路径复核

先复用 [Harlink](https://github.com/stilldash/harlink) 的原生唤醒思路和 [测试矩阵](https://github.com/stilldash/harlink#readme)。它在 macOS 验证过 Codex 和反重力，未列 DSH。安装会改多个 Harness 配置，本轮未安装。保留本项目的请求号、项目隔离、持久化与对账。

| 端 | 已有入口 | 本机证据和下一个验收点 |
|---|---|---|
| DSH Web | [连接契约](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/connection/README.md) 与 [调用示例](https://github.com/deepseek-ai/deepseek-harness/discussions/10956) | 用宿主提供的启动链接在本机交换独立 API Cookie，手动处理 /connect 的 302，interactions=none，凭据只留在内存。先只读 session/list，唯一匹配工作区和 ID 后再考虑 session/prompt。使用 queue，按 requestId、回合和结果对账。accepted 只证明入队。 |
| 反重力 App | [Sidecar](https://antigravity.google/docs/sidecars/) 运行 agentapi send-message，结合 [Stop Hook](https://antigravity.google/docs/hooks/) 的 conversationId、transcriptPath、fullyIdle 和 terminationReason | 本机 agentapi 有 get-conversation-metadata 和 send-message。普通进程缺 ANTIGRAVITY_LS_ADDRESS。先在官方宿主环境验证能否读到指定主管理元数据，再测跨项目范围及能否真实唤醒。不能把新建专用项目当作原会话。 |
| Codex | [codex queue](https://developers.openai.com/codex/cli/reference/#codex-queue) 按 UUID 投递，保留 App Server 查验 | 本机支持该命令。daemon version 连接控制套接字报 10050，尚未证实共享服务可用。--resume 失败仍可退出成功，勿据此再次投递。 |

本机 DSH 源码 session-controller/src/index.ts 的 list 参数名为 _request，prompt 为 request。对照本机版本验证线上格式。现有 dialog-link 已实现同宿主 ask 和 reply，不能默认外部进程可直接调用。若要减少接口适配，优先让 DSH 从宿主内调用项目工具。

本次用原有两单复验，未新发推理。本机只读脚本位于被忽略的 .local/check.mjs，依赖本机绑定和 DSH 源码。反重力 transcript.jsonl 的第 4、5 步对应 ASK-A71 和正确回答。DSH 复用其 session-persistence-jsonl 的 scanZstdFrames 读取拼接帧，ASK-D72 对应 seq 101、106，第 3 轮在 108 结束。seq 102 的 user/message 来自 time-context。正式回收须按身份、请求、回合与结束原因核验，日志仅供对账。此次验证未覆盖自动投递或回推。

反重力接入以[当前条款第 6 条](https://antigravity.google/terms)和[官方 FAQ](https://antigravity.google/docs/faq/)为准。通过受支持的接口调用原版 Harness，凭据留在宿主内，不转接底层推理服务。

## 2026-12-20 Codex 向两个主管理发单

先测程序入口，再控屏点击。以本地绑定核对项目与原会话，要求只回复单号和四位数字的倒序。两端均从第 2 轮进入第 3 轮。

| 目标 | 程序入口 | 原会话点击发送 | 界面读回 |
|---|---|---|---|
| 反重力 | agy 会话列表为空，按桌面 ID 调用 --conversation 返回 trajectory not found，num_turns 为 0 | ASK-A71，5732 | ASK-A71 2375 |
| DSH | 本机 session/list 返回 HTTP 401，未调用 prompt | ASK-D72，8641 | ASK-D72 1468 |

反重力窗口的会话地址与桌面索引一致。DSH 会话面板编号与项目会话目录一致。此次由 Codex 读取界面，尚未验证信箱自动回传。控屏时点击后可能短暂保留原输入内容，应等待轮次与回复更新，禁止据此立即补点。

## Codex

### 2026-12-20 隔离会话实测

按顺序运行以下命令。新编号的前两条各消耗一次真实推理，第三条只读核验。仅用于本机隔离测试，发送地址 dsh/mock 为模拟。保留 .local 下的信箱，删除它会丢失去重依据。

    node src/smoke-codex.mjs wake-03
    node src/smoke-codex.mjs wake-03 --resume
    node src/smoke-codex.mjs wake-03 --resume

三个独立进程的 turn/start 调用次数分别为 1、1、0，原生回合总数为 1、2、2。第二次经 thread/resume → turn/start → turn/completed，挑战 9fc9d9ee，回复 ACK wake-03.resume ee9d9cf9。按 threadId 和 turnId 回读核对，未见工具调用。仅证明已完成请求重放，不覆盖投递中途崩溃。

空会话在首轮前恢复报 no rollout found。早期强制结束进程后，wake-02.resume 两次在恢复阶段报 active writer，未发出 turn/start，保留 uncertain，不强制解锁。后续改为完成后 thread/unsubscribe 并关闭标准输入，重放仅 thread/read。新测试成功，旧锁成因仍未确定。

[App Server 文档](https://developers.openai.com/codex/app-server/) · [协议源码说明](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)

本机 codex-cli 0.179.0-alpha.5.1。运行 codex app-server generate-json-schema 导出并核对 v2 的 ThreadResumeParams、TurnStartParams、TurnCompletedNotification、GetAccountRateLimitsResponse。类型存在不保证每个账户都有额度时间。优先用 stdio，避免模拟桌面按键。

本机实际探测流程为 initialize → initialized → thread/read(includeTurns=false)。隔离环境因无用户主目录失败，用桌面用户环境重试得到 matched=true、cwd=G:\AI\AI-harness_ask、status=notLoaded。说明可按 ID 找到持久化会话。尚未证明与正在运行的桌面窗口同步。不同服务进程所见 notLoaded 不能当作桌面空闲证据。

## Antigravity

[官方无界面执行](https://antigravity.google/docs/cli/headless/) · [指定会话恢复](https://antigravity.google/docs/cli/commands/resume/)

先检查 agy --help，验证 -p、结构化输出、conversation_id、--conversation 和超时。当前沙箱 PATH 未发现 agy。CLI 会话与已有 IDE 会话能否互通未知。若不互通，明确注册独立 CLI 复核席位，不能假称已通知 IDE 主维护者。

## HCOM

已浅克隆 [47e6d9f](https://github.com/aannoo/hcom/tree/47e6d9f94618e695f2e6125c2fe1553149dd62eb)，MIT。查看 src/delivery.rs、src/delivery/antigravity.rs、src/hooks/codex.rs。终端层注入简短提示，钩子交付正文，游标推进才表明消费。借鉴唤醒与内容分离。对受管 CLI 可作为兼容方案，暂不引入 PTY 注入、自动安装钩子或跨机 MQTT。

## 本地 DSH

G:\AI\dsh-agent-link，HEAD 9d58de848ce8043fa72d726f2a5846104da35de5。lib/target.js 支持精确 ID 与唯一标题片段，lib/protocol.js 定义 fallback。生产适配仅用精确 ID、fallback=none，并核对 deliveredTo。lib/service.js 在 store.accept 后对重复消息直接返回 deduped，后面才有 dispatchTarget。丢失首个 HTTP 响应后再次收到去重成功，不能据此认定已唤醒。需独立核对 woke、具体收件人和业务结果。沿用原插件，不改 DSH 源码。

## 候选淘汰

[MCP Agent Mail Rust 授权文件](https://github.com/Dicklesworthstone/mcp_agent_mail_rust/blob/71b9cdbbdc6f2135a1ed17f9797a90a14b534330/LICENSE) 含 OpenAI/Anthropic 附加限制。初筛后排除，不复制、分发或依赖该项目。参考仓库均未放入交付目录。
