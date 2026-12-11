#!/bin/sh
# Arma el .zip que se sube al Roku en modo desarrollador: build/camara-roku.zip
set -e
cd "$(dirname "$0")"
mkdir -p ../build
rm -f ../build/camara-roku.zip
zip -qr ../build/camara-roku.zip manifest source components images
echo "Listo: $(cd .. && pwd)/build/camara-roku.zip"
