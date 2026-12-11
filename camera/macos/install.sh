#!/bin/bash
# Arranca el puente de la cámara solo al iniciar sesión en la Mac y lo reinicia si se cae (LaunchAgent).
# Mientras corre, caffeinate impide que la Mac se duerma por inactividad, para que siga grabando cuando sales.
#   bash camera/macos/install.sh       instalar o actualizar
#   bash camera/macos/uninstall.sh     quitarlo
set -euo pipefail

LABEL=com.echodotassist.camara
HERE="$(cd "$(dirname "$0")/.." && pwd)"          # la carpeta camera/
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/camara-puente.log"

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "No encuentro node. Instálalo con: brew install node"; exit 1; }
[ -f "$HERE/bridge.mjs" ] || { echo "No encuentro $HERE/bridge.mjs"; exit 1; }
[ -f "$HERE/config.json" ] || { echo "Falta $HERE/config.json: créalo antes (ver camera/README.md)"; exit 1; }
ls "$HERE"/go2rtc* >/dev/null 2>&1 || echo "Aviso: no hay go2rtc en $HERE; sin él no habrá video (ver README.md)."

# macOS no deja que un servicio en segundo plano lea Escritorio, Documentos o Descargas sin permiso extra.
case "$HERE" in
  "$HOME/Desktop"*|"$HOME/Documents"*|"$HOME/Downloads"*)
    echo "Aviso: el repo está en $HERE. Si el registro dice 'Operation not permitted', mueve el repo a ~/echo-dot-assist"
    echo "       o da a node 'Acceso total al disco' en Configuración del Sistema > Privacidad y seguridad." ;;
esac

# launchd arranca con un PATH mínimo: se le da el de Homebrew para ffmpeg y rclone.
PATHS="$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-is</string>
    <string>$NODE</string>
    <string>$HERE/bridge.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$PATHS</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PL
plutil -lint "$PLIST" >/dev/null

# Si ya estaba, se descarga primero (actualizar = volver a correr este script).
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 3
if launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -q "state = running"; then
  echo "Listo: el puente corre y arrancará solo al iniciar sesión."
else
  echo "Instalado, pero no está corriendo. Mira el registro: tail -50 \"$LOG\""
fi
echo "Registro: tail -f \"$LOG\""
echo "Si ya tenías el puente abierto en una terminal, ciérralo (Ctrl+C): usan el mismo puerto."
