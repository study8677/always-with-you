#!/usr/bin/env bash
# macOS only. Synthesized fixture + Electron audio, without live microphone access.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PWD/node_modules/.bin:$PATH"
temp=$(mktemp -d "${TMPDIR:-/tmp}/awy-voice.XXXXXXXX")
trap 'rm -rf "$temp"' EXIT
say -v Tingting -o "$temp/input.aiff" '这局打得有点难，你看见刚才的比赛结果了吗？'
afconvert "$temp/input.aiff" "$temp/input.wav" -f WAVE -d LEI16@16000 -c 1
esbuild src/voice/main.ts --bundle --platform=node --outfile="$temp/asr.cjs"
esbuild src/voice/renderer.ts --bundle --platform=browser --global-name=Voice --outfile="$temp/voice.js"
cat >"$temp/index.html" <<'HTML'
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' blob:; worker-src 'self' blob:">
<script src="voice.js"></script>
HTML
electron scripts/voice-smoke.cjs "$temp"
