// Un controlador Matter de verdad (matter.js) empareja "Sala" y le pide lo que le pediría Alexa.
//   npm install @matter/main@0.18 @matter/nodejs@0.18 @project-chip/matter.js@0.18
//   node matter.mjs <programa sala>    arranca el programa y hace el papel de la TV. Usa los puertos 5540 y 5353, y
//                                      hace falta IPv6
//   node matter.mjs 1234-567-8901      contra la TV, con el código que muestra: cambia el volumen, la apaga y la
//                                      enciende, lo deja como estaba y la vuelve a dejar sin agregar
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { Environment, Logger } from "@matter/main";
import "@matter/nodejs";
import { ManualPairingCodeCodec } from "@matter/main/types";
import { OnOff, LevelControl } from "@matter/main/clusters";
import { CommissioningController } from "@project-chip/matter.js";
Logger.level = "warn";
const [bin, ...pre] = process.argv.slice(2);
const dir = mkdtempSync(tmpdir() + "/sala-");
const real = /^\d{4}-\d{3}-\d{4}$/.test(bin);
const lineas = []; let p;
const args = [...pre, dir + "/tv"];
function arranca() {
  p = spawn(bin, args, { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, RUST_LOG: process.env.RUST_LOG ?? "warn" } });
  p.on("exit", c => console.log("sala termina", c));
  createInterface({ input: p.stdout }).on("line", l => { console.log("  sala>", l); lineas.push(l); });
}
const di = l => p.stdin.write(l + "\n");
const espera = ms => new Promise(r => setTimeout(r, ms));
async function hasta(f, que, ms = 90000) { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error("no llegó: " + que); await espera(50); } }
const desde = async (que, accion, ms) => { lineas.length = 0; await accion(); await hasta(() => lineas.includes(que), que, ms); await espera(700); console.log("ok", que, "|", lineas.join(", ")); return [...lineas]; };
const igual = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(JSON.stringify(a) + " != " + JSON.stringify(b)); };
let codigo = bin;
if (!real) {
  arranca(); di("encendida 1"); di("volumen 70");
  await hasta(() => lineas.some(l => l.startsWith("codigo")), "codigo");
  codigo = lineas.find(l => l.startsWith("codigo")).slice(7);
}
const env = Environment.default; env.vars.set("storage.path", dir + "/controlador");
const c = new CommissioningController({ environment: { environment: env, id: "prueba" }, autoConnect: false, adminFabricLabel: "prueba" });
await c.start();
const { shortDiscriminator, passcode } = ManualPairingCodeCodec.decode(codigo.replaceAll("-", ""));
const id = await c.commissionNode({ commissioning: { regulatoryLocation: 0, regulatoryCountryCode: "XX" }, discovery: { identifierData: { shortDiscriminator }, discoveryCapabilities: {} }, passcode });
if (!real) await hasta(() => lineas.includes("emparejada 1"), "emparejada 1");
const n = await c.getNode(id); if (!n.isConnected) { n.connect(); } await hasta(() => n.initialized || n.remoteInitializationDone || n.isConnected, "conexión");
await espera(2500);
const ep = n.getDevices()[0]; console.log("dispositivo", ep.number, ep.name, ep.deviceType);
igual(ep.number, 1); igual(ep.deviceType, 0x10b);
const oo = ep.getClusterClient(OnOff.Complete), lc = ep.getClusterClient(LevelControl.Complete);
const nivel = async () => Math.round((await lc.getCurrentLevelAttribute(true)) * 100 / 254);
const op = { transitionTime: 0, optionsMask: {}, optionsOverride: {} };
if (real) {
  const antes = await nivel(); console.log("volumen de la TV", antes, "encendida", await oo.getOnOffAttribute(true));
  const mira = async (que, f, bien) => { await f(); await espera(3000); const v = [await oo.getOnOffAttribute(true), await nivel()]; console.log(que, "->", ...v); igual(v, bien); };
  try {
    for (const v of [antes > 20 ? 20 : 25, antes]) await mira("volumen " + v, () => lc.moveToLevelWithOnOff({ level: Math.round(v * 2.54), ...op }), [true, v]);
    await mira("apagar", () => oo.off(), [false, antes]);
    await espera(5000);
    await mira("encender", () => oo.on(), [true, antes]);
    console.log("TODO OK");
  } finally { await n.decommission(); console.log("queda sin agregar"); }
  process.exit(0);
}
igual([await oo.getOnOffAttribute(true), await nivel()], [true, 70]);
for (const v of [40, 50, 60]) igual(await desde("volumen " + v, () => lc.moveToLevelWithOnOff({ level: Math.round(v * 2.54), ...op })), ["volumen " + v]);
igual(await desde("volumen 45", () => lc.moveToLevel({ level: Math.round(45 * 2.54), ...op })), ["volumen 45"]);
igual(await desde("volumen 0", () => lc.moveToLevelWithOnOff({ level: 1, ...op })), ["volumen 0"]);
igual(await oo.getOnOffAttribute(true), true);
await desde("volumen 30", () => lc.moveToLevelWithOnOff({ level: 76, ...op }));
igual(await desde("apagar", () => oo.off()), ["apagar"]); di("encendida 0"); await espera(300);
igual([await oo.getOnOffAttribute(true), await nivel()], [false, 30]);
igual(await desde("encender", () => oo.on()), ["encender"]); di("encendida 1"); await espera(300);
igual(await nivel(), 30);
di("encendida 0"); di("volumen 55"); await espera(300); igual([await oo.getOnOffAttribute(true), await nivel()], [false, 55]);
const l = await desde("encender", () => lc.moveToLevelWithOnOff({ level: 102, ...op })); if (!l.includes("volumen 40")) throw new Error("sin volumen");
// Reinicio de la app: no debe dar órdenes por su cuenta y sigue emparejada con el mismo código.
await espera(3500); p.stdin.end(); await espera(500); lineas.length = 0; arranca(); await hasta(() => lineas.includes("emparejada 1"), "emparejada 1"); await espera(1500);
igual([...lineas], ["codigo " + codigo, "emparejada 1"]);
di("encendida 1"); di("volumen 20");
// El controlador cierra su sesión al enterarse del reinicio: la primera orden puede perderse
const insiste = async f => { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i === 5) throw e; await espera(2000); } } };
await desde("volumen 65", () => insiste(() => lc.moveToLevelWithOnOff({ level: 165, ...op })), 120000);
console.log("TODO OK"); p.kill(); process.exit(0);
