# Always With You · AWY

**看见你，陪伴你，记得你。** 戴上耳机，选一个游戏窗口，接着玩。阿雾会在值得分享的时刻说上一句。你随时可以打断它，也可以让它只在你开口时回应。

![AWY 初版的陪伴主页](docs/home.png)

## 在已配置的 Mac 上试一局

1. 打开 `release/mac-arm64/AWY.app`。本机需保持 Ollama 运行。若提示未连接，打开 Ollama 或在终端运行 `ollama serve`，然后点「重试」。
2. 点「共享画面」，**优先选择单个游戏窗口**。第一次需要在系统设置里允许 AWY 录屏，按提示退出并重新打开。开发版的权限名可能是 Electron。
3. 戴耳机，点击「开始陪伴」，按系统提示允许麦克风。也可以直接开始，选择「只聊天，不看画面」。麦克风关闭时从「最近对话」输入文字。
4. 等它看到一幕值得分享的变化，或者直接问「刚才发生什么了？」。试着在它开口时插话。觉得打扰就把「主动搭话」改成「只听你说」。
5. 试试说「记住，以后叫我小橘」。结束后再开始，问「你还记得我叫什么吗？」。在「记忆」里可以逐条忘记，或者停用所有新记忆和检索。

陪伴时收起或关闭主窗口，语音和选定画面仍继续运行。菜单栏的猫咪图标可以重新打开、暂停、继续、结束或退出。**暂停**会停止录音、采样、回答和朗读，保留本次对话及选定来源。**结束**还会清空本次对话和画面选择。关闭喇叭只停止朗读，麦克风开关独立。锁屏或休眠时自动暂停，回来后手动继续。

## 从源码安装

需要 Node.js 22.16+、npm、[Ollama](https://ollama.com/download)、[whisper.cpp](https://github.com/ggml-org/whisper.cpp) 的 `whisper-cli` 和本地中文系统声音。这个仓库只包含源代码和界面素材。初次配置需要下载依赖与模型，默认组合日常使用不需要 API 密钥。

在 macOS 安装好 Ollama 并启动服务后，进入项目目录执行。已有 whisper-cli 时跳过 Homebrew 安装命令。

```sh
npm ci
brew install whisper-cpp
bash scripts/voice-setup.sh
ollama pull qwen3-vl:2b
ollama pull qwen2.5:1.5b
npm start
```

运行 `npm run package` 在当前平台构建解包应用。Apple Silicon Mac 的输出是 `release/mac-arm64/AWY.app`，使用本机临时签名，未做 Apple 公证。Windows 需要本机安装依赖、设置中文声音、配置 whisper-cli.exe 和语音权重，再执行构建。Windows 的窗口采集、游戏全屏及音频设备尚未实测，详见[设备和语音说明](docs/VOICE.md)。

## 设置和数据

- 默认由本机 `qwen3-vl:2b` 看图、`qwen2.5:1.5b` 聊天、Whisper 识别语音，系统中文声音负责朗读。首次加载可能较慢。系统声音听感、小模型对话和画面判断都可能不稳定。
- 选择器会在本机生成候选缩略图，分析只用选中来源。选择整屏会包含其他应用、通知和 AWY 自身，请在显示私人内容前暂停。整屏模式打开 AWY 弹窗期间暂停画面采集。
- 「设置 → 模型连接」可在陪伴结束后换用支持图片、JSON 与流式对话的兼容服务。**切到外部服务会发送所选画面、对话和相关记忆**。切换语音识别到该服务还会发送语音段。密钥仅供当次进程使用。请确认供应方的费用和数据条款，本机地址也可能转发请求。
- AWY 不主动保存原始帧、原始录音或完整对话。用户目录里的 `memory.sqlite` 以明文保存筛选后的记忆，`settings.json` 保存非密钥偏好，`events.log` 记录状态、耗时及决策原因。macOS 默认目录为 `~/Library/Application Support/AWY/`，Windows 为 `%APPDATA%\AWY\`。本地模型由 Ollama 和语音目录分别管理。
- 无法共享时检查系统录屏权限和窗口是否仍然可见，重新选源。没有声音时检查麦克风权限、默认输入设备、系统普通话语音包和喇叭开关。模型无响应时先检查 `ollama list` 与设置中的模型名，再看「运行记录」。

## 检查

```sh
npm run check
npm test
npm run test:desktop
npm run test:privacy
npm run test:companion
npm run package
npm run test:package
```

桌面测试使用临时用户目录。隐私测试使用合成设备和替身服务。完整陪伴测试要求 macOS、Tingting 声音和上述本地模型，用合成窗口及合成普通话验证识别、决策、打断和回应。测试脚本会说明实际使用原生窗口采集还是回退的测试帧。详见[验收与实测](docs/EVALUATION.md)。

[产品边界](docs/PRODUCT.md) · [系统架构](docs/ARCHITECTURE.md) · [模型与成本](docs/MODELS.md) · [语音](docs/VOICE.md) · [路线](docs/ROADMAP.md) · [开发约定](AGENTS.md)
