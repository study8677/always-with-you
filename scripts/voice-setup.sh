#!/usr/bin/env bash
# Install two small, checksummed models outside the checkout.
set -euo pipefail
if ! command -v whisper-cli >/dev/null; then
  echo '请先安装 whisper.cpp，确认 whisper-cli 在 PATH 中。macOS 可运行 brew install whisper-cpp' >&2
  exit 1
fi

case "$(uname -s)" in
  Darwin) dir="$HOME/Library/Application Support/AWY/models" ;;
  MINGW*|MSYS*|CYGWIN*) dir="$(cygpath -u "$APPDATA")/AWY/models" ;;
  *) dir="${XDG_DATA_HOME:-$HOME/.local/share}/AWY/models" ;;
esac

mkdir -p "$dir"
cd "$dir"
verify_model() {
  if command -v shasum >/dev/null; then
    echo "$2  $1" | shasum -a 256 -c -
  else
    echo "$2  $1" | sha256sum -c -
  fi
}

install_model() (
  local name=$1 repo=$2 hash=$3 part
  if [[ -f "$name" ]]; then
    verify_model "$name" "$hash" || { echo "已有模型校验失败。请先移走 $name。" >&2; exit 1; }
  else
    part=$(mktemp "$name.XXXXXX")
    trap 'rm -f "$part"' EXIT
    curl --fail --location --retry 2 --connect-timeout 15 --max-time 900 \
      --proto '=https' "https://huggingface.co/$repo/resolve/main/$name" -o "$part"
    verify_model "$part" "$hash"
    mv -n "$part" "$name"
  fi
)

install_model ggml-silero-v6.2.0.bin ggml-org/whisper-vad 2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987
install_model ggml-small-q5_1.bin ggerganov/whisper.cpp ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb
echo "本机语音模型已就绪：$dir"

# Metal can compile kernels on the first invocation. Do this at setup time,
# outside the live turn's timeout, using one second of silence, never the mic.
if [[ "$(uname -s)" == Darwin ]]; then
  echo '正在用一秒静音预热本机识别。首次编译可能需要一分钟以上…'
  {
    # RIFF/WAVE · 16 kHz · mono PCM16 · 32,000 bytes
    printf 'RIFF\x24\x7d\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x7d\x00\x00'
    dd if=/dev/zero bs=32000 count=1 2>/dev/null
  } | whisper-cli -m ggml-small-q5_1.bin -l zh -nt -np --vad --vad-model ggml-silero-v6.2.0.bin \
    -of /dev/null -f - >/dev/null
  echo '本机识别预热完成。'
fi
