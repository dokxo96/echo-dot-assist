# App de Roku: Cámara

Muestra la cámara IP en la TV y la mueve con las flechas del control. Es una app propia (BrightScript/SceneGraph)
que se instala en modo desarrollador; no está en la tienda de Roku.

Roku no reproduce RTSP, así que el video llega como HLS desde el puente de la cámara (`camera/bridge.mjs`, ver
`camera/README.md`), que corre en la Mac o en el mini PC. La app solo habla con el puente, con su token; nada sale de
la red de casa.

## Antes: el puente

El puente tiene que estar corriendo (`node bridge.mjs` en `camera/`). Anota dos datos:
- **La IP de la computadora** donde corre (en la Mac: Ajustes del Sistema > Red, o `ipconfig getifaddr en0`).
  Conviene reservarla en el router, igual que la de la cámara.
- **El token** que imprime al arrancar (también está en `camera/config.json`).

Si macOS pregunta si `node` puede aceptar conexiones entrantes, di que sí: la TV se conecta al puerto 8090.

## 1. Activar el modo desarrollador en el Roku

1. Con el control, presiona: **Inicio ×3, Arriba ×2, Derecha, Izquierda, Derecha, Izquierda, Derecha**.
2. Aparece la pantalla del modo desarrollador con la IP del Roku (por ejemplo `http://192.168.100.30`). Anótala.
3. Acepta el acuerdo, elige una contraseña (el usuario siempre es `rokudev`) y deja que el Roku se reinicie.

Sirve igual en un Roku TV (por ejemplo una Atvio o JVC con Roku integrado).

## 2. Subir la app

1. Descarga `camara-roku.zip` (o ármalo: `roku/empaquetar.sh` lo deja en `build/camara-roku.zip`).
2. En la computadora, abre `http://<IP-del-Roku>` en el navegador, entra con `rokudev` y tu contraseña.
3. Pulsa **Upload**, elige el .zip y luego **Install with zip**. La app arranca sola y queda en Inicio como
   "Camara" (al final de la lista).

La app de desarrollador es una sola por Roku; subir otro .zip la reemplaza.

## 3. Configurar (la primera vez)

La app abre la configuración: pon la **IP del puente**, el **puerto** (8090) y el **token**, y elige
"Guardar y ver la cámara". Se guarda en el Roku. Para cambiarlo después, botón **✱**.

## Control remoto

| Botón | Qué hace |
|---|---|
| Flechas (mantener) | Mueve la cámara; al soltar se detiene |
| ⏪ / ⏩ | Posición guardada anterior / siguiente (se guardan desde la web app) |
| ↻ o ▶ | Reconecta el video |
| ✱ | Configuración |
| OK | Muestra u oculta la ayuda |
| Atrás | Salir |

Si la cámara no tiene ONVIF (o el puente no lo encontró), las flechas avisan que no se puede mover y el video sigue.

## Si no se ve

- "No llega el video del puente": revisa que el puente corra y que la IP sea la de la computadora, no la de la
  cámara. Desde el navegador del celular, `http://<IP-del-puente>:8090` debe abrir la página del puente.
- "El puente rechazó el token": vuelve a copiarlo de `camera/config.json` con ✱.
- El video tiene unos segundos de retraso: es normal en HLS.

## Para desarrolladores

`manifest`, `source/main.brs`, `components/MainScene.*` (video, teclas, configuración en el registro del Roku) y
`components/PtzTask.*` (HTTP al puente fuera del hilo de render). Se validó con BrighterScript (`npx bsc`) y la URL
HLS que arma la app se probó contra el puente con go2rtc y una fuente de prueba (fMP4 H.264 con el token en cada
segmento). El puente detiene solo un movimiento a los 3 s; mientras una flecha sigue apretada la app lo vuelve a
pedir cada 1.5 s.
