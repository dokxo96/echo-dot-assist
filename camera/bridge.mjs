#!/usr/bin/env node
// Puente local para la cámara IP: lo que el navegador no puede hacer solo.
//
// - Video: un navegador no reproduce RTSP. go2rtc (github.com/AlexxIT/go2rtc) lo convierte en WebRTC/MSE; este
//   puente lo arranca con la cámara ya configurada y deja pasar solo su WebSocket de video y sus dos scripts de
//   reproductor, con un token. La API completa de go2rtc (que permite añadir fuentes "exec:" y por tanto ejecutar
//   programas) queda en 127.0.0.1 y nunca se expone.
// - Movimiento: ONVIF es SOAP con autenticación WS-Security y sin CORS; el navegador no puede hablarlo. El puente
//   lo hace en su nombre (ContinuousMove / Stop).
// - Sirve también la webapp compilada (../webapp/dist) si existe, para usarla en http://<esta-máquina>:8090 sin
//   problemas de contenido mixto.
//
// Sin dependencias: Node 18+. Corre igual en una Mac (hoy) y en el mini PC de Home Assistant (después).
//   node bridge.mjs [config.json]
import { spawn } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync, createReadStream, statSync } from 'node:fs'
import http from 'node:http'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRecorder } from './recorder.mjs'
import { createClips } from './clips.mjs'
import { createTracker } from './tracker.mjs'
import { createLimits } from './limits.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const CONFIG = resolve(process.argv[2] ?? join(HERE, 'config.json'))

function loadConfig() {
  if (!existsSync(CONFIG)) {
    console.error(`No existe ${CONFIG}. Copia config.example.json a config.json y pon los datos de tu cámara.`)
    process.exit(1)
  }
  const c = JSON.parse(readFileSync(CONFIG, 'utf8'))
  // Los secretos pueden ir aparte, en camera/.env (ignorado por git) o en variables de entorno, que ganan.
  const env = { ...readEnv(join(HERE, '.env')), ...process.env }
  const cfg = {
    host: env.CAM_HOST || c.host,
    user: env.CAM_USER || c.user || 'admin',
    password: env.CAM_PASSWORD ?? c.password ?? '',
    rtspPort: c.rtspPort ?? 554,
    rtspPath: c.rtspPath ?? '/live/ch00_0',
    // Fuente de go2rtc tal cual; si falta se arma con los datos de arriba. Útil para otras cámaras y pruebas.
    source: c.source,
    // Solo video por defecto: la CAM720 a veces manda el video por el canal que go2rtc reservó al audio (go2rtc
    // contaba 37 MB de "audio" y 0 de video; VLC lo veía bien). Con una sola pista no hay canal que confundir.
    // "audio": true en config.json lo vuelve a pedir.
    audio: c.audio === true,
    onvifPorts: c.onvifPort ? [c.onvifPort] : [80, 8899, 8000, 2020, 5000, 6688],
    listen: c.listen ?? '0.0.0.0',
    port: c.port ?? 8090,
    token: env.BRIDGE_TOKEN || c.token,
    go2rtc: c.go2rtc ?? defaultGo2rtc(),
    go2rtcApi: c.go2rtcApi ?? 'http://127.0.0.1:1984',
    webrtcPort: c.webrtcPort ?? 8555,
    webapp: c.webapp ?? join(HERE, '..', 'webapp', 'dist'),
    // go2rtc vuelve a dar el stream por RTSP, solo en 127.0.0.1, para el grabador: una sola conexión a la cámara.
    rtspLocal: c.rtspLocal ?? 8554,
    record: c.record ?? {},
    track: c.track ?? {},
    ptzLimits: c.ptzLimits ?? {},
    raw: c,
  }
  if (!cfg.host && !cfg.source) {
    console.error('Falta "host" (la IP de la cámara) en config.json.')
    process.exit(1)
  }
  // Sin token cualquiera en la red vería la cámara: se genera uno la primera vez y se guarda.
  if (!cfg.token) {
    cfg.token = randomBytes(18).toString('base64url')
    c.token = cfg.token
    writeFileSync(CONFIG, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 })
    console.log(`Token nuevo guardado en ${CONFIG}`)
  }
  return cfg
}

// KEY=valor por línea; # comenta; comillas opcionales. Sin dependencias (dotenv).
function readEnv(file) {
  const out = {}
  if (!existsSync(file)) return out
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (!m) continue
    let v = m[2]
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1)
    out[m[1]] = v
  }
  return out
}

// El binario de go2rtc en esta carpeta, se llame como se llame la descarga (go2rtc, go2rtc_darwin_arm64, ...).
function defaultGo2rtc() {
  const names = readdirSync(HERE)
    .filter((f) => /^go2rtc/.test(f) && !/\.(ya?ml|gz|zip|tar|txt|md)$/.test(f))
    .sort((a, b) => a.length - b.length)
  for (const name of names) {
    const p = join(HERE, name)
    if (statSync(p).isFile()) return p
  }
  return null // go2rtc ya corriendo aparte (p. ej. el de Home Assistant): se usa go2rtcApi
}

const cfg = loadConfig()
const STREAM = 'cam'

// ---------------------------------------------------------------------------------------------------------------
// go2rtc

function source() {
  if (cfg.source) return cfg.source
  const auth = `${encodeURIComponent(cfg.user)}:${encodeURIComponent(cfg.password)}@`
  return `rtsp://${auth}${cfg.host}:${cfg.rtspPort}${cfg.rtspPath}${cfg.audio ? '' : '#media=video'}`
}

let go2rtcProc = null
const started = Date.now()
function startGo2rtc() {
  if (!cfg.go2rtc) {
    console.log(`go2rtc: no hay binario en ${HERE}; uso el que ya corra en ${cfg.go2rtcApi} (con un stream "${STREAM}")`)
    return
  }
  const api = new URL(cfg.go2rtcApi)
  // JSON es YAML válido: sin dependencias para escribirlo.
  const yaml = JSON.stringify(
    {
      api: { listen: `127.0.0.1:${api.port || 1984}` },
      rtsp: { listen: `127.0.0.1:${cfg.rtspLocal}` },
      webrtc: { listen: `:${cfg.webrtcPort}` },
      streams: { [STREAM]: source() },
      log: { level: 'warn' },
    },
    null,
    2,
  )
  const file = join(HERE, '.go2rtc.yaml')
  writeFileSync(file, yaml, { mode: 0o600 })
  const run = () => {
    const p = spawn(cfg.go2rtc, ['-c', file], { stdio: ['ignore', 'inherit', 'inherit'] })
    go2rtcProc = p
    p.on('exit', (code) => {
      console.error(`go2rtc terminó (${code}); lo reinicio en 3 s`)
      setTimeout(run, 3000)
    })
    process.on('exit', () => p.kill())
  }
  run()
  console.log(`go2rtc: ${cfg.go2rtc}`)
}

// ---------------------------------------------------------------------------------------------------------------
// ONVIF (solo lo necesario para mover la cámara)

const onvif = { state: 'buscando', port: null, ptz: null, profile: null, offset: 0, error: '' }

function soap(body, auth) {
  let header = ''
  if (auth) {
    const nonce = randomBytes(16)
    // Muchas cámaras rechazan un Created fuera de su reloj, y sin internet su reloj se desfasa: se usa la hora
    // de la cámara (GetSystemDateAndTime, que no pide clave).
    const created = new Date(Date.now() + onvif.offset).toISOString().replace(/\.\d+Z$/, 'Z')
    const digest = createHash('sha1')
      .update(Buffer.concat([nonce, Buffer.from(created), Buffer.from(cfg.password)]))
      .digest('base64')
    header =
      `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">` +
      `<UsernameToken><Username>${xml(cfg.user)}</Username>` +
      `<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>` +
      `<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString('base64')}</Nonce>` +
      `<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>` +
      `</UsernameToken></Security></s:Header>`
  }
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">${header}<s:Body>${body}</s:Body></s:Envelope>`
}

function xml(s) {
  return String(s).replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

async function post(url, body, auth = true) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
    body: soap(body, auth),
    signal: AbortSignal.timeout(4000),
  })
  const text = await r.text()
  if (!r.ok) {
    const reason = text.match(/<[^>]*Text[^>]*>([^<]+)</)?.[1] ?? `HTTP ${r.status}`
    // Lo que la cámara rechaza queda en el log (~/Library/Logs/camara-puente.log), con la orden que fue.
    const action = body.match(/^<(\w+)/)?.[1] ?? '?'
    const code = text.match(/<[^>]*Subcode>[\s\S]*?<[^>]*Value>([^<]+)</)?.[1]?.replace(/^\w+:/, '')
    console.error(`ONVIF ${action}: ${reason}${code && !reason.includes(code) ? ` (${code})` : ''}`)
    throw new Error(reason)
  }
  return text
}

const tag = (text, name) => text.match(new RegExp(`<(?:\\w+:)?${name}>([^<]*)</`))?.[1]

async function discover() {
  if (!cfg.host) {
    onvif.state = 'sin-onvif'
    return
  }
  for (const port of cfg.onvifPorts) {
    const device = `http://${cfg.host}:${port}/onvif/device_service`
    try {
      const t = await post(device, '<GetSystemDateAndTime xmlns="http://www.onvif.org/ver10/device/wsdl"/>', false)
      const utc = t.match(/UTCDateTime>([\s\S]*?)<\/(?:\w+:)?UTCDateTime/)?.[1]
      if (utc) {
        const n = (k) => Number(tag(utc, k))
        const cam = Date.UTC(n('Year'), n('Month') - 1, n('Day'), n('Hour'), n('Minute'), n('Second'))
        if (!Number.isNaN(cam)) onvif.offset = cam - Date.now()
      }
      const caps = await post(
        device,
        '<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>All</Category></GetCapabilities>',
      )
      onvif.port = port
      const block = (name) => caps.match(new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`))?.[1]
      const ptz = block('PTZ') && tag(block('PTZ'), 'XAddr')
      const media = block('Media') && tag(block('Media'), 'XAddr')
      if (!ptz || !media) {
        onvif.state = 'sin-ptz'
        console.log(`ONVIF en el puerto ${port}, sin PTZ: la cámara no se mueve o no lo anuncia`)
        return
      }
      const profiles = await post(fixHost(media), '<GetProfiles xmlns="http://www.onvif.org/ver10/media/wsdl"/>')
      onvif.profile = profiles.match(/Profiles[^>]*token="([^"]+)"/)?.[1]
      onvif.ptz = fixHost(ptz)
      onvif.state = onvif.profile ? 'ptz' : 'sin-ptz'
      console.log(`ONVIF en el puerto ${port}: ${onvif.state === 'ptz' ? 'movimiento disponible' : 'sin perfil'}`)
      // Al arrancar (o cuando la cámara vuelve), a casa: tras un corte de luz la cámara puede quedar viendo la pared.
      if (onvif.state === 'ptz' && homeToken()) {
        startHome().then(
          () => console.log('cámara en casa'),
          (e) => console.log(`no pude ir a casa: ${e.message}`),
        )
      }
      return
    } catch (e) {
      onvif.error = `${port}: ${e.message}`
    }
  }
  onvif.state = 'sin-onvif'
  console.log(`ONVIF no encontrado (${cfg.onvifPorts.join(', ')}). Último error: ${onvif.error}`)
}

// Hay cámaras que anuncian XAddr con otra IP (la de fábrica) o "localhost": se usa siempre la que configuraste.
function fixHost(addr) {
  const u = new URL(addr)
  u.hostname = cfg.host
  return u.toString()
}

let stopTimer
// Devuelve false si un tope no dejó moverse hacia allá.
// free: sin topes (solo la calibración, que busca el tope físico de la cámara).
async function move(x, y, zoom = 0, free = false) {
  const clamp = (v) => Math.max(-1, Math.min(1, Number(v) || 0))
  const want = await limits.before(clamp(x), clamp(y))
  const v = free ? { x: clamp(x), y: clamp(y) } : want
  if (!v.x && !v.y && !zoom) return false
  await post(
    onvif.ptz,
    `<ContinuousMove xmlns="http://www.onvif.org/ver20/ptz/wsdl"><ProfileToken>${xml(onvif.profile)}</ProfileToken>` +
      `<Velocity><PanTilt x="${v.x}" y="${v.y}" xmlns="http://www.onvif.org/ver10/schema"/>` +
      (zoom ? `<Zoom x="${clamp(zoom)}" xmlns="http://www.onvif.org/ver10/schema"/>` : '') +
      `</Velocity></ContinuousMove>`,
  )
  limits.started(v.x, v.y, free)
  // Si el navegador se cierra con el botón apretado, la cámara no debe girar para siempre.
  clearTimeout(stopTimer)
  stopTimer = setTimeout(() => stop().catch(() => {}), 3000)
  return true
}

async function stop() {
  clearTimeout(stopTimer)
  await post(
    onvif.ptz,
    `<Stop xmlns="http://www.onvif.org/ver20/ptz/wsdl"><ProfileToken>${xml(onvif.profile)}</ProfileToken>` +
      `<PanTilt>true</PanTilt><Zoom>true</Zoom></Stop>`,
  )
  await limits.stopped()
}

// Posición que dice la cámara (de -1 a 1), si la da.
async function ptzStatus() {
  if (onvif.state !== 'ptz') throw new Error('sin PTZ')
  const t = await post(
    onvif.ptz,
    `<GetStatus xmlns="http://www.onvif.org/ver20/ptz/wsdl"><ProfileToken>${xml(onvif.profile)}</ProfileToken></GetStatus>`,
  )
  const m = t.match(/Position>[\s\S]*?<(?:\w+:)?PanTilt\b([^>]*)>/)
  const x = Number(m?.[1].match(/\bx="([^"]+)"/)?.[1])
  const y = Number(m?.[1].match(/\by="([^"]+)"/)?.[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('la cámara no da su posición')
  return { x, y }
}

const limits = createLimits({
  saved: cfg.ptzLimits,
  getStatus: ptzStatus,
  stop: () => stop(),
  save: (v) => {
    cfg.raw.ptzLimits = v
    writeFileSync(CONFIG, JSON.stringify(cfg.raw, null, 2) + '\n', { mode: 0o600 })
  },
})

// Posiciones guardadas: las presets de ONVIF viven en la cámara, así sobreviven a reinicios del puente.
async function presets() {
  const t = await post(
    onvif.ptz,
    `<GetPresets xmlns="http://www.onvif.org/ver20/ptz/wsdl"><ProfileToken>${xml(onvif.profile)}</ProfileToken></GetPresets>`,
  )
  const out = []
  for (const m of t.matchAll(/<(?:\w+:)?Preset\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?Preset>/g)) {
    const token = m[1].match(/token="([^"]+)"/)?.[1]
    if (token) out.push({ token, name: tag(m[2], 'Name') || token })
  }
  return out
}

async function gotoPreset(token) {
  clearTimeout(stopTimer)
  // Casa guardada por el puente (la cámara no guarda posiciones): se llega moviendo eje por eje.
  if (String(token).startsWith('pos:')) return goPos(token)
  await post(
    onvif.ptz,
    `<GotoPreset xmlns="http://www.onvif.org/ver20/ptz/wsdl"><ProfileToken>${xml(onvif.profile)}</ProfileToken>` +
      `<PresetToken>${xml(token)}</PresetToken></GotoPreset>`,
  )
  limits.presetReached(token)
}

async function savePreset(name, overwrite) {
  const t = await post(
    onvif.ptz,
    `<SetPreset xmlns="http://www.onvif.org/ver20/ptz/wsdl"><ProfileToken>${xml(onvif.profile)}</ProfileToken>` +
      `<PresetName>${xml(String(name).slice(0, 40))}</PresetName>` +
      (overwrite ? `<PresetToken>${xml(overwrite)}</PresetToken>` : '') +
      `</SetPreset>`,
  )
  const token = tag(t, 'PresetToken') || overwrite || ''
  limits.presetSaved(token)
  return token
}

async function removePreset(token) {
  await post(
    onvif.ptz,
    `<RemovePreset xmlns="http://www.onvif.org/ver20/ptz/wsdl"><ProfileToken>${xml(onvif.profile)}</ProfileToken>` +
      `<PresetToken>${xml(token)}</PresetToken></RemovePreset>`,
  )
}

// Posiciones del puente, en el orden del recorrido: [{ token, name }] en config.json "positions". El token es el
// de una posición guardada en la cámara o "pos:x,y" cuando la cámara no guarda posiciones (la CAM720 contesta
// ActionNotSupported a SetPreset). Las que tenga la cámara y la lista no, se añaden al final, salvo las que se
// borraron aquí y la cámara no quiso borrar ("positionsHidden").
const saveCfg = () => writeFileSync(CONFIG, JSON.stringify(cfg.raw, null, 2) + '\n', { mode: 0o600 })
async function positions() {
  const own = Array.isArray(cfg.raw.positions) ? cfg.raw.positions.filter((p) => p?.token && p?.name) : []
  let cam = null
  try {
    cam = await presets()
  } catch {} // sin GetPresets: solo las del puente
  const list = cam ? own.filter((p) => p.token.startsWith('pos:') || cam.some((c) => c.token === p.token)) : [...own]
  const hidden = cfg.raw.positionsHidden ?? []
  for (const c of cam ?? [])
    if (!hidden.includes(c.token) && !list.some((p) => p.token === c.token)) list.push({ token: c.token, name: c.name })
  if (JSON.stringify(list) !== JSON.stringify(cfg.raw.positions ?? [])) {
    cfg.raw.positions = list
    saveCfg()
  }
  return list
}

async function savePosition(name) {
  name = String(name).trim().slice(0, 40)
  let token = ''
  try {
    token = await savePreset(name)
  } catch (e) {
    console.error(`posición "${name}": la cámara no la guarda (${e.message}); la guarda el puente`)
  }
  if (!token) {
    const st = await limits.status()
    if (st.mode === 'probar') throw new Error('mueve la cámara una vez con las flechas y vuelve a guardar')
    const r = (v) => Math.round(v * 1000) / 1000
    token = `pos:${r(st.pos.x)},${r(st.pos.y)}`
  }
  const list = (await positions()).filter((p) => p.token !== token)
  list.push({ token, name })
  cfg.raw.positions = list
  saveCfg()
  return token
}

async function editPositions(b) {
  const list = await positions()
  const i = list.findIndex((p) => p.token === b.token)
  if (i < 0) throw new Error('esa posición ya no existe')
  if (b.remove) {
    if (!b.token.startsWith('pos:')) {
      try {
        await removePreset(b.token)
      } catch (e) {
        console.error(`posición "${list[i].name}": la cámara no la borra (${e.message}); la oculto`)
        cfg.raw.positionsHidden = [...new Set([...(cfg.raw.positionsHidden ?? []), b.token])]
      }
    }
    list.splice(i, 1)
  } else if (b.move) {
    const j = i + (b.move < 0 ? -1 : 1)
    if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]]
  } else if (b.name) {
    list[i] = { ...list[i], name: String(b.name).trim().slice(0, 40) || list[i].name }
  }
  cfg.raw.positions = list
  saveCfg()
  return list
}

// Predeterminados: una foto de los topes, las posiciones, la casa y el zoom del visor, en config.json "defaults",
// para volver a ellos cuando quieras y solos tras una primera calibración (que borra topes y posiciones). Las
// posiciones "pos:x,y" y los topes valen contra la esquina física, así que se guardan ya calibrada.
async function saveDefaults(zoom) {
  const st = await limits.status()
  if (st.mode === 'estimada' && !st.calibrated) throw new Error('calibra antes de guardar los predeterminados')
  const z = zoom && Number(zoom.s) >= 1 ? { s: +zoom.s, x: +zoom.x || 0, y: +zoom.y || 0 } : cfg.raw.defaults?.zoom
  cfg.raw.defaults = { limits: st.limits, positions: await positions(), home: homeToken(), zoom: z, saved: Date.now() }
  saveCfg()
  return cfg.raw.defaults
}

async function restoreDefaults() {
  const d = cfg.raw.defaults
  if (!d) throw new Error('no hay predeterminados guardados')
  limits.restore(d.limits)
  cfg.raw.positions = d.positions ?? []
  saveCfg()
  setTrack({ home: d.home ?? '' })
  console.log('predeterminados restaurados')
  return d
}

// Casa: la posición preferida. Es una posición guardada más (se llama "Casa"); a ella vuelve el seguimiento,
// termina la prueba y va la cámara al arrancar el puente.
const homeToken = () => cfg.raw.track?.home || ''

async function setHome() {
  try {
    return await setHomePreset()
  } catch (e) {
    // La Jooan contesta ActionNotSupported a SetPreset: entonces la casa la guarda el puente, como posición
    // (la que da la cámara o la estimada por tiempo, la misma que usan los topes).
    console.error(`casa: la cámara no guarda posiciones (${e.message}); la guarda el puente`)
  }
  const st = await limits.status()
  if (st.mode === 'probar') throw new Error('mueve la cámara una vez con las flechas y vuelve a tocar "Fijar casa aquí"')
  const r = (v) => Math.round(v * 1000) / 1000
  const token = `pos:${r(st.pos.x)},${r(st.pos.y)}`
  setTrack({ home: token })
  console.log(`casa fijada en el puente (x ${r(st.pos.x)}, y ${r(st.pos.y)}, posición ${st.mode})`)
  return token
}

async function setHomePreset() {
  const before = await presets()
  for (const p of before.filter((p) => p.name === 'Casa')) await removePreset(p.token).catch(() => {})
  let token = ''
  try {
    token = await savePreset('Casa')
  } catch (e) {
    // Hay cámaras con pocas posiciones y sin borrar: se sobrescribe la Casa que ya había, por su token.
    const was = before.find((p) => p.name === 'Casa')
    if (!was) throw new Error(`la cámara no guardó la posición: ${e.message}`)
    token = await savePreset('Casa', was.token)
  }
  // No todas contestan el token (o lo dan vacío): se busca la nueva en la lista.
  if (!token) {
    const after = await presets()
    token =
      after.find((p) => p.name === 'Casa')?.token ??
      after.find((p) => !before.some((b) => b.token === p.token))?.token ??
      ''
  }
  if (!token) throw new Error('la cámara dijo que sí, pero la posición no aparece en su lista')
  limits.presetSaved(token)
  setTrack({ home: token })
  console.log(`casa fijada (posición ${token})`)
  return token
}

// Ir a una casa del puente: primero el giro, luego la altura. Si la posición es estimada, llega cerca, no exacto.
async function goPos(token) {
  const [x, y] = token.slice(4).split(',').map(Number)
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('casa guardada no válida: fíjala de nuevo')
  const okX = await moveAxisTo('x', x, 30000)
  const okY = await moveAxisTo('y', y, 30000)
  if (!okX || !okY) throw new Error('no pude llegar a casa (¿un tope o un movimiento a mano en medio?)')
}

// Calibrar: la cámara que no dice su posición se calcula por tiempo y se desvía (sobre todo al empujar contra su
// tope físico, donde el tiempo sigue contando y la cámara ya no gira). Se lleva a su esquina de abajo a la
// izquierda, empujando más tiempo del que tarda en llegar, y ahí es 0,0. Tiempos en config.json "calibrate".
async function calibrate() {
  if ((await limits.status()).mode === 'camara') throw new Error('tu cámara dice su posición: no hace falta calibrar')
  if (trip.running || test.running) throw new Error('ya hay un movimiento automático en curso')
  const pan = Number(cfg.raw.calibrate?.pan) || 40
  const tilt = Number(cfg.raw.calibrate?.tilt) || 15
  tourStop()
  tracker.pause(Math.max(pan, tilt) * 1000 + 60_000)
  recorder.hold(true)
  Object.assign(trip, { running: true, cancel: false })
  console.log(`calibrando: a la esquina de abajo a la izquierda (${Math.max(pan, tilt)} s)`)
  try {
    const t0 = Date.now()
    while (Date.now() - t0 < Math.max(pan, tilt) * 1000) {
      if (trip.cancel) throw new Error('calibración cancelada')
      const s = (Date.now() - t0) / 1000
      await move(s < pan ? -1 : 0, s < tilt ? -1 : 0, 0, true)
      await sleep(1000)
    }
    await stop()
    const first = limits.calibrate()
    // La primera vez cambia el origen: una casa guardada como posición del puente ya no vale.
    if (first && homeToken().startsWith('pos:')) setTrack({ home: '' })
    if (first && cfg.raw.defaults) await restoreDefaults()
    console.log(`calibrada${first && !cfg.raw.defaults ? ': marca los topes y la casa de nuevo' : ''}`)
    return first
  } finally {
    await stop().catch(() => {})
    trip.running = false
    setTimeout(() => !test.running && recorder.hold(false), 4000)
  }
}

// Al arrancar: si la casa es del puente y la cámara ya se calibró, primero se calibra (tras un corte de luz la
// estimación guardada ya no corresponde) y luego a casa.
async function startHome() {
  const st = await limits.status()
  if (homeToken().startsWith('pos:') && st.mode === 'estimada' && st.calibrated) await calibrate()
  await gotoPreset(homeToken())
}

// Prueba: pasa una vez por cada posición guardada y empuja hacia cada tope marcado, para ver con tus ojos
// que los ángulos se ven bien y que la cámara se detiene en los topes. Mover a mano la cancela.
const test = { running: false, step: '', steps: [], error: '', cancel: false }
// Un viaje automático (a un tope o al centro) desde el control: las flechas lo cancelan.
const trip = { running: false, cancel: false }
const cancelled = () => test.cancel || trip.cancel
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const SIDE = { left: ['izquierdo', -0.5, 0], right: ['derecho', 0.5, 0], up: ['arriba', 0, 0.5], down: ['abajo', 0, -0.5] }

// Lleva un eje a una posición (la otra queda quieta): se mueve despacio y se para al cruzarla.
async function moveAxisTo(axis, target, maxMs = 15000) {
  const at = async () => (await limits.status()).pos[axis]
  let d = target - (await at())
  if (Math.abs(d) < 0.02) return true
  const v = Math.sign(d) * 0.3
  const t0 = Date.now()
  try {
    while (Date.now() - t0 < maxMs && !cancelled()) {
      if (!(await move(axis === 'x' ? v : 0, axis === 'y' ? v : 0))) return false
      const step = Date.now()
      while (Date.now() - step < 2000) {
        await sleep(100)
        d = target - (await at())
        if (Math.sign(d) !== Math.sign(v) || Math.abs(d) < 0.02) return true
      }
    }
    return false
  } finally {
    await stop().catch(() => {})
  }
}

// Va a un tope con el otro eje centrado: a medio camino entre sus dos topes, o donde está Casa si le falta alguno.
async function goSide(k, lim) {
  const [, x, y] = SIDE[k]
  const other = x ? 'y' : 'x'
  const [a, b] = other === 'y' ? [lim.down, lim.up] : [lim.left, lim.right]
  let centered = ''
  if (a != null && b != null) {
    centered = (await moveAxisTo(other, (a + b) / 2)) ? ' (centrado entre topes)' : ' (no pude centrar)'
  } else if (homeToken()) {
    await gotoPreset(homeToken())
    await sleep(3000)
    centered = ' (desde Casa)'
  }
  // Se insiste hacia el tope (move() para solo a los 3 s) hasta que el puente no deje seguir.
  let reached = false
  for (let i = 0; i < 40 && !cancelled(); i++) {
    if (!(await move(x, y))) {
      reached = true
      break
    }
    await sleep(1000)
  }
  await stop().catch(() => {})
  const pos = (await limits.status()).pos[x ? 'x' : 'y']
  return { centered, reached, off: Math.abs(pos - lim[k]) }
}

async function runTest(dwell = 5) {
  Object.assign(test, { running: true, step: '', steps: [], error: '', cancel: false })
  tourStop()
  tracker.pause(10 * 60_000)
  recorder.hold(true)
  const note = (label, result) => test.steps.push({ label, result })
  try {
    const list = await positions()
    for (const p of list) {
      if (test.cancel) break
      test.step = `Posición "${p.name}"`
      await gotoPreset(p.token)
      await sleep(dwell * 1000)
      note(test.step, 'vista')
    }
    const lim = (await limits.status()).limits
    for (const [k, [name, x, y]] of Object.entries(SIDE)) {
      if (test.cancel) break
      if (lim[k] == null) continue
      test.step = `Tope ${name}`
      const { centered, reached, off } = await goSide(k, lim)
      note(test.step + centered, reached ? `se detuvo en el tope (a ${off.toFixed(2)} de la marca)` : 'no llegó al tope en 40 s')
      await sleep(dwell * 1000)
    }
    const back =
      list.find((p) => p.token === homeToken()) ??
      (homeToken().startsWith('pos:') ? { token: homeToken(), name: 'Casa' } : list[0])
    if (back && !test.cancel) {
      test.step = `Volver a "${back.name}"`
      await gotoPreset(back.token)
      note(test.step, 'listo')
    }
    if (!list.length && Object.values(lim).every((v) => v == null)) test.error = 'no hay posiciones guardadas ni topes que probar'
    if (test.cancel) test.error = 'cancelada'
  } catch (e) {
    test.error = e.message
  } finally {
    await stop().catch(() => {})
    tracker.pause(30_000)
    // Unos segundos más: el último giro todavía se ve como movimiento en los cuadros que siguen.
    setTimeout(() => !test.running && recorder.hold(false), 4000)
    test.running = false
    test.step = ''
  }
}

// Recorrido: el puente va de una posición a otra él solo, con el navegador cerrado o abierto. Mover a mano lo para.
const tour = { on: false, dwell: 20, index: 0, at: null, timer: null, error: '' }

function tourStop() {
  tour.on = false
  tour.at = null
  clearTimeout(tour.timer)
}

async function tourStep() {
  if (!tour.on) return
  try {
    const list = await positions()
    if (list.length < 2) throw new Error('hacen falta al menos 2 posiciones guardadas')
    const p = list[tour.index % list.length]
    tour.index = (tour.index + 1) % list.length
    await gotoPreset(p.token)
    tour.at = p.name
    tour.error = ''
  } catch (e) {
    tour.error = e.message
    tourStop()
    return
  }
  tour.timer = setTimeout(tourStep, tour.dwell * 1000)
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  // Chrome pide esto antes de dejar que una página pública hable con una IP de la red local.
  'Access-Control-Allow-Private-Network': 'true',
}

function authorized(req, url) {
  const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || url.searchParams.get('token') || ''
  const a = Buffer.from(given)
  const b = Buffer.from(cfg.token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function send(res, code, body, headers = {}) {
  const json = typeof body !== 'string'
  res.writeHead(code, {
    ...CORS,
    'Content-Type': json ? 'application/json' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(json ? JSON.stringify(body) : body)
}

// go2rtc sin token solo para sus dos scripts del reproductor (públicos, iguales en cualquier go2rtc).
function proxy(req, res, path) {
  const up = http.get(new URL(path, cfg.go2rtcApi), (r) => {
    res.writeHead(r.statusCode ?? 502, {
      ...CORS,
      'Content-Type': r.headers['content-type'] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    })
    r.pipe(res)
  })
  up.on('error', () => send(res, 502, 'go2rtc no responde'))
}

// HLS (para la app de Roku, que solo reproduce HLS): las listas de go2rtc apuntan a sus segmentos con rutas
// relativas, que pierden el ?token=. Se reescriben para llevarlo. Solo /api/stream.m3u8 y /api/hls/* de go2rtc.
function hls(req, res, url) {
  const path = url.pathname === '/api/stream.m3u8' ? `/api/stream.m3u8?src=${STREAM}&mp4` : url.pathname + url.search
  const up = http.get(new URL(path, cfg.go2rtcApi), (r) => {
    const type = r.headers['content-type'] ?? ''
    if (!/mpegurl/i.test(type) && !url.pathname.endsWith('.m3u8')) {
      res.writeHead(r.statusCode ?? 502, { ...CORS, 'Content-Type': type || 'application/octet-stream' })
      return r.pipe(res)
    }
    let text = ''
    r.setEncoding('utf8')
    r.on('data', (d) => (text += d))
    r.on('end', () => {
      // go2rtc responde 200 sin cuerpo cuando no pudo abrir la cámara: eso es un error, no una lista vacía.
      if (!text.trimStart().startsWith('#EXTM3U')) return send(res, 502, { error: 'go2rtc no pudo abrir la cámara' })
      const tok = (u) => u + (u.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(cfg.token)
      text = text
        .split('\n')
        .map((l) => (l && !l.startsWith('#') ? tok(l) : l.replace(/URI="([^"]+)"/, (_, u) => `URI="${tok(u)}"`)))
        .join('\n')
      send(res, r.statusCode ?? 502, text, { 'Content-Type': 'application/vnd.apple.mpegurl' })
    })
  })
  up.on('error', () => send(res, 502, 'go2rtc no responde'))
}

// ¿Responde go2rtc y tiene el stream? Sin esto la página solo veía "no pude cargar el reproductor".
async function go2rtcHas() {
  try {
    const r = await fetch(new URL('/api/streams', cfg.go2rtcApi), { signal: AbortSignal.timeout(2000) })
    const streams = await r.json()
    return streams && STREAM in streams ? 'ok' : 'sin-stream'
  } catch {
    return 'apagado'
  }
}

function readJson(req) {
  return new Promise((ok, fail) => {
    let s = ''
    req.on('data', (d) => {
      s += d
      if (s.length > 4096) req.destroy()
    })
    req.on('end', () => {
      try {
        ok(s ? JSON.parse(s) : {})
      } catch (e) {
        fail(e)
      }
    })
  })
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
}

function serveWebapp(res, pathname) {
  const root = resolve(cfg.webapp)
  let file = normalize(join(root, decodeURIComponent(pathname)))
  if (!file.startsWith(root)) return send(res, 404, 'no')
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html')
  if (!existsSync(file)) {
    return send(res, 200, 'Puente de cámara funcionando. Compila la webapp (cd webapp && npm run build) para usarla aquí.')
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  if (req.method === 'OPTIONS') return send(res, 204, '')
  if (url.pathname === '/video-rtc.js' || url.pathname === '/video-stream.js') return proxy(req, res, url.pathname)
  if (!url.pathname.startsWith('/api/')) return serveWebapp(res, url.pathname)
  if (!authorized(req, url)) return send(res, 401, { error: 'token incorrecto' })

  try {
    if (url.pathname === '/api/status') {
      return send(res, 200, {
        go2rtc: await go2rtcHas(),
        stream: STREAM,
        camera: cfg.host ?? null,
        ptz: onvif.state === 'ptz',
        onvif: onvif.state,
        onvifPort: onvif.port,
      })
    }
    if (url.pathname === '/api/ptz' && req.method === 'POST') {
      if (onvif.state !== 'ptz') return send(res, 409, { error: 'la cámara no ofrece movimiento por ONVIF' })
      const b = await readJson(req)
      tourStop()
      tracker.pause()
      if (test.running) test.cancel = true
      if (trip.running) trip.cancel = true
      if (b.stop) await stop()
      else if (!(await move(b.x, b.y, b.zoom))) return send(res, 200, { ok: true, limit: true })
      return send(res, 200, { ok: true })
    }
    if (url.pathname === '/api/stream.m3u8' || url.pathname.startsWith('/api/hls/')) {
      url.searchParams.delete('token')
      return hls(req, res, url)
    }
    if (url.pathname.startsWith('/api/presets') || url.pathname === '/api/tour') {
      if (onvif.state !== 'ptz') return send(res, 409, { error: 'la cámara no ofrece movimiento por ONVIF' })
    }
    if (url.pathname === '/api/presets' && req.method === 'GET') return send(res, 200, await positions())
    if (url.pathname === '/api/presets' && req.method === 'POST') {
      const b = await readJson(req)
      if (!String(b.name ?? '').trim()) return send(res, 400, { error: 'falta el nombre' })
      return send(res, 200, { token: await savePosition(b.name) })
    }
    // Ordenar ({ token, move: -1 | 1 }), renombrar ({ token, name }) o borrar ({ token, remove: true }).
    if (url.pathname === '/api/presets/edit' && req.method === 'POST') {
      return send(res, 200, await editPositions(await readJson(req)))
    }
    if (url.pathname === '/api/presets/goto' && req.method === 'POST') {
      tourStop()
      tracker.pause()
      await gotoPreset((await readJson(req)).token)
      return send(res, 200, { ok: true })
    }
    if (url.pathname === '/api/presets/remove' && req.method === 'POST') {
      await editPositions({ token: (await readJson(req)).token, remove: true })
      return send(res, 200, { ok: true })
    }
    if (url.pathname === '/api/tour') {
      if (req.method === 'POST') {
        const b = await readJson(req)
        tourStop()
        if (b.dwell) tour.dwell = Math.max(5, Math.min(600, Number(b.dwell) || 20))
        if (b.on) {
          // Recorrido y seguimiento se pelearían la cámara: uno apaga al otro.
          setTrack({ enabled: false })
          tour.on = true
          tour.index = 0
          await tourStep()
        }
      }
      return send(res, 200, { on: tour.on, dwell: tour.dwell, at: tour.at, error: tour.error })
    }
    if (url.pathname === '/api/home') {
      if (onvif.state !== 'ptz') return send(res, 409, { error: 'la cámara no ofrece movimiento por ONVIF' })
      if (req.method === 'POST') {
        const b = await readJson(req)
        if (b.set) await setHome()
        else if (b.go) {
          if (!homeToken()) return send(res, 400, { error: 'todavía no hay casa: fíjala primero' })
          tourStop()
          tracker.pause()
          await gotoPreset(homeToken())
        }
      }
      return send(res, 200, { home: homeToken() })
    }
    if (url.pathname === '/api/limits/go' && req.method === 'POST') {
      if (onvif.state !== 'ptz') return send(res, 409, { error: 'la cámara no ofrece movimiento por ONVIF' })
      const b = await readJson(req)
      if (b.cancel) {
        if (trip.running) trip.cancel = true
        return send(res, 200, { ok: true })
      }
      if (trip.running || test.running) return send(res, 409, { error: 'ya hay un movimiento automático en curso' })
      const lim = (await limits.status()).limits
      if (b.side && !(b.side in SIDE)) return send(res, 400, { error: 'lado no válido' })
      if (b.side && lim[b.side] == null) return send(res, 400, { error: 'ese tope no está marcado' })
      tourStop()
      tracker.pause(60_000)
      Object.assign(trip, { running: true, cancel: false })
      try {
        if (b.side) {
          const r = await goSide(b.side, lim)
          return send(res, 200, { ok: true, reached: r.reached })
        }
        // Centro: a medio camino en cada eje que tenga sus dos topes.
        if (lim.left != null && lim.right != null) await moveAxisTo('x', (lim.left + lim.right) / 2)
        if (lim.up != null && lim.down != null) await moveAxisTo('y', (lim.up + lim.down) / 2)
        return send(res, 200, { ok: true })
      } finally {
        trip.running = false
      }
    }
    if (url.pathname === '/api/limits/test') {
      if (onvif.state !== 'ptz') return send(res, 409, { error: 'la cámara no ofrece movimiento por ONVIF' })
      if (req.method === 'POST') {
        const b = await readJson(req)
        if (b.cancel && test.running) test.cancel = true
        else if (!test.running) void runTest(Math.max(2, Math.min(30, Number(b.dwell) || 5)))
      }
      const { cancel, ...out } = test
      return send(res, 200, out)
    }
    // GET: los predeterminados guardados (o null). POST { save: true, zoom } o { restore: true }.
    if (url.pathname === '/api/defaults') {
      if (req.method === 'POST') {
        const b = await readJson(req)
        if (b.save) return send(res, 200, await saveDefaults(b.zoom))
        if (b.restore) {
          const d = await restoreDefaults()
          if (d.home) await gotoPreset(d.home).catch((e) => console.error(`casa: ${e.message}`))
          return send(res, 200, d)
        }
      }
      return send(res, 200, cfg.raw.defaults ?? null)
    }
    if (url.pathname === '/api/limits') {
      if (onvif.state !== 'ptz') return send(res, 409, { error: 'la cámara no ofrece movimiento por ONVIF' })
      if (req.method === 'POST') {
        const b = await readJson(req)
        if (b.mark) await limits.mark(b.mark)
        else if (b.clear) limits.clear()
        else if (b.reset) limits.reset()
        else if (b.calibrate) {
          const first = await calibrate()
          const restored = first && Boolean(cfg.raw.defaults)
          if ((!first || restored) && homeToken())
            await gotoPreset(homeToken()).catch((e) => console.error(`casa: ${e.message}`))
          return send(res, 200, { ...(await limits.status()), first, restored })
        }
      }
      return send(res, 200, await limits.status())
    }
    if (url.pathname === '/api/track') {
      if (req.method === 'POST') {
        const b = await readJson(req)
        if (b.enabled) {
          if (onvif.state !== 'ptz') return send(res, 409, { error: 'la cámara no ofrece movimiento por ONVIF' })
          tourStop()
        }
        setTrack(b)
      }
      return send(res, 200, tracker.status())
    }
    if (url.pathname === '/api/record') {
      if (req.method === 'POST') {
        const on = Boolean((await readJson(req)).enabled)
        recorder.setEnabled(on)
        // Se guarda: al reiniciar el puente sigue como lo dejaste.
        cfg.raw.record = { ...(cfg.raw.record ?? {}), enabled: on }
        writeFileSync(CONFIG, JSON.stringify(cfg.raw, null, 2) + '\n', { mode: 0o600 })
      }
      return send(res, 200, recorder.status())
    }
    // Borrar: { day, names: [...] } o { day } para todo el día.
    if (url.pathname === '/api/clips/delete' && req.method === 'POST') {
      const b = await readJson(req)
      const r = await clips.remove(String(b.day ?? ''), b.names)
      console.log(`clips: ${r.removed} borrados de ${b.day}`)
      return send(res, 200, r)
    }
    if (url.pathname === '/api/clips' || url.pathname.startsWith('/api/clips/')) {
      const [day, name] = url.pathname.slice('/api/clips/'.length).split('/').map(decodeURIComponent)
      if (url.pathname === '/api/clips' || !day) return send(res, 200, { days: await clips.days() })
      if (!name) return send(res, 200, { day, clips: await clips.files(day) })
      return await clips.serve(req, res, day, name, CORS)
    }
    if (url.pathname === '/api/onvif/retry' && req.method === 'POST') {
      await discover()
      return send(res, 200, { onvif: onvif.state })
    }
    send(res, 404, { error: 'no existe' })
  } catch (e) {
    // Al log también: la página puede no estar abierta y así se ve qué contestó la cámara.
    console.error(`${req.method} ${url.pathname}: ${e.message}`)
    send(res, 502, { error: e.message })
  }
})

// El video: solo el WebSocket de go2rtc para el stream de la cámara, con token.
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x')
  if (url.pathname !== '/api/ws' || !authorized(req, url)) {
    socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    return
  }
  const target = new URL(`/api/ws?src=${STREAM}`, cfg.go2rtcApi)
  const up = http.request(target, {
    headers: { ...req.headers, host: target.host, origin: cfg.go2rtcApi },
  })
  up.on('upgrade', (r, upSocket, upHead) => {
    const lines = [`HTTP/1.1 101 Switching Protocols`]
    for (let i = 0; i < r.rawHeaders.length; i += 2) lines.push(`${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}`)
    socket.write(lines.join('\r\n') + '\r\n\r\n')
    if (upHead?.length) socket.write(upHead)
    if (head?.length) upSocket.write(head)
    upSocket.pipe(socket).pipe(upSocket)
    const close = () => {
      socket.destroy()
      upSocket.destroy()
    }
    socket.on('error', close)
    upSocket.on('error', close)
  })
  up.on('response', () => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'))
  up.on('error', () => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'))
  up.end()
})

startGo2rtc()
// Vigía: con la grabación encendida el detector recibe video sin parar. Si pasa 60 s sin un cuadro (la cámara
// siguió mandando audio y nada de video, y VLC sí la veía), go2rtc se reinicia y vuelve a pedir el stream.
let go2rtcKicked = 0
setInterval(() => {
  const r = recorder.status()
  if (!r.enabled || !go2rtcProc || Date.now() - Math.max(r.lastFrame, go2rtcKicked, started) < 60_000) return
  go2rtcKicked = Date.now()
  console.error('video: 60 s sin imagen de go2rtc; lo reinicio')
  go2rtcProc.kill()
}, 10_000)
const recorder = createRecorder(
  {
    dir: join(HERE, 'recordings'),
    input: `rtsp://127.0.0.1:${cfg.rtspLocal}/${STREAM}`,
    ...cfg.record,
  },
  (m) => console.log(`grabación: ${m}`),
)
const tracker = createTracker(
  { input: `rtsp://127.0.0.1:${cfg.rtspLocal}/${STREAM}`, ffmpeg: cfg.record.ffmpeg ?? 'ffmpeg', ...cfg.track, enabled: false },
  { move, stop, gotoPreset },
  (m) => console.log(m),
)
if (cfg.track.enabled) tracker.setEnabled(true)

// Cambia el seguimiento y lo guarda en config.json: al reiniciar el puente sigue como lo dejaste.
function setTrack(b) {
  const keep = {}
  for (const k of ['enabled', 'home', 'returnAfter', 'invertX', 'invertY', 'sensitivity']) if (k in b) keep[k] = b[k]
  if ('enabled' in keep) keep.enabled = Boolean(keep.enabled)
  if ('home' in keep) keep.home = String(keep.home ?? '')
  if ('invertX' in keep) keep.invertX = Boolean(keep.invertX)
  if ('invertY' in keep) keep.invertY = Boolean(keep.invertY)
  tracker.set(keep)
  if ('enabled' in keep) tracker.setEnabled(keep.enabled)
  const s = tracker.status()
  cfg.raw.track = { ...(cfg.raw.track ?? {}), ...keep, returnAfter: s.returnAfter, sensitivity: s.sensitivity }
  writeFileSync(CONFIG, JSON.stringify(cfg.raw, null, 2) + '\n', { mode: 0o600 })
}
const clips = createClips({ remote: cfg.record.remote, rclone: cfg.record.rclone })
void discover()
// La cámara puede estar apagada al arrancar el puente: se vuelve a buscar cada minuto mientras no aparezca.
setInterval(() => {
  if (onvif.state === 'sin-onvif') void discover()
}, 60_000)
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`El puerto ${cfg.port} ya está en uso: ¿hay otro puente abierto? Ciérralo (Ctrl+C) o cambia "port".`)
    process.exit(1)
  }
  throw e
})
server.listen(cfg.port, cfg.listen, () => {
  console.log(`Puente de cámara en http://${cfg.listen === '0.0.0.0' ? 'localhost' : cfg.listen}:${cfg.port}`)
  console.log(`Token: ${cfg.token}`)
  setTimeout(async () => {
    const g = await go2rtcHas()
    if (g === 'apagado') {
      console.error(
        `\n*** go2rtc no responde en ${cfg.go2rtcApi}: no habrá video ni grabación. Descarga go2rtc en esta carpeta ` +
          `(${HERE}), ver README.md, y vuelve a arrancar el puente. ***\n`,
      )
    } else if (g === 'sin-stream') {
      console.error(`\n*** El go2rtc de ${cfg.go2rtcApi} no tiene el stream "${STREAM}". ¿Es otro go2rtc? ***\n`)
    }
  }, 3000)
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0))
