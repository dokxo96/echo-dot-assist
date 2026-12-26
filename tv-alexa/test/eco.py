#!/usr/bin/env python3
"""Hace de Echo ante los enchufes emulados: los busca por SSDP, lee su descripción, los enciende y apaga.

Compila y corre test/Banco en la PC. Con la IP de una TV (eco.py 192.168.1.88) solo busca y lee: no abre nada.
"""
import pathlib, re, socket, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request
import xml.etree.ElementTree as ET

AQUI = pathlib.Path(__file__).resolve().parent
PUERTO = 1900


def buscar(st, destino, espera=1.5):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(espera)
    s.sendto((f'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\n'
              f'MX: 3\r\nST: {st}\r\n\r\n').encode(), (destino, PUERTO))
    r = []
    try:
        while True:
            t = s.recv(4096).decode()
            if "Socket-1_0-" in t:
                r.append(re.search(r"LOCATION: (\S+)", t)[1])
    except socket.timeout:
        return r


def nombre(url):
    x = ET.fromstring(urllib.request.urlopen(url, timeout=5).read())
    return x.find(".//{*}friendlyName").text


def soap(url, accion, cuerpo=""):
    p = urllib.request.Request(
        url.replace("/setup.xml", "/upnp/control/basicevent1"),
        data=(f'<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>'
              f'<u:{accion} xmlns:u="urn:Belkin:service:basicevent:1">{cuerpo}</u:{accion}>'
              f'</s:Body></s:Envelope>').encode(),
        headers={"SOAPACTION": f'"urn:Belkin:service:basicevent:1#{accion}"', "Content-Type": "text/xml"})
    x = ET.fromstring(urllib.request.urlopen(p, timeout=5).read())
    return x.find(".//BinaryState").text


def main():
    if len(sys.argv) > 1:
        urls = buscar("urn:Belkin:device:**", sys.argv[1], 3)
        for u in urls:
            print(nombre(u), u)
        sys.exit(not urls)
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["javac", "-encoding", "UTF-8", "-d", d, str(AQUI / "com/dokxo/voztv/Banco.java"),
                        str(AQUI.parent / "src/com/dokxo/voztv/Wemo.java")], check=True)
        b = subprocess.Popen(["java", "-cp", d, "com.dokxo.voztv.Banco", str(PUERTO)], stdout=subprocess.PIPE,
                             text=True)
        reloj = threading.Timer(60, b.kill)  # sin una IPv4 privada nunca está listo
        reloj.start()
        try:
            while "Listo en" not in b.stdout.readline():
                assert b.poll() is None
            for st in ("urn:Belkin:device:**", "upnp:rootdevice", "ssdp:all"):
                urls = sorted(buscar(st, "239.255.255.250"))
                assert len(urls) == 2, (st, urls)
            assert buscar("urn:schemas-upnp-org:device:MediaRenderer:1", "239.255.255.250") == []
            assert [nombre(u) for u in urls] == ["HBO", "A & B"]
            uno, dos = urls
            assert soap(uno, "GetBinaryState") == "0"
            assert soap(uno, "SetBinaryState", "<BinaryState>1</BinaryState>") == "1"
            assert soap(uno, "GetBinaryState") == "1"
            assert soap(dos, "SetBinaryState", "<BinaryState>1</BinaryState>") == "1"
            assert soap(uno, "GetBinaryState") == "0", "solo una app delante"
            assert soap(dos, "SetBinaryState", "<BinaryState>0</BinaryState>") == "0"
            try:
                soap(uno, "SetBinaryState", "<BinaryState>x</BinaryState>")
                raise AssertionError("aceptó un valor inválido")
            except urllib.error.HTTPError as e:
                assert e.code == 400
            # una conexión muda no deja el enchufe colgado
            h, p = re.match(r"http://([^:]+):(\d+)", uno).groups()
            mudo = socket.create_connection((h, int(p)))
            time.sleep(0.2)
            assert nombre(uno) == "HBO"
            mudo.close()
        finally:
            reloj.cancel()
            b.terminate()
            salida = b.stdout.read()
        ordenes = [l for l in salida.splitlines() if l.startswith("ORDEN")]
        assert ordenes == ["ORDEN 0 true", "ORDEN 1 true", "ORDEN 1 false"], ordenes
    print("ok")


main()
