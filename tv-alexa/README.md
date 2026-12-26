# Voz TV: Alexa abre apps en una TV Android

App mínima para una TV con Android 5 o posterior (hecha para una con 7.1.1 y 1 GB de RAM). Se presenta ante el Echo
como enchufes Belkin WeMo, uno por app, así que no necesita skill, cuenta ni otro equipo encendido. Tu voz sí pasa
por la nube de Amazon, como siempre con Alexa.

- «Alexa, enciende HBO»: abre HBO Max. Igual con Netflix, YouTube y Spotify. Un Echo Dot 4 las detecta.
- «Alexa, apaga HBO»: vuelve al inicio.
- «Alexa, baja la sala al 40 por ciento»: volumen de la TV.
- «Alexa, apaga la sala» y «enciende la sala»: pantalla negra y sin sonido, y de vuelta a lo que había.

## "Sala"

WeMo solo entiende encender y apagar, y Philips Hue exige el puerto 80, que Android no abre a una app normal. Por eso
el volumen va por Matter: la app lleva un programa (`matter/`, con [rs-matter](https://github.com/project-chip/rs-matter),
Apache 2.0) que se presenta como un enchufe regulable. Se agrega una vez en la app de Alexa: Dispositivos, +, Agregar
dispositivo, Matter, con el código que muestra Voz TV en la TV. Alexa avisa de que no está certificado, y es normal.

El apagado no es el del control: ese suspende la TV y corta el Wi-Fi, y desde ahí nada en la red la despierta (tampoco
Wake-on-LAN). Con la pantalla negra la TV sigue gastando luz. Cualquier tecla del control, o abrir una app por voz, la
enciende.

Cualquier equipo de tu red local puede abrir apps; no se acepta desde direcciones públicas. A "Sala" solo le habla quien
la agregó con su código.

## Construir, probar e instalar

```sh
./construir.sh                    # build/voz-tv.apk; arriba del script están los paquetes que pide
sudo test/probar.sh               # simula un Echo contra el código de los enchufes, en una red aislada
node test/matter.mjs <programa>   # empareja "Sala" y le da órdenes; arriba del archivo está cómo usarlo
adb connect <ip-tv>:5555
adb install -r build/voz-tv.apk
# la arranca sin abrir nada en pantalla; después arranca sola con la TV
adb shell am broadcast --include-stopped-packages -n com.dokxo.voztv/.ArranqueReceiver
python3 test/eco.py <ip-tv>       # ¿responde? solo busca y lee
adb logcat -s VozTV               # lo que pide el Echo
```

`build/firma.keystore` firma la app y no está en git. Sin ese archivo no se puede actualizar la app instalada: habría
que desinstalarla y poner otra.

## Código

- `Wemo.java`: búsqueda SSDP (UDP 1900) y control HTTP (TCP 49160 en adelante). Sin nada de Android.
- `Apps.java`: qué se puede abrir y cómo. Para agregar una app, una línea en `LISTA`.
- `matter/src/main.rs`: el dispositivo Matter. `Sala.java`: lo arranca y habla con él.
- `Tv.java`: volumen y pantalla negra (`NegraActivity.java`), sin nada de Alexa.
- `VozService.java`: lo mantiene vivo. `EstadoActivity.java`: muestra lo último que pasó.

Protocolo según [fauxmo](https://github.com/n8henrie/fauxmo) (MIT) y
[su integración para Home Assistant](https://github.com/MichaelB2018/fauxmo).
