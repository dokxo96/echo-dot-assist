# Voz TV: Alexa abre apps en una TV Android

App mínima para una TV con Android 5 o posterior (hecha para una con 7.1.1 y 1 GB de RAM). Se presenta ante el Echo
como enchufes Belkin WeMo, uno por app, así que no necesita skill, cuenta ni otro equipo encendido. Tu voz sí pasa
por la nube de Amazon, como siempre con Alexa.

- «Alexa, enciende HBO»: abre HBO Max. Igual con Netflix, YouTube y Spotify.
- «Alexa, apaga HBO»: vuelve al inicio.

WeMo solo entiende encender y apagar, por eso no hay volumen en porcentaje. No se emula Philips Hue porque Alexa lo
busca en el puerto 80, que Android no deja abrir a una app normal. **Falta comprobar que un Echo Dot 4 detecte
los WeMo emulados.**

Cualquier equipo de tu red local puede dar estas mismas órdenes; no se aceptan desde direcciones públicas.

## Construir, probar e instalar

```sh
./construir.sh                    # build/voz-tv.apk; arriba del script están los paquetes que pide
sudo test/probar.sh               # simula un Echo contra el código de los enchufes, en una red aislada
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
- `VozService.java`: lo mantiene vivo. `EstadoActivity.java`: muestra lo último que pasó.

Protocolo según [fauxmo](https://github.com/n8henrie/fauxmo) (MIT) y
[su integración para Home Assistant](https://github.com/MichaelB2018/fauxmo).
