set -eu
cli="$HOME/.local/bin/arduino-cli"
build="$HOME/kneecare-live-build"
test -x "$cli" || { echo "Arduino CLI missing"; exit 1; }
project="$(cd -- "$(dirname -- "$0")/.." && pwd)"
sketch="$project/firmware/KneeCare"
test -s "$sketch/config.local.h" || { echo "Local firmware configuration missing"; exit 1; }
"$cli" core list | grep -Eq '^esp32:esp32[[:space:]]+3\.3\.6([[:space:]]|$)' ||
  { echo "Expected ESP32 core 3.3.6"; exit 1; }
board=esp32:esp32:esp32doit-devkit-v1
"$cli" compile --fqbn "$board" --build-path "$build" "$sketch"
"$cli" upload --verbose --fqbn "$board" --port "$1" --input-dir "$build" "$sketch"
