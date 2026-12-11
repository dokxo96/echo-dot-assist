// Seguimiento automático hecho por el puente: la cámara no expone el suyo por la red local (la app cam720 lo
// cambia por la nube de Jooan), así que se hace aquí con ONVIF.
//  - un detector propio saca 4 imágenes por segundo de 160 x 90 en grises y compara cada una con la anterior;
//  - si lo que cambió queda lejos del centro, la cámara gira un pulso corto hacia allá y se para;
//  - mientras gira toda la imagen cambia: se ignoran los cuadros de ese momento y se empieza a comparar de nuevo;
//  - tras `returnAfter` segundos sin movimiento vuelve a la posición "casa" (una de las guardadas), si la hay.
import { spawn } from 'node:child_process'

const W = 160
const H = 90
const FPS = 4

export function createTracker(opts, ptz, log = console.log) {
  const o = {
    enabled: false,
    home: '', // token de la posición guardada a la que vuelve
    returnAfter: 60, // s sin movimiento
    sensitivity: 0.01, // fracción de píxeles que cambian
    deadZone: 0.3, // |centro| bajo esto: ya está centrado
    speed: 0.6,
    pulseMs: 400, // un pulso a speed; se alarga cuanto más lejos esté
    settleMs: 1200, // cuadros ignorados tras un pulso
    invertX: false,
    invertY: false,
    ffmpeg: 'ffmpeg',
    ...opts,
  }
  const st = { enabled: false, moves: 0, lastMove: null, lastMotion: 0, away: false, error: '', level: 0 }
  let proc = null
  let busy = false
  let ignoreUntil = 0
  let prev = null
  let homeTimer = null
  let pausedUntil = 0

  function start() {
    let buf = Buffer.alloc(0)
    prev = null
    const p = spawn(
      o.ffmpeg,
      ['-hide_banner', '-loglevel', 'error', '-rtsp_transport', 'tcp', '-i', o.input, '-an',
        '-vf', `fps=${FPS},scale=${W}:${H},format=gray`, '-f', 'rawvideo', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let err = ''
    p.stderr.on('data', (d) => (err = (err + d).slice(-400)))
    p.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d])
      while (buf.length >= W * H) {
        const frame = Buffer.from(buf.subarray(0, W * H))
        buf = buf.subarray(W * H)
        judge(frame)
      }
    })
    p.on('error', (e) => (st.error = e.code === 'ENOENT' ? `no encuentro ${o.ffmpeg}: instala ffmpeg` : e.message))
    p.on('exit', (code) => {
      if (proc === p) proc = null
      if (!st.enabled) return
      if (code) st.error = err.trim().split('\n').pop() || `ffmpeg salió con ${code}`
      setTimeout(() => st.enabled && !proc && (proc = start()), 3000)
    })
    return p
  }

  function judge(frame) {
    const now = Date.now()
    if (busy || now < ignoreUntil || now < pausedUntil) {
      prev = null
      return
    }
    const a = prev
    prev = frame
    if (!a) return
    let n = 0
    let sx = 0
    let sy = 0
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x
        if (Math.abs(a[i] - frame[i]) > 25) {
          n++
          sx += x
          sy += y
        }
      }
    }
    const level = n / (W * H)
    st.level = Math.round(level * 1000) / 1000
    // Casi toda la imagen cambió: luz que se prende, la cámara pasando a visión nocturna. No es alguien.
    if (level < o.sensitivity || level > 0.5) return
    st.lastMotion = now
    scheduleHome()
    // Centro de lo que cambió, de -1 (izquierda/arriba) a 1 (derecha/abajo).
    const cx = (sx / n / (W - 1)) * 2 - 1
    const cy = (sy / n / (H - 1)) * 2 - 1
    const dx = Math.abs(cx) > o.deadZone ? cx : 0
    const dy = Math.abs(cy) > o.deadZone ? cy : 0
    if (!dx && !dy) return
    void pulse(dx, dy)
  }

  async function pulse(dx, dy) {
    busy = true
    try {
      // ONVIF: x positivo gira a la derecha, y positivo sube; en la imagen y crece hacia abajo.
      const x = Math.sign(dx) * o.speed * (o.invertX ? -1 : 1)
      const y = -Math.sign(dy) * o.speed * (o.invertY ? -1 : 1)
      const far = Math.max(Math.abs(dx), Math.abs(dy))
      await ptz.move(dx ? x : 0, dy ? y : 0)
      await new Promise((r) => setTimeout(r, o.pulseMs * (0.5 + far)))
      await ptz.stop()
      st.moves++
      st.lastMove = new Date().toISOString()
      st.away = true
      st.error = ''
    } catch (e) {
      st.error = `mover: ${e.message}`
    } finally {
      ignoreUntil = Date.now() + o.settleMs
      busy = false
    }
  }

  function scheduleHome() {
    clearTimeout(homeTimer)
    if (!o.home) return
    homeTimer = setTimeout(goHome, o.returnAfter * 1000)
  }

  async function goHome() {
    if (!st.enabled || !st.away || !o.home) return
    busy = true
    try {
      await ptz.gotoPreset(o.home)
      st.away = false
      log('seguimiento: de vuelta a casa')
    } catch (e) {
      st.error = `volver: ${e.message}`
    } finally {
      ignoreUntil = Date.now() + 4000 // GotoPreset tarda en llegar
      busy = false
    }
  }

  function setEnabled(on) {
    if (on === st.enabled) return
    st.enabled = on
    st.error = ''
    if (on) {
      proc = start()
      log('seguimiento encendido')
    } else {
      clearTimeout(homeTimer)
      const p = proc
      proc = null
      p?.kill()
      log('seguimiento apagado')
    }
  }

  return {
    setEnabled,
    set(changes) {
      for (const k of ['home', 'returnAfter', 'invertX', 'invertY', 'sensitivity']) if (k in changes) o[k] = changes[k]
      o.returnAfter = Math.max(10, Math.min(3600, Number(o.returnAfter) || 60))
      o.sensitivity = Math.max(0.002, Math.min(0.2, Number(o.sensitivity) || 0.01))
      scheduleHome()
    },
    // Alguien movió la cámara a mano: no pelearle durante un rato, y "casa" queda lejos.
    pause(ms = 30_000) {
      pausedUntil = Date.now() + ms
      st.away = true
      scheduleHome()
    },
    status() {
      return {
        ...st,
        home: o.home,
        returnAfter: o.returnAfter,
        sensitivity: o.sensitivity,
        invertX: o.invertX,
        invertY: o.invertY,
        paused: Date.now() < pausedUntil,
      }
    },
  }
}
