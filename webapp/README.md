# Echo Control

App web para controlar desde el móvil o el navegador los Echo que corren hassmic. Habla con la API WebSocket de
Home Assistant: no tiene backend ni base de datos, y el token se guarda solo en el navegador.

Qué controla (lo que hassmic expone en Home Assistant):

- Volumen, reproducir/pausa y detener (el reproductor del Echo)
- Silenciar micrófono, No molestar, sonido al activarse
- Anillo de luz: encendido, color, brillo y efecto
- Siguiente temporizador con cuenta atrás
- Anunciar: el Echo dice el texto que escribas (`assist_satellite.announce`)
- Lo último que oyó y respondió (si activas "Request text" en la página del Echo)
- Identificar y reiniciar

Encuentra los Echo solo: busca en HA los dispositivos cuyo fabricante es `hassmic` y sus entidades por su
`unique_id`, así que da igual cómo las hayas renombrado. Con varios Echo aparece un selector arriba.

## Cámara

La sección **Cámara** (botón en la cabecera, o "Ver la cámara" en la pantalla de inicio) muestra la cámara IP en
vivo, la mueve, guarda posiciones y hace recorridos. No necesita Home Assistant: habla con el puente local de
[`camera/`](../camera/README.md), que también sirve esta app en `http://<máquina>:8090`.

## Desarrollo

```sh
cd webapp
npm install
npm run dev      # http://localhost:5173
npm run build    # dist/
```

En local puedes usar la URL `http://homeassistant.local:8123`. Desde una página https (Vercel) el navegador solo
deja conectar a `https://`.

## Publicar en Vercel

1. En Vercel: Add New → Project → importa este repositorio.
2. Root Directory: `webapp`. Vercel detecta Vite (`vercel.json` ya trae build y salida).
3. Deploy. Cada push a la rama elegida vuelve a publicar.

Sirve igual en Netlify o Cloudflare Pages: es una carpeta estática (`dist/`).

## Hacer accesible Home Assistant con Cloudflare Tunnel

La app corre en tu navegador y se conecta directo a tu HA, así que HA necesita una dirección https pública:

1. Ten un dominio en Cloudflare (gratis añadirlo; el dominio en sí cuesta lo que cueste).
2. En HA instala el complemento **Cloudflared** (repositorio `brenner-tobias/addon-cloudflared`) y sigue su guía:
   pon tu nombre, por ejemplo `ha.tudominio.com`.
3. Añade a `configuration.yaml` lo que pide el complemento para el proxy:
   ```yaml
   http:
     use_x_forwarded_for: true
     trusted_proxies:
       - 172.30.33.0/24
   ```
4. Reinicia HA y comprueba que `https://ha.tudominio.com` abre.

No hace falta `cors_allowed_origins`: el WebSocket no pasa por CORS.

## Token

En HA: tu perfil → Seguridad → Tokens de acceso de larga duración → Crear token. Pégalo en la app junto con la
URL. Recomendado: crea un usuario de HA solo para esto (no administrador) y genera el token con él; puedes
revocarlo cuando quieras. Ojo: un usuario no administrador puede que no pueda leer el registro de dispositivos en
versiones viejas de HA; si la app no encuentra el Echo, prueba con un administrador.
