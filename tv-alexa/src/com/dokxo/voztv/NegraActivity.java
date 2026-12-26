package com.dokxo.voztv;

import android.app.Activity;
import android.content.Context;
import android.media.AudioManager;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;

/** La TV "apagada": negro encima de todo. Cualquier tecla del control, o abrir otra app, la enciende. */
public final class NegraActivity extends Activity implements AudioManager.OnAudioFocusChangeListener {
    private static NegraActivity actual;

    static boolean visible() {
        return actual != null;
    }

    static void cerrar() {
        if (actual != null) actual.finish();
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        View negro = new View(this);
        negro.setBackgroundColor(0xff000000);
        negro.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        setContentView(negro);
        // Despierta: dormida pierde el Wi-Fi. El brillo mínimo atenúa la luz de fondo donde la TV lo permite
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WindowManager.LayoutParams l = getWindow().getAttributes();
        l.screenBrightness = 0f;
        getWindow().setAttributes(l);
    }

    @Override protected void onResume() {
        super.onResume();
        actual = this;
        // El foco pausa la música; el silencio cubre lo que no le haga caso
        audio().requestAudioFocus(this, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
        Tv.silencio(this, true);
        Sala.cambio();
    }

    // Aquí y no en onStop, que Android puede retrasar varios segundos y la TV seguiría muda
    @Override protected void onPause() {
        if (actual == this) actual = null;
        Tv.silencio(this, false);
        audio().abandonAudioFocus(this);
        Sala.cambio();
        finish();
        super.onPause();
    }

    @Override public boolean onKeyDown(int tecla, KeyEvent e) {
        finish();
        return true;
    }

    @Override public void onAudioFocusChange(int cambio) { }

    private AudioManager audio() {
        return (AudioManager) getSystemService(Context.AUDIO_SERVICE);
    }
}
