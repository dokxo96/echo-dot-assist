// Grabación por movimiento, subida a la nube con rclone (Google Drive u otro).
//
// La cámara sigue sin internet: quien sube es esta máquina. Tres procesos de ffmpeg leen el stream de go2rtc en
// 127.0.0.1 (una sola conexión a la cámara, la de go2rtc):
//  - el segmentador copia el video sin recomprimir en trozos de SEG segundos (MPEG-TS), siempre. Así hay "antes":
//    al detectar movimiento, el clip empieza `pre` segundos atrás con los trozos ya grabados.
//  - el detector saca 2 imágenes por segundo de 160 px de ancho en grises; aquí se compara cada una con la anterior.
//    Hay movimiento cuando cambia más que `sensitivity` de los píxeles (un 2 % por defecto). Barato en CPU: en el
//    N100 o el M2, bastante menos de un núcleo.
//  - al cerrar un clip, ffmpeg une sus trozos en un MP4 (sin recomprimir) y rclone lo mueve a la nube, que borra
//    la copia local solo cuando la subida terminó bien.
// Lo que no se pudo subir se reintenta cada minuto y, si se acumula más de `maxLocalMB`, se borra primero lo más
// viejo: el disco de la Mac no se llena aunque falte internet.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SEG = 2 // segundos por trozo
const W = 160 // ancho del cuadro de detección
const FPS = 2

// Hora local de esta máquina, no UTC: la carpeta del día y la hora del clip son las que ve quien vive ahí
// (en México, UTC daría 6 horas de más y los clips de la noche en el día siguiente).
function localStamp(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

export function createRecorder(opts, log = console.log) {
  const o = {
    enabled: false,
    remote: '', // p. ej. "drive:Camara"
    pre: 5,
    post: 10,
    maxClip: 120,
    sensitivity: 0.02,
    keepDays: 30,
    maxLocalMB: 2000,
    ffmpeg: 'ffmpeg',
    rclone: 'rclone',
    ...opts,
  }
  const segDir = join(o.dir, 'segments')
  const clipDir = join(o.dir, 'clips')
  mkdirSync(segDir, { recursive: true })
  mkdirSync(clipDir, { recursive: true })

  const st = {
    enabled: false,
    motion: false,
    level: 0,
    clipStart: null,
    lastMotion: 0,
    clips: 0,
    uploaded: 0,
    lastClip: null,
    lastUpload: null,
    pending: 0,
    error: '',
    lastFrame: 0, // último video que llegó al detector: el puente reinicia go2rtc si deja de llegar
    held: false, // en pausa por la prueba de topes: el movimiento de la propia cámara no es un intruso
  }
  const procs = []
  const lastLogged = {} // por proceso
  let uploading = false
  let timers = []

  function run(args, name, onData) {
    const p = spawn(o.ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => (err = (err + d).slice(-400)))
    if (onData) p.stdout.on('data', onData)
    p.on('error', (e) => {
      st.error = e.code === 'ENOENT' ? `no encuentro ${o.ffmpeg}: instala ffmpeg` : e.message
    })
    p.on('exit', (code) => {
      const i = procs.indexOf(p)
      if (i >= 0) procs.splice(i, 1)
      if (!st.enabled) return
      if (code) {
        st.error = `${name}: ${err.trim().split('\n').pop() || `salió con ${code}`}`
        // Al log, sin repetir el mismo cada 3 s mientras la cámara no responde.
        if (st.error !== lastLogged[name]) console.error(`grabación: ${st.error}`)
        lastLogged[name] = st.error
      } else lastLogged[name] = ''
      setTimeout(() => st.enabled && start(name), 3000) // la cámara se reinicia o se cae el Wi-Fi: reintentar
    })
    procs.push(p)
    return p
  }

  function start(which) {
    if (which === 'segmentador') {
      run(
        [
          '-rtsp_transport', 'tcp', '-i', o.input,
          '-map', '0:v', '-map', '0:a?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '64k',
          '-f', 'segment', '-segment_time', String(SEG), '-reset_timestamps', '1', '-strftime', '1',
          join(segDir, '%s.ts'),
        ],
        'segmentador',
      )
    } else {
      // Cuadros grises de W x H, uno tras otro: se parten por tamaño cuando se conoce H (de la primera línea de
      // ffmpeg no: se fija la altura con un aspecto 16:9 forzado, que basta para comparar).
      const H = Math.round((W * 9) / 16)
      let buf = Buffer.alloc(0)
      let prev = null
      run(
        ['-rtsp_transport', 'tcp', '-i', o.input, '-an', '-vf', `fps=${FPS},scale=${W}:${H},format=gray`, '-f', 'rawvideo', 'pipe:1'],
        'detector',
        (d) => {
          st.lastFrame = Date.now()
          buf = Buffer.concat([buf, d])
          while (buf.length >= W * H) {
            const frame = buf.subarray(0, W * H)
            buf = buf.subarray(W * H)
            if (prev) judge(prev, frame)
            prev = Buffer.from(frame)
          }
        },
      )
    }
  }

  // Un píxel "cambió" si su brillo se movió más de 25 de 255: el ruido del sensor de noche queda por debajo.
  function judge(a, b) {
    if (st.held) return
    let n = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 25) n++
    const level = n / a.length
    st.level = Math.round(level * 1000) / 1000
    const now = Date.now()
    if (level >= o.sensitivity) {
      st.lastMotion = now
      if (!st.motion) {
        st.motion = true
        st.clipStart = now - o.pre * 1000
        log(`movimiento (${(level * 100).toFixed(1)} %)`)
      }
    }
    if (st.motion && (now - st.lastMotion > o.post * 1000 || now - st.clipStart > o.maxClip * 1000)) {
      const from = st.clipStart
      st.motion = false
      st.clipStart = null
      // El último trozo se está escribiendo todavía: se espera a que se cierre.
      setTimeout(() => void makeClip(from, now), (SEG + 1) * 1000)
    }
  }

  function segments() {
    return readdirSync(segDir)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => ({ f, t: Number(f.slice(0, -3)) * 1000 }))
      .sort((x, y) => x.t - y.t)
  }

  async function makeClip(from, to) {
    const list = segments().filter((s) => s.t + SEG * 1000 >= from && s.t <= to)
    if (!list.length) return
    const name = localStamp(from)
    const txt = join(clipDir, `${name}.txt`)
    const mp4 = join(clipDir, `${name}.mp4`)
    writeFileSync(txt, list.map((s) => `file '${join(segDir, s.f)}'`).join('\n'))
    const ok = await new Promise((res) => {
      const p = spawn(o.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', txt, '-c', 'copy', '-movflags', '+faststart', '-y', mp4])
      p.on('exit', (c) => res(c === 0))
      p.on('error', () => res(false))
    })
    rmSync(txt, { force: true })
    if (!ok) {
      st.error = 'no pude unir el clip'
      return
    }
    st.clips++
    st.lastClip = `${name}.mp4`
    log(`clip ${name}.mp4 (${list.length * SEG} s)`)
    void upload()
  }

  function rclone(args) {
    return new Promise((res) => {
      const p = spawn(o.rclone, args, { stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      p.stderr.on('data', (d) => (err = (err + d).slice(-400)))
      p.on('exit', (c) => res(c === 0 ? '' : err.trim().split('\n').pop() || `rclone salió con ${c}`))
      p.on('error', (e) => res(e.code === 'ENOENT' ? `no encuentro ${o.rclone}: instala rclone` : e.message))
    })
  }

  // Un clip a la vez, al día que le toca: "<remote>/2026-12-11/2026-12-11T20-30-05.mp4".
  async function upload() {
    if (uploading || !o.remote) return
    uploading = true
    try {
      for (;;) {
        const files = readdirSync(clipDir).filter((f) => f.endsWith('.mp4')).sort()
        st.pending = files.length
        if (!files.length) break
        const f = files[0]
        // moveto con el nombre completo: "move archivo carpeta" dejó en Google Drive un archivo llamado como la
        // carpeta (la fecha) en vez de la carpeta con el clip dentro.
        const dest = `${o.remote.replace(/\/$/, '')}/${f.slice(0, 10)}/${f}`
        const e = await rclone(['moveto', join(clipDir, f), dest])
        if (e) {
          st.error = `subida: ${e}`
          break
        }
        st.uploaded++
        st.lastUpload = f
        st.error = ''
      }
    } finally {
      uploading = false
      st.pending = readdirSync(clipDir).filter((f) => f.endsWith('.mp4')).length
    }
  }

  // Cada minuto: trozos viejos fuera (bastan los últimos maxClip + pre), reintento de subidas, tope de disco.
  function upkeep() {
    const keep = Date.now() - (o.maxClip + o.pre + o.post + 30) * 1000
    for (const s of segments()) if (s.t < keep && !st.motion) rmSync(join(segDir, s.f), { force: true })
    const clips = readdirSync(clipDir).filter((f) => f.endsWith('.mp4')).sort()
    let total = clips.reduce((n, f) => n + statSync(join(clipDir, f)).size, 0)
    while (total > o.maxLocalMB * 1e6 && clips.length) {
      const f = clips.shift()
      total -= statSync(join(clipDir, f)).size
      rmSync(join(clipDir, f), { force: true })
      log(`sin espacio: borré ${f} sin subirlo`)
    }
    void upload()
  }

  // Una vez al día: en la nube se borra lo que tenga más de keepDays días.
  async function retention() {
    if (!o.remote || !o.keepDays) return
    const e = await rclone(['delete', o.remote, '--min-age', `${o.keepDays}d`])
    if (!e) await rclone(['rmdirs', o.remote, '--leave-root'])
    else st.error = `limpieza: ${e}`
  }

  function setEnabled(on) {
    if (on === st.enabled) return
    st.enabled = on
    if (on) {
      for (const s of segments()) rmSync(join(segDir, s.f), { force: true }) // restos de la vez anterior
      st.error = o.remote ? '' : 'falta "remote" en config.json (p. ej. "drive:Camara")'
      start('segmentador')
      start('detector')
      timers = [setInterval(upkeep, 60_000), setInterval(() => void retention(), 24 * 3600_000)]
      void retention()
      log('grabación por movimiento encendida')
    } else {
      for (const p of [...procs]) p.kill()
      timers.forEach(clearInterval)
      st.motion = false
      st.clipStart = null
      for (const s of segments()) rmSync(join(segDir, s.f), { force: true })
      log('grabación por movimiento apagada')
    }
  }

  process.on('exit', () => procs.forEach((p) => p.kill()))
  if (!existsSync(o.dir)) mkdirSync(o.dir, { recursive: true })
  setEnabled(Boolean(o.enabled))

  return {
    status: () => ({ ...st, remote: o.remote, keepDays: o.keepDays, sensitivity: o.sensitivity }),
    setEnabled,
    // Pausa sin tocar la configuración guardada; un clip que había empezado se descarta.
    hold(on) {
      st.held = Boolean(on)
      if (on) {
        st.motion = false
        st.clipStart = null
      }
    },
  }
}
