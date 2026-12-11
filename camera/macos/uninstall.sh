#!/bin/bash
# Quita el arranque automático del puente de la cámara.
LABEL=com.echodotassist.camara
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Quitado. El puente ya no arranca solo (el registro sigue en ~/Library/Logs/camara-puente.log)."
