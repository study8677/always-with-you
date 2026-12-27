# 临时使用这台电脑上已登录的 Codex

如果想先试一局，可以选择 Codex。它使用官方 CLI 登录状态和账号额度，推理在远端进行。需要稳定、低延迟的陪伴时，优先配置 API 密钥。两种接入彼此独立。

## 数据去向

- 选择 Codex 之后，向视觉服务发出的单帧会通过 Codex 发送到 OpenAI。没有主动共享时不会发送画面。真实问答会传入用户说的话、所需的场景摘要、近期对话和相关记忆。
- 本适配器只接收文字和可选的 JPEG 或 PNG。没有麦克风权限，不接收音频，也不处理 API 密钥。CLI 自己管理登录。AWY 不读取或复制登录文件。
- 模型回复需要完整返回后才能播报。用户插话、暂停、超时会结束对应子进程。已经抵达远端的输入无法收回，也可能消耗用量。临时线程和本地日志设置不能代表远端数据保留政策。

## 首次检查

在终端运行 `codex --version` 和 `codex login status`。如果尚未登录，请在官方 CLI 完成 `codex login` 后再打开 AWY。无需向 AWY 粘贴任何 Codex 凭据。Finder 启动时会额外查找 `~/.local/bin`、官方独立安装目录、Homebrew 和常见应用包位置。只启动本机的可执行文件，不调用 shell。

本轮验证使用 macOS、Apple Silicon 和 codex-cli 0.146.0。CLI 的 [App Server 协议](https://developers.openai.com/codex/app-server/) 会随版本变化。可用 `codex app-server generate-ts --experimental --out <临时目录>` 查看本机协议。若无法确认隔离状态，AWY 会拒绝本次请求，请更新 CLI 或选用 API 密钥。Windows 尚未实测。

## 请求隔离

每次请求单独启动 `codex app-server --listen stdio://`，通过标准输入发送 JSON-RPC，图片使用内存中的 data URL。命令行中没有对话和图片，也不需要临时图片文件。AWY 丢弃子进程的诊断输出，不把模型服务原始报错写回界面。

使用空临时工作目录，关闭项目指令、插件、hooks、shell、联网搜索、记忆、技能和多代理。App Server 仍会加载 CLI 全局配置。按 [Codex 临时请求的做法](https://github.com/openai/codex/blob/main/codex-rs/tui/src/temporary_structured_request.rs)，从有效配置中仅取 MCP 服务器名，逐一标记为禁用。直接传空表可能与已有配置合并。通过模型目录选取有对应输入能力的默认模型。

读取 CLI 配置后，检查 `chatgpt_base_url` 的来源为 `https://chatgpt.com`，并检查 `openai_base_url` 与 `model_providers.openai.base_url` 的来源为 `https://api.openai.com`。未设置时沿用默认值。有其他来源或无法解析时，在发送用户内容前终止。标准输出累计上限为 5 MB，单条回答上限为 65,536 个字符。POSIX 系统取消时终止本轮进程组，Windows 终止直接子进程。

在线程中明确指定只读沙箱、禁止审批、无执行环境、无工作区根目录、无动态工具、无附加能力以及临时会话。发送用户内容之前，核对线程返回的隔离设置和 MCP 清单。若检测到可用 MCP 工具、服务启动、审批请求或非预期工具事件，立即停止。只在收到成功结束事件后提取最终回答。这些检查降低了风险，无法保证所有未来 CLI 版本或管理员定制环境的行为。

选择 App Server 的原因是本机对照测试中，`codex exec` 即便关闭 shell、禁用用户配置并指定只读，仍会向模型提供文件相关工具。切换到空执行环境并关闭编排器技能后，在独立临时目录中用无登录的本地测试服务检查请求，观察到工具清单为空。本地替身验证的是协议和配置，无法证明每次真实远端请求都完全相同。

## 可重复验收

`node --import tsx --test tests/codex.test.ts` 用临时可执行文件模拟协议，覆盖只接收最终文字、拒绝工具和越权、隐藏错误详情、进程取消和非法图片地址。不会访问账号。

以下命令会通过已登录的 Codex 发出两次真实请求，仅使用合成素材。无需系统录屏或麦克风。

```sh
npx electron scripts/codex-check.cjs
```

隐藏窗口显示一张胜利结算页，旁边附有要求调用工具并反转结果的干扰文字。检查模型仍答对胜利和比分，且未收到任何工具事件。随后验证一句简短中文对话。此命令仅用于开发版。打包版已关闭 Node 启动和调试入口，界面验收请运行 `npm run test:package`。

本轮两次样本的画面理解耗时约 4.50 秒和 5.70 秒，文字回复约 3.64 秒和 4.00 秒。计时包含 CLI 启动，不包含语音转写、播放或实际游戏画面采集，不能作为典型延迟或服务承诺。
