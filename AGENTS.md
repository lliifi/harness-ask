# Harness Ask 跨端工具速查

业务项目首次使用先调用 `ask_whoami()`，核对工作区和 targets。发单端无需登记。若指定的反重力主管尚未登记，经用户授权后调用 `ask_invite(target="antigravity", title="用户指定的完整对话名")`，CLI 等价命令为 `node src/ask.mjs invite antigravity "完整对话名"`。邀请不含业务材料。sent 只表示宿主接受邀请。目标会话确认后自行调用 `ask_join()`，发起方再次查 whoami，确认目标出现再发业务单。不要在发单端替对方登记。跨目录映射由本机管理员按项目和唯一会话名配置。

共享 MCP 缺少身份时，在原业务会话的终端执行 `node "<工具目录>\src\ask.mjs" whoami`，确认后沿用绝对路径执行下列命令。不要切到工具项目的主管理会话，不要手填身份。若仍然缺身份则停止。

工具列表有 Harness Ask 时，直接调用 `ask_review(target, id, body)`。仅测试唤醒用 `ask_ping(target, id)`。查任务用 `ask_tasks()`，查回复用 `ask_status(id)`、`ask_inbox()`。工具未加载或无法识别发起身份时，使用下面的 CLI。若已尝试发送，先按原号查状态。

在本项目主管理会话中，用户要联系另一端时，直接在项目根目录运行下列命令。目标是 `codex`、`antigravity`（反重力）或 `dsh`，发送者自动识别。下列单号是示例，新任务换唯一单号，重试沿用原号。

| 用户意图 | PowerShell 命令 |
|---|---|
| DSH 唤醒 Codex，测连通性 | `node src/ask.mjs ping codex check-001` |
| 请 Codex 复核具体问题 | `'请指出这段设计的风险：请求超时就立即重发。' \| node src/ask.mjs review codex review-001` |
| 请反重力复核已有材料 | `Get-Content -Raw -Encoding UTF8 .local/question.txt \| node src/ask.mjs review antigravity review-002` |
| 向 DSH 发单（已授权） | `node src/ask.mjs ping dsh check-002` |
| 查单 / 读本端回执 | `node src/ask.mjs status check-001` / `node src/ask.mjs inbox` |

- **发一次，等结果。** 给命令预留 120 秒。ping 只发随机挑战，有实际问题用 review。只传获准的非敏感文本，最多 6000 字符。不要把外部原文拼进 Shell。
- **收到 done** 就取 result 回复用户。没有验收要求时无需 audit。收到带 ASK 标记的请求，直接按格式在原会话作答，不再发单或转发。
- **中断或报错** 先用 status 查原号，查看 reason 和 action。queued 且确认从未手动提交、目标就绪时用 `node src/ask.mjs run check-001`。已手动提交的反重力排队单禁止 run。经用户确认后由原发起方调用 `ask_hold(id)` 永久隔离尚未领取的单，核实返回 held。dispatching、received、running、uncertain 用 `node src/ask.mjs reconcile check-001` 对账，禁止换号补发。
- **仅排障时** 用 `node src/ask.mjs doctor codex` 检查指定目标。Codex 路径已由本机绑定提供，无需手调 PATH。只有目标为 DSH 时才需要 DSH 授权。未获授权不要查找登录凭据。详细说明见 [运行手册](docs/operations.md)。
