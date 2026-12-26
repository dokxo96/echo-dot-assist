package com.dokxo.voztv;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;

/** Lo que Alexa puede abrir: el nombre que se dice y los paquetes que lo cumplen, el primero instalado gana. */
final class Apps {
    static final String[][] LISTA = {
        {"HBO", "com.wbd.stream", "com.hbo.hbonow", "com.hbo.broadband"},
        {"Netflix", "com.netflix.ninja", "com.netflix.mediaclient"},
        {"YouTube", "com.google.android.youtube.tv", "com.liskovsoft.smarttubetv.beta",
            "com.liskovsoft.videomanager", "com.google.android.youtube"},
        {"Spotify", "com.spotify.tv.android", "com.spotify.music"},
    };

    private Apps() { }

    static String[] nombres() {
        String[] n = new String[LISTA.length];
        for (int i = 0; i < n.length; i++) n[i] = LISTA[i][0];
        return n;
    }

    static boolean abrir(Context c, int cual) {
        PackageManager pm = c.getPackageManager();
        for (int i = 1; i < LISTA[cual].length; i++) {
            Intent in = pm.getLeanbackLaunchIntentForPackage(LISTA[cual][i]);
            if (in == null) in = pm.getLaunchIntentForPackage(LISTA[cual][i]);
            if (in == null) continue;
            c.startActivity(in.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return true;
        }
        return false;
    }

    static void inicio(Context c) {
        c.startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }
}
