# 在 Mac 上安装 AWY

想先和阿雾聊两句，可以关掉麦克风，点「开始陪伴」→「只聊天，不看画面」。这时不用授予录屏权限。准备一起看游戏时再选窗口，专注时也可以让它「只听你说」。

## 安装预览版

1. 在 [GitHub Releases](https://github.com/study8677/always-with-you/releases) 选同一版本的 `arm64-preview.dmg` 和 `.dmg.sha256`。适用于 Apple Silicon、macOS 13 及以上。打开「关于本机」可以核对芯片和系统版本。
2. 可在下载目录运行 `shasum -a 256 -c AWY-0.3.1-arm64-preview.dmg.sha256`，按下载的文件名替换版本。结果应为 `OK`。校验和只能检查文件是否与发布页一致。
3. 退出旧版 AWY，打开 DMG，把 AWY 拖到「应用程序」，推出磁盘映像，再从「应用程序」打开 AWY。无需安装 Node.js。按[连接说明](../README.md#1-选择连接方式)配置模型。
4. 预览包只有临时签名，未经 Apple 公证。macOS 可能会拦截首次打开。若提示无法验证开发者，请先阅读 [Apple 安全说明](https://support.apple.com/zh-cn/102445)，确认来源可信后再决定是否在「系统设置 → 隐私与安全性」中为 AWY 选择「仍要打开」。若提示文件损坏、包含恶意软件，或校验失败，请停止安装。

## 录屏开关已经打开，仍然选不了窗口

- **先分清在运行哪一份应用。** 从「应用程序」打开的版本显示为 AWY，源码启动的开发版可能显示为 Electron。只为正在使用的那一份授权。
- **若系统要求重启，完全退出再重开。** 菜单栏中选择退出或按 ⌘Q。只收起窗口会继续陪伴。
- **若更新后仍提示没有授权，** 检查「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」（旧版系统叫「屏幕录制」）。确认使用临时签名的旧包已退出，再移除旧 AWY 条目，添加当前「应用程序」里的 AWY，按系统提示确认。无需重置所有 App 的权限。
- **若已获授权但暂时读不到画面，** 将目标窗口恢复到桌面再重新选择。受保护内容可能无法采集。无需扩大到整屏共享。

macOS 会核对应用的代码身份。临时签名跟具体构建绑定，更新内容后可能需要重新授权。持续使用相同的签名团队和应用标识可以避免临时签名随构建改变的问题。参见 [Apple 代码签名要求](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)。

## 给开发者

在 Mac 上运行 `npm ci` 后，按用途选择命令。这些命令只在本机输出产物，不会创建 GitHub Release。

| 目的 | 命令 | 产物 |
| --- | --- | --- |
| 本机运行 | `npm run package` | Apple Silicon 为 `release/mac-arm64/AWY.app` |
| 可下载预览 | `npm run package:mac` | 当前架构的应用、`release/AWY-<版本>-<架构>-preview.dmg` 和对应的 SHA-256 文件 |
| 正式分发 | `npm run package:mac:release` | 使用 Developer ID 签名，向 Apple 提交 App 和 DMG 公证并附加票据，验证后生成校验和 |

构建时由 electron-builder 在签名前设置 Electron Fuses。打包应用只加载 ASAR，开启 Cookie 加密和内嵌 ASAR 完整性校验，禁用 Node 启动、Node 环境选项与 Node 调试参数。构建完成及打包验收前都回读二进制开关。

本机反复开发时，使用 `security find-identity -v -p codesigning` 查看本机有效证书。将选定的签名证书的 40 位指纹固定为环境变量 `AWY_MAC_IDENTITY`，之后在同一环境构建。不要提交证书、私钥或凭据。没有配置身份时，本机与预览命令使用 ad hoc 签名。指定的证书不可用时构建会报错，不会静默降级。

正式分发需要有效的 Developer ID Application 签名身份，以及通过 Apple 的 `notarytool` 预置的钥匙串凭据配置名 `APPLE_KEYCHAIN_PROFILE`。详见 [Apple 公证流程](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)。发布前确认完整构建成功，并运行 `npm run test:package`。在另一台 Mac 做首次安装和覆盖升级测试，分别验证麦克风和单窗口采集，记录升级前后的授权状态。脚本的签名校验不能代替这两项实测。
