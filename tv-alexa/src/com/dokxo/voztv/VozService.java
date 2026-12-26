package com.dokxo.voztv;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.IBinder;
import android.util.Log;

import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Locale;

/** Mantiene los enchufes emulados mientras la TV está encendida. */
public final class VozService extends Service implements Wemo.Oyente {
    private static final String TAG = "VozTV";
    private static final ArrayDeque<String> ultimas = new ArrayDeque<String>();

    private Wemo wemo;
    private Sala sala;
    private WifiManager.MulticastLock candado;

    static String registro() {
        synchronized (ultimas) {
            StringBuilder s = new StringBuilder();
            for (String l : ultimas) s.append(l).append('\n');
            return s.toString();
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        startForeground(1, new Notification.Builder(this)
            .setSmallIcon(R.drawable.icono)
            .setContentTitle(getString(R.string.app))
            .setContentText("Lista para Alexa")
            .setPriority(Notification.PRIORITY_MIN)
            .setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, EstadoActivity.class), 0))
            .build());
        // Sin este candado el Wi-Fi de Android descarta las búsquedas del Echo, que son multicast
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi != null) {
            candado = wifi.createMulticastLock(TAG);
            candado.setReferenceCounted(false);
            candado.acquire();
        }
        wemo = new Wemo(Apps.nombres(), 1900, this);
        try {
            wemo.iniciar();
        } catch (IOException e) {
            registro("No pude abrir los puertos: " + e);
            wemo = null;
            stopSelf();
            return;
        }
        sala = new Sala(this);
        sala.iniciar();
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        return START_STICKY;
    }

    @Override public void onDestroy() {
        if (sala != null) sala.detener();
        if (wemo != null) wemo.detener();
        if (candado != null) candado.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) {
        return null;
    }

    @Override public boolean orden(int cual, boolean encender) {
        try {
            if (!encender) {
                Apps.inicio(this);
                return true;
            }
            if (Apps.abrir(this, cual)) return true;
            registro(Apps.LISTA[cual][0] + " no está instalada");
        } catch (RuntimeException e) {
            registro("No pude cumplir la orden: " + e);
        }
        return false;
    }

    @Override public void registro(String linea) {
        Log.i(TAG, linea);
        synchronized (ultimas) {
            ultimas.addFirst(new SimpleDateFormat("HH:mm:ss", Locale.ROOT).format(new Date()) + "  " + linea);
            while (ultimas.size() > 14) ultimas.removeLast();
        }
    }
}
