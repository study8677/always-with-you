<p align="center">
  <img src="assets/icon.png" width="96" alt="戴着橙色耳机的阿雾">
</p>

<h1 align="center">Always With You</h1>

<p align="center">
  <strong>看见你，陪伴你，记得你。</strong><br>
  <em>Always there, never in the way.</em>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#语音与模型">语音与模型</a> ·
  <a href="#隐私与控制">隐私与控制</a> ·
  <a href="docs/ARCHITECTURE.md">架构</a> ·
  <a href="README.en.md">English</a>
</p>

**AWY 是一个常驻桌面的 AI 伙伴。** 戴上耳机，选一个窗口，继续玩你的游戏。你说「刚才那局怎么样？」时，阿雾可以结合刚刚看到的画面接话。你忙着打团时，它会尽量保持安静。

![AWY 主页，可选择共享窗口、打开麦克风和调整主动搭话频率](docs/home.png)

## 一起玩一局

> **阿雾**　赢啦，17 比 13，打得真漂亮！<br>
> **你**　（插话）这局打得有点难。你看见刚才的比赛结果了吗？<br>
> **阿雾**　看到了，这局赢了。

这段对话来自一次[合成比赛画面的桌面回放](docs/EVALUATION.md)。阿雾先看到了结算页。被打断后，它直接用刚才确认的结果回答，少等了一次模型生成。

- **一起看。** 共享游戏、视频、网页或编辑器窗口。AWY 在本机比较画面变化，按需请视觉模型理解场景。它不会操作游戏或读取游戏内存。
- **随时插话。** 直接说话就能打断朗读。想专心一会儿，说「安静十分钟」。这期间你主动问，它仍会回答。
- **下次接着聊。** 说「记住，以后叫我小橘」，下次再问它你叫什么。已保存的偏好、约定和经历可以在「记忆」里查看或删除。

## 快速开始

**[下载 Mac 预览版 v0.3.1（DMG）](https://github.com/study8677/always-with-you/releases/download/v0.3.1/AWY-0.3.1-arm64-preview.dmg)** · [校验文件](https://github.com/study8677/always-with-you/releases/download/v0.3.1/AWY-0.3.1-arm64-preview.dmg.sha256) · [安装与录屏权限](docs/MAC.md)

适用于 Apple Silicon 芯片和 macOS 13 及以上。打开 DMG，把 AWY 拖入「应用程序」，再打开 AWY。无需安装 Node.js，首次使用需要配置模型。界面与语音为中文，Windows 尚未实机验证。

> 预览版使用临时签名，未经 Apple 公证。macOS 可能阻止首次启动，更新后可能需要重新授权。请先阅读[安装说明](docs/MAC.md)。

### 从源码运行

准备好 Git、Node.js 22.16 或更高版本和 npm。使用 API 时无需安装本地模型。

```sh
git clone https://github.com/study8677/always-with-you.git
cd always-with-you
npm ci
npm start
```

### 1. 选择连接方式

| 你已有的条件 | 在首页点「配置 API Key」后 |
| --- | --- |
| **OpenAI 或兼容服务的 API Key** | 填写 Key 和服务地址，例如 `https://api.openai.com/v1`。点「测试对话连接」，成功后点「保存连接」。 |
| **已登录的 Codex CLI** | 选「Codex 临时体验」→「使用 Codex」。可先打字体验，语音输入需另装 [Whisper 和 Silero](docs/VOICE.md)。推理在远端进行，会消耗账号额度。[接入说明](docs/CODEX.md) |

### 2. 开始陪伴

第一次可以先关掉麦克风，点「开始陪伴」→「只聊天，不看画面」，从「最近对话」打字试聊。

准备好一起看时，点「共享画面」并选择**单个窗口**。需要语音时，戴上耳机再打开麦克风。macOS 可能提示授予录屏或麦克风权限，开发版会显示为 Electron。若系统要求重启，请完全退出再打开 AWY。开发版需要重新运行 `npm start`。

> [!IMPORTANT]
> **收起窗口后，陪伴仍在继续。** 想同时停止录音、取帧和朗读，请在菜单栏或托盘选择「暂停陪伴」。说「安静一会儿」只会暂时关闭主动搭话。

## 语音与模型

在 Linux Wayland 上遇到反复弹出的共享选择器，或在 Windows 上遇到独占全屏、提权窗口无法读取时，请停止共享，改用普通窗口或只聊天。

默认共用一个 API Key。可以在「对话与视觉」「语音方式」「朗读」里为视觉、转录、实时语音和语音合成单独配置服务地址与密钥。

| 语音方式 | 工作方式 | 适合 |
| --- | --- | --- |
| 分段转录（默认） | 说完后发送语音片段，再生成并朗读回复 | 首次配置，或服务只支持音频文件 |
| 流式转录 | 边说边转文字，再交给对话模型 | 想保留自己选择的对话模型和声音 |
| 实时语音 | 同一会话接收声音与相关上下文，返回语音流 | 服务支持 Realtime WebSocket，想试直接语音对话 |

「测试对话连接」只发一条固定文字。「测试语音连接」只验证会话握手。两者都不会打开麦克风或共享你的屏幕。

<details>
<summary>查看实时语音设置与兼容性说明</summary>

![实时语音设置，包含转录模型、实时语音模型、音色和独立连接选项](docs/realtime.png)

兼容聊天接口的服务未必支持图片、转录或实时语音。若文字能用但语音没有回应，请检查对应模型权限和接口类型。系统中文声音可用于朗读，外部合成服务需支持 PCM 输出。

[模型与画面识别](docs/MODELS.md) · [语音协议与排障](docs/VOICE.md)

</details>

## 隐私与控制

| 数据 | 去向与控制 |
| --- | --- |
| 画面 | 选择器预览留在本机。开始共享后，选定来源的画面会按需发送给视觉服务。整屏共享可能包含通知和私聊，可随时停止共享。 |
| 语音 | 开麦后，检测到的语音片段可能包含背景声，按设置发送至转录或实时服务。外部朗读服务接收待朗读文字。**关闭朗读不会关麦。** |
| 对话与记忆 | 对话或实时服务接收相关场景摘要、近期对话及匹配的记忆。结束陪伴会清空本次对话和画面选择。长期记忆保存在本机，可逐条删除或停用。 |
| 密钥 | 默认只在本次运行中使用。macOS 和 Windows 勾选「用系统加密记住密钥」后才保存密文。Linux 仅支持本次使用。独立服务需填写自己的 Key。请勿把密钥贴进 Issue、截图或仓库。 |

AWY 不主动将原始截图、录音或完整对话写入文件。服务商可能按用量计费并保留已收到的数据，暂停无法撤回已发出的内容。

<details>
<summary>查看本机数据位置和记忆撤回方式</summary>

macOS 的默认数据目录是 `~/Library/Application Support/AWY/`，Windows 为 `%APPDATA%\AWY\`。其中 `memory.sqlite` 以明文保存筛选后的记忆，`settings.json` 保存偏好和可选密文，`events.log` 记录状态与耗时。

如果上一句话明确要求记住某件事，可以在两分钟内紧接着说「别记这条」。关闭记忆会停止新增和检索，已有条目仍保留。

</details>

## 开发与验证

项目采用 Electron、React、TypeScript 和 SQLite。桌面端与陪伴逻辑在同一应用内运行。

```sh
npm run check
npm run format:check
npm test
npm run test:coverage
npm run build
npm run test:desktop
npm run test:privacy
npm run test:api
npm run test:live
```

`npm run test:coverage` 与 CI 使用同一条命令，行覆盖率门槛为 85%，无需设置 `NODE_OPTIONS`。

`npm run package` 在当前平台构建应用，随后可执行 `npm run test:package`。Apple Silicon Mac 的产物是 `release/mac-arm64/AWY.app`，可用 `npm run package:mac` 生成磁盘映像。固定证书和正式公证流程见 [Mac 打包说明](docs/MAC.md)。

v0.3 通过了 79 项自动化测试。HTTP 和实时语音协议用本机模拟服务验证，另有真实 Codex 和本机模型的合成场景回放。**真实付费 API、真人游戏、耳机停声延迟和连续八小时运行尚未完成验收。** 模型可能误读画面或错过短暂事件。

[产品理念](docs/PRODUCT.md) · [系统架构](docs/ARCHITECTURE.md) · [测试方法与结果](docs/EVALUATION.md) · [开发路线](docs/ROADMAP.md) · [协作约定](AGENTS.md)
