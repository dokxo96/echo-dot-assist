package com.dokxo.voztv;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.widget.TextView;

/** Lo último que pasó, para ver si el Echo encuentra la TV. */
public final class EstadoActivity extends Activity {
    private final Handler reloj = new Handler();
    private TextView texto;
    private final Runnable pintar = new Runnable() {
        @Override public void run() {
            texto.setText("Voz TV\n\nApps: di «Alexa, descubre dispositivos» y luego «Alexa, enciende HBO».\n"
                + Sala.ayuda() + "\n\n" + VozService.registro());
            reloj.postDelayed(this, 1000);
        }
    };

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        startService(new Intent(this, VozService.class));
        texto = new TextView(this);
        texto.setTextSize(20);
        texto.setPadding(64, 48, 64, 48);
        setContentView(texto);
    }

    @Override protected void onStart() {
        super.onStart();
        reloj.post(pintar);
    }

    @Override protected void onStop() {
        reloj.removeCallbacks(pintar);
        super.onStop();
    }
}
