#!/usr/bin/env bash
# Pone el puente de la cámara en un teléfono Android con Termux (el de F-Droid, Android 7 o más nuevo), sin root.
# Correrlo otra vez actualiza; no toca config.json ni .env.
#   curl -fsSL https://raw.githubusercontent.com/dokxo96/echo-dot-assist/main/camera/android/install.sh -o i.sh
#   bash i.sh
set -euo pipefail

REPO="${REPO:-https://github.com/dokxo96/echo-dot-assist}"
RAMA="${RAMA:-main}"
WEBAPP_URL="${WEBAPP_URL:-https://webapp-nu-orpin.vercel.app}"
DEST="$HOME/echo-dot-assist"
CAM="$DEST/camera"

paso() { printf '\n== %s\n' "$*"; }

[ -n "${TERMUX_VERSION:-}" ] || { echo "Esto se corre dentro de Termux, en el teléfono."; exit 1; }

paso "1/5 Programas (tarda unos minutos)"
pkg update -y
apt-get -y -o Dpkg::Options::=--force-confold full-upgrade
pkg install -y git nodejs-lts ffmpeg

paso "2/5 Puente"
if [ -d "$DEST/.git" ]; then
  git -C "$DEST" fetch --depth 1 origin "$RAMA"
  git -C "$DEST" checkout -q -B "$RAMA" FETCH_HEAD
else
  # Solo la carpeta camera/: el repo entero no hace falta en el teléfono.
  git clone -q --depth 1 --filter=blob:none --sparse --branch "$RAMA" "$REPO" "$DEST"
  git -C "$DEST" sparse-checkout set camera
fi

paso "3/5 go2rtc (el video)"
# El binario de Linux es estático y suele servir en Android. Pero Android mata a un programa que use una llamada al
# sistema que no conoce, y eso solo se ve al correrlo: se prueba de verdad y, si muere, se compila aquí para Android.
prueba_go2rtc() {
  local d pid ok=1
  d="$(mktemp -d)"
  echo '{"api":{"listen":"127.0.0.1:19840"},"rtsp":{"listen":"127.0.0.1:18554"},"webrtc":{"listen":""}}' > "$d/p.yaml"
  "$CAM/go2rtc" -c "$d/p.yaml" >"$d/log" 2>&1 &
  pid=$!
  sleep 5
  curl -fs http://127.0.0.1:19840/api >/dev/null && ok=0
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  [ $ok = 0 ] || tail -3 "$d/log"
  rm -rf "$d"
  return $ok
}
if [ ! -x "$CAM/go2rtc" ] || ! prueba_go2rtc; then
  case "$(uname -m)" in
    aarch64) [ "$(getconf LONG_BIT)" = 64 ] && A=arm64 || A=arm ;; # procesador de 64 bits con Android de 32
    armv7l|armv8l|arm) A=arm ;;
    x86_64) A=amd64 ;;
    *) echo "Procesador no previsto: $(uname -m)"; exit 1 ;;
  esac
  curl -fL "https://github.com/AlexxIT/go2rtc/releases/latest/download/go2rtc_linux_$A" -o "$CAM/go2rtc.tmp"
  chmod +x "$CAM/go2rtc.tmp"
  mv "$CAM/go2rtc.tmp" "$CAM/go2rtc"
  if ! prueba_go2rtc; then
    echo "El go2rtc de Linux no corre aquí: lo compilo para Android (puede tardar media hora; deja el teléfono enchufado)."
    pkg install -y golang
    # checklinkname=0: una dependencia (anet) usa algo interno de Go que en Android hay que permitir a mano.
    GOBIN="$CAM" go install -ldflags='-s -w -checklinkname=0' github.com/AlexxIT/go2rtc@latest
    prueba_go2rtc || { echo "go2rtc tampoco corre compilado. Copia lo de arriba y mándalo."; exit 1; }
  fi
fi

paso "4/5 Página de control"
# La misma webapp ya compilada que está publicada: compilarla en el teléfono pide más memoria de la que hay.
W="$DEST/webapp/dist"
T="$(mktemp -d)"
if curl -fsSL "$WEBAPP_URL/" -o "$T/index.html"; then
  # Archivos que nombra index.html ("/assets/x.js", "/icono.svg"), sin subir de carpeta.
  { grep -oE '(src|href)="/[^"/][^"]*"' "$T/index.html" || true; } | sed -E 's/^[a-z]+="//; s/"$//' | sort -u | while read -r f; do
    case "$f" in *..*) continue ;; esac
    mkdir -p "$T$(dirname "$f")"
    curl -fsSL "$WEBAPP_URL$f" -o "$T$f"
  done
  mkdir -p "$DEST/webapp"
  rm -rf "$W"
  mv "$T" "$W"
else
  echo "Aviso: no pude bajar la página de $WEBAPP_URL. El puente funciona igual; vuelve a correr esto después."
fi

paso "5/5 Tu cámara"
if [ ! -f "$CAM/config.json" ]; then
  read -rp "IP de la cámara [192.168.100.9]: " IP </dev/tty
  read -rsp "Contraseña de la cámara (no se ve al escribir): " PASS </dev/tty
  echo
  # Graba solo en el teléfono (sin "remote"), con un tope de 1 GB: así la prueba mide el gasto real del detector
  # sin duplicar en Drive los clips que ya sube la Mac.
  (
    umask 077
    printf '{\n  "host": "%s",\n  "user": "admin",\n  "rtspPath": "/live/ch00_0",\n  "port": 8090,\n  "record": { "enabled": true, "maxLocalMB": 1000 }\n}\n' "${IP:-192.168.100.9}" > "$CAM/config.json"
    printf 'CAM_PASSWORD=%s\n' "$PASS" > "$CAM/.env"
  )
fi

# Termux:Boot corre lo que haya en esta carpeta cuando enciende el teléfono.
mkdir -p "$HOME/.termux/boot"
printf '#!/data/data/com.termux/files/usr/bin/sh\nexec bash "%s/android/run.sh"\n' "$CAM" > "$HOME/.termux/boot/camara"
chmod +x "$HOME/.termux/boot/camara"

bash "$CAM/android/run.sh" parar
# setsid: node vuelve a hacer caso a SIGHUP aunque lo arranque nohup, y al cerrar la ventana de Termux moría.
setsid nohup bash "$CAM/android/run.sh" >/dev/null 2>&1 </dev/null &
sleep 8
echo
node "$CAM/android/estado.mjs"
