package com.dokxo.voztv;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Locale;

/**
 * Enchufes Belkin WeMo emulados: el Echo los busca por SSDP (UDP 1900) y los enciende o apaga por HTTP.
 * Se usa WeMo y no Philips Hue porque Alexa solo acepta un puente Hue en el puerto 80, que Android reserva
 * al sistema; a un WeMo le habla en el puerto que este anuncie. No usa nada de Android: se prueba en la PC.
 */
final class Wemo {
    interface Oyente {
        /** Orden recibida. Devuelve false si no se pudo cumplir. */
        boolean orden(int dispositivo, boolean encender);

        void registro(String linea);
    }

    static final int PUERTO_BASE = 49160;
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final String GRUPO = "239.255.255.250";
    private static final String[] BUSQUEDAS = {
        "urn:Belkin:device:**", "urn:Belkin:service:basicevent:1", "upnp:rootdevice", "ssdp:all"};
    private static final int MAX_PETICION = 16 * 1024;
    private static final int REVISAR_RED_MS = 15000;

    private final String[] nombres;
    private final Oyente oyente;
    private final int puertoSsdp;
    private final ServerSocket[] servidores;
    private final boolean[] estado;
    private volatile boolean activo;
    private volatile MulticastSocket ssdp;

    Wemo(String[] nombres, int puertoSsdp, Oyente oyente) {
        this.nombres = nombres;
        this.oyente = oyente;
        this.puertoSsdp = puertoSsdp;
        servidores = new ServerSocket[nombres.length];
        estado = new boolean[nombres.length];
    }

    void iniciar() throws IOException {
        activo = true;
        try {
            for (int i = 0; i < nombres.length; i++) {
                ServerSocket s = new ServerSocket();
                servidores[i] = s;
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(PUERTO_BASE + i));
            }
        } catch (IOException e) {
            detener();
            throw e;
        }
        for (int i = 0; i < nombres.length; i++) {
            final int n = i;
            new Thread("wemo-" + i) {
                @Override public void run() { atender(n); }
            }.start();
        }
        new Thread("ssdp") {
            @Override public void run() { escuchar(); }
        }.start();
    }

    void detener() {
        activo = false;
        for (ServerSocket s : servidores) {
            try {
                if (s != null) s.close();
            } catch (IOException ignorado) { }
        }
        MulticastSocket m = ssdp;
        if (m != null) m.close();
    }

    /** La IPv4 privada de la TV, o null sin red. */
    static InetAddress ipLocal() {
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                // p2p es Wi-Fi Direct (enviar pantalla): el Echo no está en esa red
                if (!ni.isUp() || ni.isLoopback() || ni.getName().startsWith("p2p")) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (a instanceof Inet4Address && a.isSiteLocalAddress()) return a;
                }
            }
        } catch (IOException ignorado) { }
        return null;
    }

    static String serie(String nombre) {
        try {
            byte[] h = MessageDigest.getInstance("SHA-1").digest(("voztv:" + nombre).getBytes(UTF8));
            StringBuilder s = new StringBuilder();
            for (int i = 0; i < 7; i++) s.append(String.format(Locale.ROOT, "%02x", h[i] & 0xff));
            return s.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    // ---- Descubrimiento ----

    private void escuchar() {
        while (activo) {
            InetAddress ip = ipLocal();
            if (ip == null) {
                dormir(3000);
                continue;
            }
            try {
                // MulticastSocket comparte el puerto 1900 (SO_REUSEADDR) con el DLNA de la TV
                MulticastSocket s = new MulticastSocket(puertoSsdp);
                ssdp = s;
                if (!activo) { s.close(); return; }
                s.setSoTimeout(REVISAR_RED_MS);
                s.joinGroup(new InetSocketAddress(GRUPO, puertoSsdp), NetworkInterface.getByInetAddress(ip));
                oyente.registro("Listo en " + ip.getHostAddress());
                long revisar = System.nanoTime();
                byte[] b = new byte[2048];
                while (activo) {
                    try {
                        DatagramPacket p = new DatagramPacket(b, b.length);
                        s.receive(p);
                        contestar(s, p, ip);
                    } catch (SocketTimeoutException ignorado) { }
                    if (System.nanoTime() - revisar > REVISAR_RED_MS * 1000000L) {
                        revisar = System.nanoTime();
                        if (!ip.equals(ipLocal())) break;
                    }
                }
                s.close();
            } catch (IOException e) {
                MulticastSocket s = ssdp;
                if (s != null) s.close();
                if (activo) {
                    oyente.registro("Red: " + e);
                    dormir(3000);
                }
            }
        }
    }

    private void contestar(MulticastSocket s, DatagramPacket p, InetAddress ip) throws IOException {
        if (!p.getAddress().isSiteLocalAddress()) return;
        String st = buscado(new String(p.getData(), p.getOffset(), p.getLength(), UTF8));
        if (st == null) return;
        oyente.registro("Búsqueda de " + p.getAddress().getHostAddress() + " (" + st + ")");
        for (int i = 0; i < nombres.length; i++) {
            byte[] r = respuestaSsdp(st, ip.getHostAddress(), PUERTO_BASE + i, serie(nombres[i])).getBytes(UTF8);
            s.send(new DatagramPacket(r, r.length, p.getSocketAddress()));
            dormir(20);
        }
    }

    /** Lo que busca un M-SEARCH, si nos toca contestarlo; si no, null. */
    static String buscado(String m) {
        if (!m.startsWith("M-SEARCH") || !m.toLowerCase(Locale.ROOT).contains("ssdp:discover")) return null;
        for (String linea : m.split("\r?\n")) {
            if (!linea.regionMatches(true, 0, "ST:", 0, 3)) continue;
            String v = linea.substring(3).trim();
            for (String b : BUSQUEDAS) if (b.equalsIgnoreCase(v)) return b;
        }
        return null;
    }

    static String respuestaSsdp(String st, String ip, int puerto, String serie) {
        return "HTTP/1.1 200 OK\r\n"
            + "CACHE-CONTROL: max-age=86400\r\n"
            + "EXT:\r\n"
            + "LOCATION: http://" + ip + ":" + puerto + "/setup.xml\r\n"
            + "OPT: \"http://schemas.upnp.org/upnp/1/0/\"; ns=01\r\n"
            + "01-NLS: " + java.util.UUID.randomUUID() + "\r\n"
            + "SERVER: Unspecified, UPnP/1.0, Unspecified\r\n"
            + "ST: " + st + "\r\n"
            + "USN: uuid:Socket-1_0-" + serie + "::" + st + "\r\n"
            + "X-User-Agent: redsonic\r\n\r\n";
    }

    // ---- Control ----

    private void atender(int n) {
        while (activo) {
            Socket c = null;
            try {
                c = servidores[n].accept();
                c.setSoTimeout(4000);
                if (c.getInetAddress().isSiteLocalAddress()) {
                    String r = responder(n, leer(c.getInputStream()), c.getInetAddress().getHostAddress());
                    c.getOutputStream().write(r.getBytes(UTF8));
                    c.getOutputStream().flush();
                }
            } catch (IOException e) {
                if (activo && c == null) dormir(500);
            } finally {
                try {
                    if (c != null) c.close();
                } catch (IOException ignorado) { }
            }
        }
    }

    /** Una petición entera: cabeceras y el cuerpo que anuncie Content-Length. */
    static String leer(InputStream in) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        int fin = -1, largo = 0;
        long limite = System.nanoTime() + 8000000000L;
        byte[] b = new byte[2048];
        while (fin < 0 || o.size() < fin + largo) {
            int k = in.read(b);
            if (k < 0) break;
            o.write(b, 0, k);
            if (o.size() > MAX_PETICION || System.nanoTime() > limite) throw new IOException("petición excesiva");
            if (fin < 0) {
                String t = new String(o.toByteArray(), Charset.forName("ISO-8859-1"));
                int f = t.indexOf("\r\n\r\n");
                if (f < 0) continue;
                fin = f + 4;
                for (String l : t.substring(0, f).split("\r\n")) {
                    if (l.regionMatches(true, 0, "Content-Length:", 0, 15)) {
                        try {
                            largo = Integer.parseInt(l.substring(15).trim());
                        } catch (NumberFormatException e) {
                            throw new IOException("Content-Length");
                        }
                        if (largo < 0 || largo > MAX_PETICION) throw new IOException("Content-Length");
                    }
                }
            }
        }
        return new String(o.toByteArray(), UTF8);
    }

    String responder(int n, String m, String de) {
        String primera = m.split("\r?\n", 2)[0];
        if (primera.startsWith("GET /setup.xml")) {
            oyente.registro(de + " pidió los datos de " + nombres[n]);
            return http("200 OK", setup(nombres[n]));
        }
        if (primera.startsWith("GET /eventservice.xml")) return http("200 OK", SERVICIO);
        if (primera.startsWith("POST /upnp/control/basicevent1")) {
            if (m.contains("SetBinaryState")) {
                boolean si = m.contains("<BinaryState>1");
                if (!si && !m.contains("<BinaryState>0")) return http("400 Bad Request", "");
                oyente.registro(de + ": " + (si ? "enciende " : "apaga ") + nombres[n]);
                if (!oyente.orden(n, si)) return http("500 Internal Server Error", "");
                synchronized (estado) {
                    // En la TV solo hay una app delante
                    if (si) java.util.Arrays.fill(estado, false);
                    estado[n] = si;
                }
                return http("200 OK", soap("Set", "BinaryState", si ? "1" : "0"));
            }
            if (m.contains("GetBinaryState")) {
                synchronized (estado) {
                    return http("200 OK", soap("Get", "BinaryState", estado[n] ? "1" : "0"));
                }
            }
            if (m.contains("GetFriendlyName")) return http("200 OK", soap("Get", "FriendlyName", xml(nombres[n])));
        }
        return http("404 Not Found", "");
    }

    static String http(String codigo, String cuerpo) {
        return "HTTP/1.1 " + codigo + "\r\n"
            + "CONTENT-LENGTH: " + cuerpo.getBytes(UTF8).length + "\r\n"
            + "CONTENT-TYPE: text/xml; charset=\"utf-8\"\r\n"
            + "SERVER: Unspecified, UPnP/1.0, Unspecified\r\n"
            + "X-User-Agent: redsonic\r\n"
            + "CONNECTION: close\r\n\r\n" + cuerpo;
    }

    static String soap(String accion, String tipo, String valor) {
        String r = accion + tipo + "Response";
        return "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" "
            + "s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>"
            + "<u:" + r + " xmlns:u=\"urn:Belkin:service:basicevent:1\">"
            + "<" + tipo + ">" + valor + "</" + tipo + "></u:" + r + "></s:Body></s:Envelope>";
    }

    static String setup(String nombre) {
        String serie = serie(nombre);
        return "<?xml version=\"1.0\"?><root xmlns=\"urn:Belkin:device-1-0\">"
            + "<specVersion><major>1</major><minor>0</minor></specVersion><device>"
            + "<deviceType>urn:Belkin:device:controllee:1</deviceType>"
            + "<friendlyName>" + xml(nombre) + "</friendlyName>"
            + "<manufacturer>Belkin International Inc.</manufacturer>"
            + "<modelName>Emulated Socket</modelName><modelNumber>3.1415</modelNumber>"
            + "<serialNumber>" + serie + "</serialNumber><UDN>uuid:Socket-1_0-" + serie + "</UDN>"
            + "<binaryState>0</binaryState><serviceList><service>"
            + "<serviceType>urn:Belkin:service:basicevent:1</serviceType>"
            + "<serviceId>urn:Belkin:serviceId:basicevent1</serviceId>"
            + "<controlURL>/upnp/control/basicevent1</controlURL>"
            + "<eventSubURL>/upnp/event/basicevent1</eventSubURL>"
            + "<SCPDURL>/eventservice.xml</SCPDURL></service></serviceList></device></root>";
    }

    private static final String SERVICIO = "<scpd xmlns=\"urn:Belkin:service-1-0\"><actionList>"
        + accion("SetBinaryState", "in") + accion("GetBinaryState", "out")
        + "</actionList><serviceStateTable><stateVariable sendEvents=\"yes\"><name>BinaryState</name>"
        + "<dataType>Boolean</dataType><defaultValue>0</defaultValue></stateVariable></serviceStateTable></scpd>";

    private static String accion(String nombre, String sentido) {
        return "<action><name>" + nombre + "</name><argumentList><argument><retval/><name>BinaryState</name>"
            + "<relatedStateVariable>BinaryState</relatedStateVariable><direction>" + sentido
            + "</direction></argument></argumentList></action>";
    }

    private static String xml(String s) {
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
    }

    private static void dormir(int ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignorado) { }
    }
}
