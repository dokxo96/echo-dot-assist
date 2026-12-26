package com.dokxo.voztv;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioManager;

/** Volumen y "apagado" de la TV. Sin nada de Alexa ni de Matter. */
final class Tv {
    private static final int MUSICA = AudioManager.STREAM_MUSIC;

    private Tv() { }

    private static AudioManager audio(Context c) {
        return (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
    }

    static int volumen(Context c) {
        AudioManager a = audio(c);
        return Math.round(a.getStreamVolume(MUSICA) * 100f / a.getStreamMaxVolume(MUSICA));
    }

    static void volumen(Context c, int porcentaje) {
        AudioManager a = audio(c);
        a.setStreamVolume(MUSICA, Math.round(porcentaje * a.getStreamMaxVolume(MUSICA) / 100f),
            AudioManager.FLAG_SHOW_UI);
    }

    /**
     * Pantalla negra y sin sonido. El apagado de verdad suspende la TV y corta el Wi-Fi, y desde ahí
     * ni una app ni un paquete Wake-on-LAN la despiertan (probado): Alexa no podría volver a encenderla.
     */
    static void apagar(Context c) {
        c.startActivity(new Intent(c, NegraActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    static void encender() {
        NegraActivity.cerrar();
    }

    static boolean encendida() {
        return !NegraActivity.visible();
    }

    /** El silencio sobrevive a la app: se anota para quitarlo si muere con la pantalla negra. */
    static void silencio(Context c, boolean si) {
        SharedPreferences p = c.getSharedPreferences("tv", Context.MODE_PRIVATE);
        if (!si && !p.getBoolean("silencio", false)) return;
        p.edit().putBoolean("silencio", si).commit();
        audio(c).adjustStreamVolume(MUSICA, si ? AudioManager.ADJUST_MUTE : AudioManager.ADJUST_UNMUTE, 0);
    }
}
