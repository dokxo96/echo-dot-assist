# Puente de la cámara IP

Ver y mover la cámara IP desde el navegador (la webapp, sección **Cámara**) sin la nube del fabricante ni Home
Assistant. Probado con la cámara Jooan de la app cam720 (RTSP en `/live/ch00_0`); sirve para cualquier cámara RTSP
y, si tiene ONVIF, también para moverla.

Por qué hace falta: un navegador no reproduce RTSP ni habla ONVIF. `bridge.mjs` arranca
[go2rtc](https://github.com/AlexxIT/go2rtc), que convierte el RTSP en WebRTC/MSE/HLS, y mueve la cámara por ONVIF.
Todo pasa por un solo puerto (8090), con token. La API de go2rtc se queda en 127.0.0.1, porque deja ejecutar
programas y no debe salir de esta máquina.

Hace:
- Video en vivo: WebRTC (menos retraso) o MSE si WebRTC no conecta. Botones de foto y pantalla completa. Zoom
  digital (pellizcar y arrastrar, botones +/−, doble toque para volver a 1x): es solo de la pantalla, la grabación
  no cambia. Deslizar un dedo sobre el video gira la cámara (con zoom, solo un golpe rápido: el arrastre lento mueve la imagen) (como arrastrar un mapa: el largo del trazo
  es cuánto gira).
- Mover (pan/tilt): mantener apretada una flecha mueve la cámara y soltarla la detiene.
- Posiciones guardadas: en la propia cámara (presets ONVIF) si los acepta; si no (la CAM720), en el puente como
  `pos:x,y`. La lista y su orden están en config.json "positions": se pueden reordenar, renombrar y borrar.
- Predeterminados (Mover → Predeterminados): guarda los topes, las posiciones, la casa y el zoom de ahora en
  config.json "defaults" y los restaura con un botón; vuelven solos tras una primera calibración. El visor abre con
  ese zoom (2x al centro si no hay).
- Recorrido: va de una posición guardada a otra, en el orden de la lista, cada N segundos. Lo hace el puente, así que sigue con la página
  cerrada. Mover a mano lo detiene.
- HLS en `/api/stream.m3u8` para la app de Roku.
- Grabación por movimiento: guarda clips solo cuando algo se mueve, con unos segundos de antes y de después, y los
  sube a Google Drive (o a otra nube) con rclone. La cámara sigue sin internet: quien sube es esta máquina.

## Cómo está armado

```mermaid
flowchart LR
  subgraph casa["Casa (red local)"]
    cam["Cámara Jooan CAM720<br/>192.168.100.9<br/>RTSP 554 + ONVIF"]
    subgraph mac["Mac (LaunchAgent, caffeinate)"]
      bridge["bridge.mjs<br/>puerto 8090 + token<br/>PTZ, topes, posiciones,<br/>recorrido, seguimiento"]
      go2rtc["go2rtc<br/>solo 127.0.0.1"]
      rec["Grabador<br/>ffmpeg + detección<br/>de movimiento"]
      cfg[("config.json + .env<br/>topes, posiciones, casa,<br/>predeterminados, contraseña")]
      dist["webapp/dist<br/>(la app servida por el puente)"]
    end
    roku["TV Roku<br/>app de roku/ (HLS)"]
  end
  subgraph fuera["Internet"]
    ts["Tailscale serve<br/>https://mac.red.ts.net"]
    vercel["Vercel<br/>webapp publicada"]
    drive[("Google Drive<br/>doorway:Camara/día/hora")]
  end
  phone["iPhone / Safari"]
  browser["Navegador en la Mac<br/>http://localhost:8090"]

  cam -- RTSP video --> go2rtc
  bridge -- ONVIF mover / parar --> cam
  bridge <--> go2rtc
  go2rtc -- RTSP local --> rec
  rec -- "rclone move (clips MP4)" --> drive
  bridge -- "rclone (lista, ver, borrar)" --> drive
  bridge <--> cfg
  bridge --- dist
  browser -- "WebRTC / MSE + API" --> bridge
  phone -- https --> ts -- 8090 --> bridge
  phone -. "también desde" .-> vercel -. "API vía https de Tailscale" .-> ts
  roku -- "HLS /api/stream.m3u8" --> bridge
```

La cámara nunca sale a internet: todo lo que sale (subir clips, abrir desde fuera) pasa por la Mac. Hay un solo
puente y un solo `config.json`, así que el iPhone y la Mac ven los mismos topes y posiciones (cada panel los vuelve a
leer cada 4 s). El zoom que tengas puesto es de cada pantalla; el zoom predeterminado vive en el puente.

## Qué hace falta y cómo se usa

```mermaid
flowchart TD
  subgraph req["Requisitos"]
    r1["Cámara RTSP en la red<br/>(ONVIF para moverla)"]
    r2["Mac o mini PC encendido<br/>Node 18+, go2rtc"]
    r3["ffmpeg + rclone<br/>(solo para grabar)"]
    r4["Tailscale en Mac y celular<br/>(solo para fuera de casa)"]
  end
  req --> inst["Instalar: config.json + .env,<br/>build de webapp, macos/install.sh"]
  inst --> token["Abrir la app y pegar el token"]
  token --> calib["Mover → Topes: Recalibrar<br/>(la lleva a su esquina, cuenta 0,0)"]
  calib --> tops["Marcar los 4 topes y la casa"]
  tops --> pos["Posiciones: guardar y ordenar<br/>(el orden es el del recorrido)"]
  pos --> def["Guardar como predeterminados"]
  def --> uso{"Uso diario"}
  uso --> live["Ver en vivo: zoom,<br/>deslizar para girar, flechas"]
  uso --> tour["Recorrido o seguimiento"]
  uso --> clips["Grabación por movimiento →<br/>Clips por día/hora, ver o borrar"]
  uso --> tv["Ver en la TV con Roku"]
  calib -. "si la moviste con la app de Jooan" .-> calib
  def -. "tras una 1ª calibración vuelven solos" .-> tops
```

## En la Mac (hoy)

Necesitas Node 18 o más nuevo (`brew install node`).

```sh
cd camera
curl -L https://github.com/AlexxIT/go2rtc/releases/latest/download/go2rtc_darwin_arm64.tar.gz | tar xz
xattr -d com.apple.quarantine go2rtc_darwin_arm64 2>/dev/null   # que macOS deje abrirlo
cp config.example.json config.json     # y quítale "password"
cp .env.example .env                   # la contraseña va aquí: .env no se sube a git
(cd ../webapp && npm install && npm run build)
node bridge.mjs
```

La primera vez imprime un **token** y lo guarda en `config.json`. Abre `http://localhost:8090`, pulsa "Ver la
cámara", pega el token y conecta. Desde el móvil en casa usa `http://<IP-de-la-Mac>:8090`.

Si el navegador muestra el video pero no aparecen las flechas, el puente no encontró ONVIF. Prueba los puertos
80, 8899, 8000, 2020, 5000 y 6688. Si sabes el puerto, ponlo como `"onvifPort"` en `config.json`. Si la cámara no
gira (lente fija), es normal que no haya flechas.

## Grabar con movimiento y subir a Google Drive

Necesitas ffmpeg y rclone en la Mac:

```sh
brew install ffmpeg rclone
```

**1. Conecta rclone con tu Google Drive** (una sola vez):

```sh
rclone config
```

Responde así:
- `n` (nuevo remoto) → nombre: `drive`
- Storage: escribe `drive` (Google Drive)
- `client_id` y `client_secret`: Enter (vacíos)
- scope: `3` (`drive.file`: rclone solo ve y borra lo que él mismo subió, no el resto de tu Drive)
- `service_account_file`: Enter → Edit advanced config: `n` → Use web browser: `y`
- Se abre el navegador: entra con tu cuenta de Google y acepta.
- Configure as Shared Drive: `n` → `y` para guardar → `q` para salir.

Prueba que funciona:

```sh
rclone mkdir drive:Camara && rclone lsd drive:
```

**2. Agrega esto a `config.json`** y reinicia el puente:

```json
"record": {
  "enabled": true,
  "remote": "drive:Camara",
  "pre": 5,
  "post": 10,
  "keepDays": 30
}
```

Los clips quedan en `Camara/<fecha>/<fecha>T<hora>.mp4` en tu Drive (hora local de la máquina del puente) y se ven
en la webapp, tarjeta "Clips grabados", por día y por hora. Desde ahí se borran (un clip, una hora o el día): en
Google Drive van a la papelera y se recuperan unos 30 días; en otra nube o carpeta local se borran del todo. También se encienden y apagan desde la webapp
(tarjeta "Grabación por movimiento"). Opciones:

| Campo | Por defecto | Qué es |
|---|---|---|
| `remote` | | Destino de rclone, `drive:Camara` |
| `pre` / `post` | 5 / 10 | Segundos que se guardan antes y después del movimiento |
| `maxClip` | 120 | Duración máxima de un clip en segundos (con movimiento seguido, empieza otro) |
| `sensitivity` | 0.02 | Parte de la imagen que debe cambiar (2 %). Súbelo si graba por nada (árboles, luces), bájalo si no detecta |
| `keepDays` | 30 | En Drive se borra lo que tenga más días. `0`: no se borra nada |
| `maxLocalMB` | 2000 | Si no hay internet, los clips esperan aquí; pasado este tamaño se borran los más viejos |

Cómo funciona: un ffmpeg guarda el video en trozos de 2 s sin recomprimir (así hay "antes"), otro saca 2 imágenes
por segundo en pequeño y el puente las compara. Al terminar el movimiento une los trozos en un MP4 y
`rclone move` lo sube; la copia local se borra solo si la subida salió bien. Gasta poca CPU porque no recomprime
el video.

En el mini PC sin pantalla: copia `~/.config/rclone/rclone.conf` de la Mac al mismo sitio en el mini PC (o usa
`rclone authorize "drive"` en la Mac y pega el resultado en `rclone config` del mini PC).

### Que arranque solo (Mac)

```sh
bash camera/macos/install.sh     # arranca ahora, al iniciar sesión y si se cae; la Mac no se duerme mientras corre
tail -f ~/Library/Logs/camara-puente.log
bash camera/macos/uninstall.sh   # quitarlo
```

Usa `caffeinate -is`: la Mac no se duerme por inactividad. Con la tapa cerrada una MacBook se duerme igual (salvo
con monitor externo), así que déjala abierta; la pantalla sí se puede apagar. Tras un `git pull` reinícialo con
`launchctl kickstart -k gui/$(id -u)/com.echodotassist.camara`.

### Desde fuera de casa (Tailscale)

Con [Tailscale](https://tailscale.com) en la Mac y en el móvil:

```sh
tailscale serve --bg 8090
```

Te da `https://<tu-mac>.<tu-red>.ts.net`, que solo pueden abrir tus dispositivos de Tailscale. Esa URL https sirve
también desde la webapp publicada en Vercel.

## Seguimiento automático

La cámara trae su propio seguimiento, pero solo se activa desde la app cam720 y por la nube de Jooan.
Por eso lo hace el puente: mira el video 4 veces por segundo y, si algo se mueve lejos del centro, gira
la cámara un poco hacia allá. Después de `returnAfter` segundos sin movimiento vuelve a la posición
guardada que elijas como casa. Si la mueves a mano, el seguimiento espera 30 s. Si gira al revés,
marca "Invertir". El ajuste se guarda en `config.json` (`"track"`).

## Topes de giro

La cámara da la vuelta entera. En "Topes de giro", gira con las flechas hasta cada borde y toca el lado
correspondiente. Las flechas y el seguimiento no pasan de esos topes. Se guardan en `config.json` (`"ptzLimits"`).
Si la cámara informa su posición (ONVIF GetStatus), se usa esa. Si no, el puente la calcula por el tiempo
que gira, y la corrige cada vez que va a una posición guardada. Si la mueves desde la app de Jooan, esa
cuenta se pierde: céntrala, toca "Recalibrar" y marca los topes otra vez.

"Probar posiciones y topes" visita una vez cada posición guardada y empuja la cámara hacia cada tope.
Mientras tanto miras el video, y al final ves el resultado de cada paso. Durante la prueba no se graba.
Antes de empujar hacia un tope, el otro eje se centra entre sus dos topes (o, si falta alguno, en Casa).
En "Mover", los botones Izq., Arriba, Centro, Abajo y Der. hacen ese mismo movimiento.

"Fijar casa aquí" guarda la posición actual como **Casa**. A ella vuelven el seguimiento y la prueba,
y la cámara va a Casa cada vez que arranca el puente (por ejemplo, tras un corte de luz).
Si la cámara no guarda posiciones (la CAM720 contesta `ActionNotSupported`), Casa la guarda el puente: la
posición que da la cámara o, si no la da, la estimada por tiempo, y llega eje por eje. Estimada, llega cerca
pero no exacta; si la mueves con la app de Jooan, vuelve a fijarla. Lo que la cámara rechaza queda en el log.

**Recalibrar** (en Topes, solo si la cámara no dice su posición): la lleva a su esquina física de abajo a la
izquierda, empujando más de lo que tarda en llegar (`"calibrate": {"pan": 40, "tilt": 15}` segundos en
config.json), y ahí cuenta 0,0; desde entonces la estimación no pasa de esa esquina. La primera vez borra topes
y casa (cambió el origen): márcalos de nuevo. Con la casa guardada en el puente, al arrancar se calibra y luego
va a casa. Los errores de la grabación (por ejemplo, la cámara sin imagen) también quedan en el log.

## En el mini PC (después)

Lo mismo: copia la carpeta `camera/` con su `config.json`, descarga el go2rtc de Linux
(`go2rtc_linux_amd64`) y corre `node bridge.mjs`. Para dejarlo como servicio usa systemd, o en Home Assistant OS
un complemento que ejecute Node. Si Home Assistant ya tiene su propio go2rtc con un stream `cam`, quita el binario
de esta carpeta y pon `"go2rtcApi": "http://127.0.0.1:1984"` en la configuración: el puente usará ese.

## config.json y .env

La contraseña de la cámara puede ir en `camera/.env` (`CAM_PASSWORD=...`; también `CAM_HOST`, `CAM_USER`,
`BRIDGE_TOKEN`) en lugar de `config.json`; lo del `.env`, o de variables de entorno, gana. Los dos archivos están en
`camera/.gitignore`: compruébalo con `git check-ignore -v camera/.env camera/config.json`.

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
| `record` | | Grabación por movimiento (arriba) |
| `rtspLocal` | 8554 | Puerto RTSP de go2rtc en 127.0.0.1, del que lee el grabador |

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
| GET/POST | `/api/track` | `{"enabled":true,"home":"<token>","returnAfter":60}` | Seguimiento automático (`invertX`/`invertY` si gira al revés) |
| GET/POST | `/api/limits` | `{"mark":"left"}` (left/right/up/down), `{"clear":true}`, `{"reset":true}` | Topes de giro |
| GET/POST | `/api/limits/test` | `{}` empieza, `{"cancel":true}` | Prueba: cada posición guardada y cada tope |
| POST | `/api/limits/go` | `{"side":"left"}`, `{"center":true}`, `{"cancel":true}` | Ir a un tope con el otro eje centrado, o al centro |
| GET/POST | `/api/home` | `{"set":true}` fija aquí, `{"go":true}` va | Casa (posición preferida) |
| GET/POST | `/api/record` | `{"enabled":true}` | Grabación por movimiento: estado, encender/apagar |
| GET | `/api/clips` | | Días con clips en la nube, el más reciente primero |
| GET | `/api/clips/<día>` | | Clips de ese día: `[{name, size, time}]` |
| GET | `/api/clips/<día>/<clip>.mp4` | | El video (acepta Range, para saltar dentro de él) |

## Video sin imagen

go2rtc pide a la cámara solo el video (`#media=video`): la CAM720 a veces manda el video por el canal del
audio y go2rtc se quedaba sin imagen aunque VLC la viera. Para pedir también el audio, `"audio": true` en
config.json. Si con la grabación encendida pasan 60 s sin imagen, el puente reinicia go2rtc solo (queda en el log).
