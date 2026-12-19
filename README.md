# AI-harness_ask

**发单入口**　[三端工具速查](AGENTS.md) · `node src/ask.mjs --help` · [运行手册](docs/operations.md)

M2 联调中。已实现本地 stdio MCP、业务项目路由、任务列表与断线对账。业务会话用 `ask_whoami()` 检查目标，指定收件端用 `ask_join()` 登记一次。三端宿主实际传递身份的情况仍需逐端验证。

让任意一个 Harness 把一项校对交给另一个，回复自动回到原项目。即使杂谈会话关闭、某个套餐中断，其他人仍能继续。第一版只做只读复核。

## 先看这三个问题

- **要人搬运吗？** 本机三个主管理会话的六个方向均已通过无控屏联调。结果直接返回发起会话的命令调用，同时存入本地信箱。离线发起人再次上线后可以取件。
- **额度用完呢？** 请求保留。指定专家就等恢复，允许替补时才改派。未确定上一轮是否已启动时先对账，避免重复花额度。
- **要开新电脑吗？** 先用本机。只有需要关机期间继续收件时才把服务迁到常开机，项目目录、登录态和执行端可以留在原机。

## 现在能运行什么

在项目根目录使用 Node 22.13+，无需安装 npm 依赖。本机验证版本 22.22.2，内置 SQLite 会给实验性提示。真实联调需要本机主管理绑定，详见[运行手册](docs/operations.md)。

    npm test
    npm run demo
    npm run doctor
    node src/ask.mjs inbox

前两项只用模拟数据。doctor 检查本机接入状态。inbox 在项目主管理会话里读取本端回复。真实信箱位于已忽略的 `.local/managers.sqlite`，演示仍使用内存。

## 去哪里接手

1. [设计与边界](docs/design.md) — 地址、适配器、断额恢复、去重与安全。
2. [调研记录](docs/research.md) — 参考实现、精确版本、实测和未决问题。
3. [第一棒任务与验收](docs/next.md) — 从本项目专用会话开始，逐步验收六条链路。

本机已启用反重力 Harness Ask Sidecar，随 App 运行。没有新增 TCP 监听。普通 CLI 不驻留。引用的 Harlink 实现及许可证见[来源记录](docs/research.md)和 [MIT 许可](third_party/harlink/LICENSE)。
