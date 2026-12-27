// Cómo va el puente en el teléfono: si responde, cuánto gasta y cuántas veces se ha reiniciado.
//   node estado.mjs
// Lee /proc de sus propios procesos: Android no deja ver la carga total ni la de otras apps.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CAM = join(dirname(fileURLToPath(import.meta.url)), '..')
const cfg = JSON.parse(readFileSync(join(CAM, 'config.json'), 'utf8'))
const port = cfg.port ?? 8090
const SECS = 5
const HZ = 100 // tics por segundo de /proc/<pid>/stat, igual en todo Android

function procs() {
  const out = new Map()
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
      const name = args.some((a) => a.endsWith('/bridge.mjs'))
        ? 'puente'
        : /(^|\/)(go2rtc|ffmpeg)$/.exec(args[0])?.[2]
      if (!name) continue
      // El nombre del programa va entre paréntesis y puede tener espacios: se cuenta desde el último ")".
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const kb = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0)
      out.set(pid, { name, ticks: Number(f[11]) + Number(f[12]), mb: Math.round(kb / 1024) })
    } catch {
      // terminó mientras se leía, o es de otra app
    }
  }
  return out
}

const a = procs()
await new Promise((r) => setTimeout(r, SECS * 1000))
const b = procs()

let status = null
try {
  const r = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { Authorization: `Bearer ${cfg.token}` } })
  if (r.ok) status = await r.json()
} catch {
  // no responde: se dice abajo
}

// Pide video de verdad: que go2rtc responda no quiere decir que la cámara mande imagen.
const probe = spawnSync(
  'ffprobe',
  ['-v', 'error', '-rtsp_transport', 'tcp', '-select_streams', 'v', '-show_entries', 'stream=codec_name,width,height',
    '-of', 'csv=p=0', `rtsp://127.0.0.1:${cfg.rtspLocal ?? 8554}/cam`],
  { encoding: 'utf8', timeout: 20_000 },
)
const video = probe.stdout?.trim().split('\n')[0]

console.log(status ? 'Puente: funcionando' : 'Puente: NO responde')
console.log(video ? `Video: sí (${video})` : 'Video: NO llega imagen de la cámara')
console.log(status?.ptz ? 'Mover la cámara: sí' : 'Mover la cámara: no (o aún la busca)')
for (const [pid, p] of b) {
  const cpu = a.has(pid) ? Math.round(((p.ticks - a.get(pid).ticks) / HZ / SECS) * 100) : 0
  console.log(`  ${p.name}: ${cpu} % de un núcleo, ${p.mb} MB`)
}

const starts = [join(CAM, 'android.log.1'), join(CAM, 'android.log')]
  .filter((f) => existsSync(f))
  .flatMap((f) => readFileSync(f, 'utf8').match(/^== .* arranca el puente$/gm) ?? [])
if (starts.length) console.log(`Arranques: ${starts.length}. El último: ${starts.at(-1).slice(3, 22)}`)

const ips = Object.values(networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal)
for (const i of ips) console.log(`Ábrelo en: http://${i.address}:${port}`)
console.log(`Token: ${cfg.token ?? '(aún no hay)'}`)
if (!status) console.log(`Registro: tail -30 ${join(CAM, 'android.log')}`)
