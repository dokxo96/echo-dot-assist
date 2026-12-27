#!/usr/bin/env bash
# Mantiene el puente corriendo en el teléfono (Termux): lo reinicia si se cae y pide a Android que no duerma el
# procesador. Lo arrancan install.sh y, al encender el teléfono, Termux:Boot.
#   bash run.sh          correr (se queda aquí)
#   bash run.sh parar    pararlo
set -u

CAM="$(cd "$(dirname "$0")/.." && pwd)"
PIDF="$CAM/.android.pid"
LOG="$CAM/android.log"

# El pid guardado solo cuenta si sigue siendo este script: tras un reinicio el número puede ser de otro programa.
vivo() {
  local p
  p="$(cat "$PIDF" 2>/dev/null)" || return 1
  [ -n "$p" ] && [ "$p" != "$$" ] && tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | grep -q 'android/run\.sh'
}
# Si Android mata a node de golpe, su go2rtc queda vivo y ocupa los puertos.
limpia() { pkill -f "$CAM/go2rtc -c" 2>/dev/null; pkill -f "$CAM/bridge.mjs" 2>/dev/null; true; }

if [ "${1:-}" = parar ]; then
  if vivo; then
    kill "$(cat "$PIDF")" 2>/dev/null
    for _ in 1 2 3 4 5 6; do vivo || break; sleep 1; done
  fi
  limpia
  rm -f "$PIDF"
  command -v termux-wake-unlock >/dev/null && termux-wake-unlock
  exit 0
fi

vivo && { echo "Ya está corriendo."; exit 0; }
echo $$ > "$PIDF"
trap 'kill "${N:-}" 2>/dev/null; limpia; exit 0' TERM INT
command -v termux-wake-lock >/dev/null && termux-wake-lock

while :; do
  limpia
  [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 5000000 ] && mv "$LOG" "$LOG.1"
  echo "== $(date '+%F %T') arranca el puente" >> "$LOG"
  node "$CAM/bridge.mjs" >> "$LOG" 2>&1 &
  N=$!
  wait "$N"
  echo "== $(date '+%F %T') el puente terminó ($?)" >> "$LOG"
  sleep 5
done
