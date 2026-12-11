# Puente de la cámara IP

Ver y mover la cámara IP desde el navegador (la webapp, sección **Cámara**) sin la nube del fabricante ni Home
Assistant. Probado con la cámara Jooan de la app cam720 (RTSP en `/live/ch00_0`); sirve para cualquier cámara RTSP
y, si tiene ONVIF, también para moverla.

Por qué hace falta: un navegador no reproduce RTSP ni habla ONVIF. `bridge.mjs` arranca
[go2rtc](https://github.com/AlexxIT/go2rtc), que convierte el RTSP en WebRTC/MSE/HLS, y mueve la cámara por ONVIF.
Todo pasa por un solo puerto (8090), con token. La API de go2rtc se queda en 127.0.0.1, porque deja ejecutar
programas y no debe salir de esta máquina.

Hace:
- Video en vivo: WebRTC (menos retraso) o MSE si WebRTC no conecta. Botones de foto y pantalla completa.
- Mover (pan/tilt): mantener apretada una flecha mueve la cámara y soltarla la detiene.
- Posiciones guardadas: se guardan en la propia cámara (presets ONVIF) con un nombre.
- Recorrido: va de una posición guardada a otra cada N segundos. Lo hace el puente, así que sigue con la página
  cerrada. Mover a mano lo detiene.
- HLS en `/api/stream.m3u8` para la app de Roku.

## En la Mac (hoy)

Necesitas Node 18 o más nuevo (`brew install node`).

```sh
cd camera
curl -L https://github.com/AlexxIT/go2rtc/releases/latest/download/go2rtc_darwin_arm64.tar.gz | tar xz
xattr -d com.apple.quarantine go2rtc_darwin_arm64 2>/dev/null   # que macOS deje abrirlo
cp config.example.json config.json     # y pon la contraseña de la cámara
(cd ../webapp && npm install && npm run build)
node bridge.mjs
```

La primera vez imprime un **token** y lo guarda en `config.json`. Abre `http://localhost:8090`, pulsa "Ver la
cámara", pega el token y conecta. Desde el móvil en casa usa `http://<IP-de-la-Mac>:8090`.

Si el navegador muestra el video pero no aparecen las flechas, el puente no encontró ONVIF. Prueba los puertos
80, 8899, 8000, 2020, 5000 y 6688. Si sabes el puerto, ponlo como `"onvifPort"` en `config.json`. Si la cámara no
gira (lente fija), es normal que no haya flechas.

### Desde fuera de casa (Tailscale)

Con [Tailscale](https://tailscale.com) en la Mac y en el móvil:

```sh
tailscale serve --bg 8090
```

Te da `https://<tu-mac>.<tu-red>.ts.net`, que solo pueden abrir tus dispositivos de Tailscale. Esa URL https sirve
también desde la webapp publicada en Vercel.

## En el mini PC (después)

Lo mismo: copia la carpeta `camera/` con su `config.json`, descarga el go2rtc de Linux
(`go2rtc_linux_amd64`) y corre `node bridge.mjs`. Para dejarlo como servicio usa systemd, o en Home Assistant OS
un complemento que ejecute Node. Si Home Assistant ya tiene su propio go2rtc con un stream `cam`, quita el binario
de esta carpeta y pon `"go2rtcApi": "http://127.0.0.1:1984"` en la configuración: el puente usará ese.

## config.json

| Campo | Por defecto | Qué es |
|---|---|---|
| `host` | (obligatorio) | IP de la cámara |
| `user` / `password` | `admin` / vacío | Usuario y contraseña de la cámara (RTSP y ONVIF) |
| `rtspPath` | `/live/ch00_0` | Ruta RTSP (Jooan; otras cámaras tienen otra) |
| `rtspPort` | 554 | |
| `onvifPort` | (se busca) | Puerto ONVIF |
| `port` | 8090 | Puerto del puente |
| `token` | (se genera) | Token que piden la webapp y la app de Roku |
| `source` | (se arma) | Fuente de go2rtc completa, si quieres otra cámara o una prueba |
| `go2rtcApi` | `http://127.0.0.1:1984` | go2rtc al que se conecta |

## API (para la webapp y la app de Roku)

Todo bajo `/api/` pide `Authorization: Bearer <token>` o `?token=<token>`.

| Método | Ruta | Cuerpo | |
|---|---|---|---|
| GET | `/api/status` | | `{camera, ptz, onvif, onvifPort}` |
| WS | `/api/ws` | | Video de go2rtc (`<video-stream>`) |
| GET | `/api/stream.m3u8` | | HLS H.264. Las listas ya llevan el token |
| POST | `/api/ptz` | `{"x":-1..1,"y":-1..1}` o `{"stop":true}` | Movimiento continuo. Para solo a los 3 s |
| GET | `/api/presets` | | `[{token, name}]` |
| POST | `/api/presets` | `{"name":"Patio"}` | Guarda la posición actual |
| POST | `/api/presets/goto` | `{"token":"1"}` | |
| POST | `/api/presets/remove` | `{"token":"1"}` | |
| GET/POST | `/api/tour` | `{"on":true,"dwell":20}` | Recorrido entre posiciones |
