package com.dokxo.voztv;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Handler;
import android.os.Looper;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;

/**
 * El dispositivo Matter "Sala": arranca el programa de matter/, cumple lo que pide y le cuenta el volumen y si la
 * TV está encendida. Las líneas que se cruzan están descritas en matter/src/main.rs.
 */
final class Sala extends BroadcastReceiver implements Runnable {
    private static final String VOLUMEN = "android.media.VOLUME_CHANGED_ACTION";
    private static volatile Sala actual;
    private static volatile String codigo = "";
    private static volatile boolean emparejada;

    private final VozService servicio;
    private final Handler principal = new Handler(Looper.getMainLooper());
    private volatile boolean activa = true;
    private Process proceso;

    Sala(VozService s) {
        servicio = s;
    }

    static String ayuda() {
        if (emparejada) return "Sala: di «Alexa, baja la sala al 40 por ciento» o «Alexa, apaga la sala».";
        if (codigo.isEmpty()) return "Sala: arrancando…";
        return "Sala: en la app de Alexa agrega un dispositivo Matter con el código " + codigo + ".";
    }

    /** La pantalla negra apareció o se fue. */
    static void cambio() {
        Sala s = actual;
        if (s != null) s.contar();
    }

    void iniciar() {
        actual = this;
        if (Tv.encendida()) Tv.silencio(servicio, false);
        servicio.registerReceiver(this, new IntentFilter(VOLUMEN));
        new Thread(this, "sala").start();
    }

    void detener() {
        activa = false;
        actual = null;
        servicio.unregisterReceiver(this);
        synchronized (this) {
            if (proceso != null) proceso.destroy();
        }
    }

    @Override public void onReceive(Context c, Intent i) {
        contar();
    }

    /** Mantiene vivo el programa. Puede no arrancar a la primera: otra app de la TV también usa el puerto de mDNS. */
    @Override public void run() {
        long espera = 5000;
        while (activa) {
            long desde = System.currentTimeMillis();
            try {
                Process p = new ProcessBuilder(new File(servicio.getApplicationInfo().nativeLibraryDir, "libsala.so")
                    .getPath(), new File(servicio.getFilesDir(), "sala").getPath()).redirectErrorStream(true).start();
                synchronized (this) {
                    proceso = p;
                    if (!activa) p.destroy();
                }
                contar();
                BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), "UTF-8"));
                for (String l; (l = r.readLine()) != null; ) entender(l);
            } catch (IOException e) {
                servicio.registro("Sala: " + e);
            }
            if (!activa) return;
            if (System.currentTimeMillis() - desde > 60000) espera = 5000;
            servicio.registro("Sala se detuvo; la arranco otra vez en " + espera / 1000 + " s");
            try {
                Thread.sleep(espera);
            } catch (InterruptedException e) {
                return;
            }
            espera = Math.min(espera * 2, 60000);
        }
    }

    private void entender(String l) {
        if (l.startsWith("codigo ")) {
            codigo = l.substring(7);
        } else if (l.startsWith("emparejada ")) {
            emparejada = l.endsWith("1");
            servicio.registro(emparejada ? "Sala: lista en Alexa" : "Sala: sin agregar, código " + codigo);
        } else if (l.equals("encender") || l.equals("apagar") || l.matches("volumen \\d{1,3}")) {
            final String orden = l;
            principal.post(new Runnable() {
                @Override public void run() {
                    cumplir(orden);
                }
            });
        } else {
            servicio.registro("Sala: " + l);
        }
    }

    private void cumplir(String orden) {
        servicio.registro("Alexa pide a la sala: " + orden);
        try {
            if (orden.equals("encender")) Tv.encender();
            else if (orden.equals("apagar")) Tv.apagar(servicio);
            else Tv.volumen(servicio, Integer.parseInt(orden.substring(8)));
        } catch (RuntimeException e) {
            servicio.registro("No pude: " + e);
        }
    }

    private void contar() {
        boolean encendida = Tv.encendida();
        String s = "encendida " + (encendida ? 1 : 0) + "\n";
        // Con la pantalla negra el volumen es 0 por el silencio, y no el que tendrá al volver
        if (encendida) s += "volumen " + Tv.volumen(servicio) + "\n";
        synchronized (this) {
            if (proceso == null) return;
            try {
                OutputStream o = proceso.getOutputStream();
                o.write(s.getBytes("UTF-8"));
                o.flush();
            } catch (IOException e) {
                // El programa terminó; run() lo arranca de nuevo y vuelve a contar
            }
        }
    }
}
