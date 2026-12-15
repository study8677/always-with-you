<p align="center">
  <img src="assets/icon.png" width="96" alt="Awu, a white cat wearing orange headphones">
</p>

<h1 align="center">Always With You</h1>

<p align="center"><em>Always there, never in the way.</em></p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#voice-options">Voice options</a> ·
  <a href="#privacy-and-controls">Privacy and controls</a> ·
  <a href="README.md">简体中文</a>
</p>

**AWY is a desktop AI companion that can follow a window you choose.** Put on headphones and keep playing. When you ask how the last match went, Awu can answer from the result screen you just saw together. During a busy fight, it tries to stay quiet.

![AWY home screen with controls for window sharing, microphone and conversation frequency](docs/home.png)

**[Download AWY v0.3.1 for Apple Silicon](https://github.com/study8677/always-with-you/releases/download/v0.3.1/AWY-0.3.1-arm64-preview.dmg)** · [SHA-256](https://github.com/study8677/always-with-you/releases/download/v0.3.1/AWY-0.3.1-arm64-preview.dmg.sha256) · [Mac setup (Chinese)](docs/MAC.md)

macOS 13 or later is required. Open the DMG, drag AWY into Applications and configure a model. This preview uses an ad hoc signature and has not been notarized by Apple. macOS may block the first launch or ask for screen access again after updates.

The interface, voice commands and default conversation style are in Chinese. Windows support is unverified.

## Quick start

To run from source, install Git, Node.js 22.16 or later, and npm. API mode requires no local model downloads.

```sh
git clone https://github.com/study8677/always-with-you.git
cd always-with-you
npm ci
npm start
```

Choose **配置 API Key** on the home screen.

- **API key** — Enter your key and an OpenAI-compatible base URL such as `https://api.openai.com/v1`. Select **测试对话连接** to send a short text probe, then **保存连接** to save.
- **Signed-in Codex CLI** — Select **Codex 临时体验** and then **使用 Codex**. Try typing first. Optional voice input requires local Whisper and Silero models. Codex inference runs remotely and uses your account quota. See the [Codex setup notes](docs/CODEX.md) in Chinese.

For a first conversation without sharing audio or video, switch off **麦克风**, click **开始陪伴**, choose **只聊天，不看画面**, and type in **最近对话**.

To share an experience, click **共享画面** and pick a single window. Enable the microphone when you are ready to talk. On macOS, development builds may appear as Electron in the screen recording and microphone permission prompts.

## What to try

| Say | What happens |
| --- | --- |
| 刚才那局赢了吗？ | Ask whether you won. If Awu has one recent, reliable result, it can answer without another chat request. |
| 安静十分钟 | Pause unsolicited comments for ten minutes. You can still ask questions. |
| 记住，以后叫我小橘 | Ask Awu to remember a nickname across sessions. You can review or delete it in **记忆**. |
| 别记这条 | Undo the immediately preceding explicit memory request within two minutes. |

You can interrupt Awu by speaking. It checks for scene changes before making a spontaneous comment and may let the moment pass. It does not control your game or read game memory.

## Voice options

One key covers all services by default. You can set a separate URL and key for vision, transcription, realtime voice or speech synthesis.

| In **语音方式** | How it works |
| --- | --- |
| 分段转录 | Transcribes a completed utterance, then generates and reads the reply. This is the default. |
| 流式转录 | Streams speech for transcription while retaining your choice of chat model and narrator. |
| 实时语音 | Sends voice and relevant context to a realtime model and streams audio back. Requires a compatible WebSocket endpoint. |

<details>
<summary>Realtime settings and connection tests</summary>

![Realtime voice settings](docs/realtime.png)

The voice connection test checks the session handshake without sending audio. A successful text probe does not establish support for vision, transcription or realtime audio. For spoken replies, use a system Chinese voice or a compatible PCM speech service.

</details>

## Privacy and controls

> [!IMPORTANT]
> **Hiding the window keeps the session running.** Use **暂停陪伴** in the menu bar or system tray to stop microphone capture, screen sampling and playback. Quiet mode only suppresses unsolicited comments.

- Window previews stay on your computer. Selected frames go to the configured vision service as needed. Sharing a whole display can include private messages and notifications.
- Detected speech may include background sounds. Your selected transcription or realtime service receives audio. Chat or realtime providers receive relevant screen summaries, recent dialogue and selected memories. External speech synthesis receives the words to read aloud.
- AWY does not intentionally save raw recordings, screenshots or full transcripts. Ending a session clears its dialogue and screen selection. Selected memories remain in a plaintext SQLite database until deleted. Disabling memory stops new writes and retrieval.
- Keys stay in memory unless you opt in to OS-backed encrypted storage. Keep keys and personal content out of issues and screenshots. Provider fees and retention policies apply to data already sent.

Local data lives under `~/Library/Application Support/AWY/` on macOS or `%APPDATA%\AWY\` on Windows. The directory contains `memory.sqlite`, `settings.json` and `events.log`.

## Development

AWY uses Electron, React, TypeScript and SQLite.

```sh
npm run check
npm test
npm run test:desktop
npm run test:privacy
npm run test:api
npm run test:live
```

Run `npm run package` to build for the current platform and `npm run test:package` to exercise the result. On Apple Silicon, the output is `release/mac-arm64/AWY.app`. Use `npm run package:mac` for the preview DMG. See [signing and notarization](docs/MAC.md) for distribution builds.

Version 0.3 passed 79 automated tests. HTTP and realtime protocol tests use local fixtures. Separate synthetic scenarios exercise actual Codex and local models. Paid API performance, human gameplay, acoustic interruption latency and eight-hour sessions remain unverified.

Further documentation in Chinese · [Product](docs/PRODUCT.md) · [Architecture](docs/ARCHITECTURE.md) · [Evaluation](docs/EVALUATION.md) · [Roadmap](docs/ROADMAP.md)
