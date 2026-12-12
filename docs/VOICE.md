# 语音陪伴

## 初次启用

戴耳机，选系统默认输入设备。点击开始陪伴并开启麦克风后才采集声音。Mac 首次使用需要在系统设置的「隐私与安全性 → 麦克风」中允许 AWY，开发版程序名可能显示为 Electron。切换到耳机后如未生效，请重新打开麦克风。

本地识别使用 [whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp/tree/master/examples/cli)。若这台电脑缺少识别程序或模型，在项目根目录运行以下命令。

```sh
# macOS 已安装 Homebrew 时，第一行只需执行一次
brew install whisper-cpp
bash scripts/voice-setup.sh
```

脚本下载并校验 [Whisper small 多语言量化权重](https://huggingface.co/ggerganov/whisper.cpp/tree/main) 和 [Silero VAD](https://huggingface.co/ggml-org/whisper-vad/tree/main) 两个文件，分别为 `ggml-small-q5_1.bin` 与 `ggml-silero-v6.2.0.bin`，总计约 191 MB。已有同名文件会先核对 SHA-256。两份权重都放在以下目录。

- macOS 使用 `~/Library/Application Support/AWY/models/`。
- Windows 使用 `%APPDATA%\AWY\models\`。将 `whisper-cli.exe` 及依赖加入 PATH，可在 Git Bash 中执行脚本，也可手动下载权重。Windows 路径尚待实机验证。
- 也可在启动进程前设置 `AWY_WHISPER_CLI`、`AWY_WHISPER_MODEL` 和 `AWY_WHISPER_VAD`，分别指向可执行文件、多语言权重和 Silero 权重的绝对路径。不要选择以 `.en` 命名的纯英语模型。

播报使用系统中已安装的本地中文声音。若听不到，请检查设备、音量及系统普通话语音包。首次载入声音列表需要少许时间。建议使用耳机，扬声器回声、游戏外放和旁人说话可能触发误打断。

## 数据路径和局限

[AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletNode) 把麦克风输入切成 20 ms 帧，本机基于音量与动态噪声门限判断起止。连续 3 帧达到门限触发打断。保留开头约 300 ms，约 440 ms 连续停顿标记句尾。此规则不识别说话者，也不能可靠区分背景声。60 ms 是算法窗口，设备缓冲和播放停止耗时还需另测。

**每段录音最长 30 秒**，包含开头的缓冲。达到上限就提交识别，之后连续说的内容会被丢弃，避免同一句话再次触发打断、取消前段识别。连续停顿约 440 ms 后可重新开口。长话题建议分成几句说。

语音段在内存中编码为 16 kHz 单声道 PCM WAV，通过标准输入交给本地识别进程。Silero 对片段再做一次人声检测，避免 Whisper 把游戏音效误转为字幕。这一步发生在打断之后，较长的非人声依然可能打断播放。识别进程每轮重新启动，首次加载尤其可能较慢。取消会终止识别进程。没有把录音写成文件，也不会自动把本地识别失败的录音发给其他服务。识别出的文字和屏幕内容会遵循应用所选的对话、视觉和记忆设置。

另有可选的 [OpenAI 兼容转录接口](https://developers.openai.com/api/docs/guides/speech-to-text)，调用方明确指定 `mode: 'cloud'` 才会上传识别用的语音段。地址应包含接口前缀，例如 `https://api.openai.com/v1`。不接受非本机明文 HTTP 或重定向。使用前应核对目标服务的数据处理条款和费用。

模型发出完整短句后即可排队朗读。用户插话时清空剩余短句并调用系统取消播放。失效的旧轮次事件无法启动下一段语音。

## 为何先用分段识别

AWY 可能连续陪用户几小时，只有少数几分钟需要交流。初版让本机处理沉默、打断和朗读，独立判断何时看画面、何时接话。代价是需要等待句尾，再依次识别、理解画面、生成首句和合成。若真人体验发现停顿难以接受，下一轮会对照[原生实时语音](https://developers.openai.com/api/docs/guides/realtime)测量首音与打断时间。

以下示例按 2026 年 12 月 13 日查阅的美元标价估算。设陪伴一小时，待转录语音累计 5 分钟。仅比较语音部分，未计视觉、独立对话模型、电费和硬件。两种云端方案均未实测计费或延迟。

| 路线 | 体验与延迟 | 示例费用 |
| --- | --- | --- |
| 默认本机 Whisper + 系统 TTS | 一次预热后的回放，约 440 ms 句尾停顿加 655 ms 识别，未计模型生成与播报，暂未达到约 1 秒的完整首音目标 | 无外部语音 API 账单，消耗本机资源 |
| 已提供的兼容转录接口 + 系统 TTS | 保留句尾等待，增加片段上传与网络往返，减少本机模型负荷 | 以 [GPT-Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe) 的每分钟 0.0045 美元计，5 分钟约 0.0225 美元 |
| 待对照的原生双向语音 | 可在说话时继续听，减少串行步骤，需要处理连接中断与上下文同步 | [GPT-Live 1.1](https://developers.openai.com/api/docs/models/gpt-live-1.1) 每分钟活跃 0.05 美元，WebRTC 暂停推理时待机 0.02 美元。若全程活跃约 3 美元，若主动暂停推理 50 分钟、活跃 10 分钟约 1.50 美元。自然沉默不能直接按待机计价 |

## 回归验证

```sh
npx tsx --test tests/voice.test.ts
bash scripts/voice-smoke.sh
```

第一条验证 PCM、触发窗口、噪声门限、时长上限、队列清理、请求中止和本地 HTTP 测试服务的转录协议。第二条在 macOS 用 Tingting 合成固定普通话样本，在隐藏的 Electron 窗口向音频工作线程注入虚拟输入流，真实运行本地识别，最后检查系统合成的开始、取消、恢复、结束事件。测试窗口拒绝物理麦克风权限，临时音频在脚本结束后清理。系统 TTS 仅对测试句设置极低音量。

这两项无法验证耳麦回声、玩家口音、实际扬声器出声时刻或完整对话延迟。实机验收还需在游戏中戴耳机连续说几句，插话一次，静音一次，再暂停会话确认系统麦克风标记消失。记录句尾至听到回复、开口至旧语音停止两个时间差。分别以约 1 秒和 300 ms 作为后续体验目标。

### 初次回放记录

macOS 15.5、Apple M4、Electron 45.7.0、whisper.cpp 1.9.2。2026 年 12 月 13 日一次回放中，虚拟输入开始到调用系统取消播放为 67 ms，5.04 秒的片段在 655 ms 内完成本地识别，输出「这局打得有点难。你看见刚才的比赛结果了吗?」。这是模型已预热后的单次记录。早先冷启动曾观察到 Metal 初始化耗时约 16 秒，首次体验可能明显更慢。

加入 Silero 前，空白录音和 440 Hz 纯音曾被转写成字幕。加入后，空白、短噪音和同一纯音均返回空文本。冒烟脚本保留 440 Hz 反例作为回归检查。
