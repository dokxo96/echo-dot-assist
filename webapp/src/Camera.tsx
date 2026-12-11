// La cámara IP, a través del puente local (camera/bridge.mjs): video de go2rtc (WebRTC o MSE) y movimiento por
// ONVIF. No pasa por Home Assistant: funciona aunque todavía no lo tengas.
import { useEffect, useRef, useState, type PointerEvent as PEvent } from 'react'

const STORE = 'echo-control-camera'

// Iconos de trazo, del mismo grosor: los caracteres Unicode (✥ ⇹) se ven distintos en cada teléfono.
const ICONS: Record<string, string> = {
  move: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3',
  presets: 'M6 3h12v18l-6-4-6 4z',
  limits: 'M4 4v16M20 4v16M8 12h8M8 12l3-3M8 12l3 3M16 12l-3-3M16 12l-3 3',
  track: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6',
  rec: 'M12 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6',
  clips: 'M4 5h16v14H4zM10 9v6l5-3z',
  photo: 'M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
  full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  zin: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13M15.5 15.5L20 20M10.5 7.5v6M7.5 10.5h6',
  zout: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13M15.5 15.5L20 20M7.5 10.5h6',
}

const ZOOM_MAX = 6

interface View {
  s: number
  x: number
  y: number
}

// Zoom digital del visor: escala y desplaza la imagen en el navegador, la grabación no cambia. Con el origen
// arriba a la izquierda, escalar por k alrededor del punto (px, py) mueve el desplazamiento a p - (p - t) * k;
// después se acota para que la imagen siempre cubra el recuadro (sin bordes negros al arrastrar).
function zoomAt(v: View, k: number, px: number, py: number, w: number, h: number): View {
  const s = Math.min(ZOOM_MAX, Math.max(1, v.s * k))
  const r = s / v.s
  return clampView({ s, x: px - (px - v.x) * r, y: py - (py - v.y) * r }, w, h)
}

// El zoom con que abre el visor: el de los predeterminados del puente (en fracciones del recuadro, así vale en
// cualquier pantalla) o 2x al centro. Lo comparten el visor y el botón "Guardar como predeterminados".
export interface ZoomDefault {
  s: number
  x: number
  y: number
}
const ZOOM_START: ZoomDefault = { s: 2, x: -0.5, y: -0.5 }
let zoomNow: ZoomDefault = ZOOM_START
const fromFrac = (z: ZoomDefault, w: number, h: number) => clampView({ s: z.s, x: z.x * w, y: z.y * h }, w, h)

function clampView(v: View, w: number, h: number): View {
  if (v.s <= 1.001) return { s: 1, x: 0, y: 0 }
  return { s: v.s, x: Math.min(0, Math.max(w - w * v.s, v.x)), y: Math.min(0, Math.max(h - h * v.s, v.y)) }
}

function Icon({ name }: { name: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  )
}

const PANELS = [
  { id: 'move', label: 'Mover', ptz: true },
  { id: 'presets', label: 'Posiciones', ptz: true },
  { id: 'track', label: 'Seguir', ptz: true },
  { id: 'rec', label: 'Grabar', ptz: false },
  { id: 'clips', label: 'Clips', ptz: false },
]

interface Bridge {
  url: string
  token: string
}

function loadBridge(): Bridge | null {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? 'null')
  } catch {
    return null
  }
}

function saveBridge(b: Bridge | null) {
  if (b) localStorage.setItem(STORE, JSON.stringify(b))
  else localStorage.removeItem(STORE)
}

interface Status {
  go2rtc?: 'ok' | 'sin-stream' | 'apagado'
  camera: string | null
  ptz: boolean
  onvif: string
}

const base = (b: Bridge) => b.url.replace(/\/+$/, '')

// Todo lo que se guarda (topes, posiciones, casa, predeterminados) vive en el puente, uno solo para el iPhone y la
// Mac. Cada panel lo vuelve a leer cada pocos segundos, al volver a la pestaña o la app, y cuando otro panel de este
// mismo cliente cambió algo ('cam-changed'): así lo que se marca en un aparato aparece en el otro sin recargar.
function useLive(get: () => void, ms = 4000) {
  const ref = useRef(get)
  useEffect(() => {
    ref.current = get
  })
  useEffect(() => {
    const run = () => {
      if (document.visibilityState === 'visible') ref.current()
    }
    run()
    const id = setInterval(run, ms)
    document.addEventListener('visibilitychange', run)
    window.addEventListener('focus', run)
    window.addEventListener('cam-changed', run)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', run)
      window.removeEventListener('focus', run)
      window.removeEventListener('cam-changed', run)
    }
  }, [ms])
}
const changed = () => window.dispatchEvent(new Event('cam-changed'))

async function api<T>(b: Bridge, path: string, body?: object): Promise<T> {
  const r = await fetch(base(b) + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${b.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`)
  return data as T
}

export function CameraPage({ onBack }: { onBack?: () => void }) {
  const [bridge, setBridge] = useState<Bridge | null>(loadBridge)
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState('')
  // Móvil primero: el video manda y los controles se abren de uno en uno bajo él.
  // "limits" era una pestaña propia: ahora los topes viven dentro de Mover, junto a la cruceta.
  const [panel, setPanel] = useState(() => {
    const p = localStorage.getItem('echo-control-camera-panel') ?? ''
    return p === 'limits' ? 'move' : p
  })
  useEffect(() => localStorage.setItem('echo-control-camera-panel', panel), [panel])
  const [busy, setBusy] = useState(false)

  async function connect(b: Bridge) {
    setBusy(true)
    setError('')
    try {
      setStatus(await api<Status>(b, '/api/status'))
      setBridge(b)
      saveBridge(b)
    } catch (e) {
      const m = (e as Error).message
      setError(m === 'Failed to fetch' ? 'No llego al puente. ¿Está corriendo y la URL es correcta?' : m)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (bridge) void connect(bridge)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function forget() {
    saveBridge(null)
    setBridge(null)
    setStatus(null)
  }

  const header = (
    <header className="top">
      <div className="brand">
        <span className="dot" /> Cámara
      </div>
      <div className="row push">
        {onBack && (
          <button className="ghost" onClick={onBack}>
            Echo
          </button>
        )}
        {status && (
          <button className="ghost" onClick={forget}>
            Salir
          </button>
        )}
      </div>
    </header>
  )

  if (!bridge || !status) {
    return (
      <div className="app narrow">
        {header}
        <BridgeForm initial={bridge} busy={busy} error={error} onSubmit={connect} />
      </div>
    )
  }

  return (
    <div className="app camapp">
      {header}
      <main className="cam">
        {status.go2rtc && status.go2rtc !== 'ok' && (
          <div className="banner live">
            {status.go2rtc === 'apagado'
              ? 'go2rtc no está corriendo en la máquina del puente: no hay video. Descarga go2rtc dentro de la carpeta camera/ (ver camera/README.md) y reinicia el puente.'
              : 'El go2rtc al que llega el puente no tiene el stream "cam": probablemente es otro go2rtc. Ciérralo y reinicia el puente.'}
          </div>
        )}
        <Live bridge={bridge} ptz={status.ptz} />
        {!status.ptz && panel === '' && (
          <p className="muted small">
            {status.onvif === 'buscando'
              ? 'Buscando ONVIF en la cámara…'
              : status.onvif === 'sin-ptz'
                ? 'La cámara responde por ONVIF pero no ofrece movimiento.'
                : 'No encontré ONVIF en la cámara: solo video. Pon "onvifPort" en config.json si sabes su puerto.'}
          </p>
        )}
        {panel === 'move' && (
          <section className="card">
            <Pad bridge={bridge} onError={setError} />
            <Home bridge={bridge} onError={setError} />
            {error && <p className="error">{error}</p>}
            {/* Plegados bajo la cruceta: para marcar un tope hay que girar hasta él, así las flechas siguen a mano. */}
            <details className="fold">
              <summary>Ir al tope</summary>
              <GoLimits bridge={bridge} onError={setError} />
            </details>
            <details className="fold">
              <summary>Topes de giro</summary>
              <Limits bridge={bridge} />
            </details>
            <details className="fold">
              <summary>Predeterminados</summary>
              <Defaults bridge={bridge} />
            </details>
          </section>
        )}
        {panel === 'presets' && (
          <section className="card">
            <Presets bridge={bridge} onError={setError} />
            {error && <p className="error">{error}</p>}
          </section>
        )}
        {panel === 'track' && <Tracking bridge={bridge} />}
        {panel === 'rec' && <Recording bridge={bridge} />}
        {panel === 'clips' && <Clips bridge={bridge} />}
      </main>
      {/* Abajo, al alcance del pulgar: un panel a la vez; tocar el abierto lo cierra y deja solo el video. */}
      <nav className="dock" aria-label="Controles de la cámara">
        {PANELS.filter((p) => status.ptz || !p.ptz).map((p) => (
          <button
            key={p.id}
            className={panel === p.id ? 'on' : ''}
            aria-pressed={panel === p.id}
            onClick={() => setPanel(panel === p.id ? '' : p.id)}
          >
            <Icon name={p.id} />
            <span>{p.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

function BridgeForm(props: {
  initial: Bridge | null
  busy: boolean
  error: string
  onSubmit: (b: Bridge) => void
}) {
  // Servida por el propio puente, la URL es la de esta página.
  const guess = location.port === '8090' ? location.origin : ''
  const [url, setUrl] = useState(props.initial?.url ?? guess)
  const [token, setToken] = useState(props.initial?.token ?? '')
  const insecure = location.protocol === 'https:' && url.startsWith('http://')

  return (
    <form
      className="card login"
      onSubmit={(e) => {
        e.preventDefault()
        props.onSubmit({ url: url.trim(), token: token.trim() })
      }}
    >
      <p className="muted">
        Conecta con el puente de la cámara (<code>camera/bridge.mjs</code>) que corre en tu Mac o en el mini PC.
      </p>
      <label>
        URL del puente
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://192.168.100.20:8090" required />
      </label>
      {insecure && (
        <p className="warn">
          Esta página es https y el navegador bloqueará una URL http://. Abre la app desde el propio puente
          (http://…:8090) o usa la dirección https de <code>tailscale serve</code>.
        </p>
      )}
      <label>
        Token
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="El que imprime el puente al arrancar"
          required
        />
      </label>
      {props.error && <p className="error">{props.error}</p>}
      <button className="primary" disabled={props.busy}>
        {props.busy ? 'Conectando…' : 'Conectar'}
      </button>
    </form>
  )
}

// <video-stream> es el reproductor de go2rtc: intenta WebRTC y cae a MSE. Se carga del puente, así siempre
// coincide con la versión de go2rtc que sirve el video.
function Live({ bridge, ptz }: { bridge: Bridge; ptz: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => new Date())
  const [rec, setRec] = useState<Pick<Rec, 'enabled' | 'motion' | 'held'> | null>(null)
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  // El estado de la grabación sobre el video, como en un monitor de vigilancia: se ve sin abrir nada.
  useEffect(() => {
    const get = () => api<Rec>(bridge, '/api/record').then(setRec, () => setRec(null))
    void get()
    const id = setInterval(get, 5000)
    return () => clearInterval(id)
  }, [bridge])
  const state = !rec?.enabled ? '' : rec.held ? 'En pausa' : rec.motion ? 'Grabando' : 'Vigilando'

  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 })
  const zoomHome = useRef<ZoomDefault>(ZOOM_START)
  // Abre con el zoom predeterminado; "Restaurar predeterminados" lo vuelve a poner con el evento cam-zoom.
  useEffect(() => {
    const apply = (z: ZoomDefault) => {
      zoomHome.current = z
      const el = box.current?.parentElement
      if (el) setView(fromFrac(z, el.clientWidth, el.clientHeight))
    }
    api<{ zoom?: ZoomDefault } | null>(bridge, '/api/defaults').then(
      (d) => apply(d?.zoom ?? ZOOM_START),
      () => apply(ZOOM_START),
    )
    const on = (e: Event) => apply((e as CustomEvent<ZoomDefault>).detail)
    window.addEventListener('cam-zoom', on)
    return () => window.removeEventListener('cam-zoom', on)
  }, [bridge])
  const viewRef = useRef(view)
  useEffect(() => {
    viewRef.current = view
    const el = box.current?.parentElement
    if (el?.clientWidth) zoomNow = { s: view.s, x: view.x / el.clientWidth, y: view.y / el.clientHeight }
  }, [view])
  const touches = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ d: number; mx: number; my: number } | null>(null)
  const lastTap = useRef(0)
  // Un deslizamiento con un dedo y sin zoom gira la cámara. Como arrastrar un mapa: deslizar a la izquierda
  // trae lo que está a la derecha. La dirección sale del trazo y el tiempo de giro de su largo.
  const swipe = useRef<{ x: number; y: number; multi: boolean; at: number; view: View } | null>(null)
  const swipeStop = useRef(0)
  const [turning, setTurning] = useState('')
  const turn = (dx: number, dy: number, w: number) => {
    const ms = Math.min(3000, Math.max(300, (Math.max(Math.abs(dx), Math.abs(dy)) / w) * 3000))
    // Un solo eje, el dominante, a la velocidad de las flechas: con pan y tilt a la vez la CAM720 hace solo el
    // tilt, y como el dedo nunca va recto, un deslizamiento horizontal solo bajaba un poco la cámara.
    const across = Math.abs(dx) >= Math.abs(dy)
    const x = across ? (dx < 0 ? 0.5 : -0.5) : 0
    const y = across ? 0 : dy < 0 ? -0.5 : 0.5
    clearTimeout(swipeStop.current)
    setTurning(across ? (dx < 0 ? 'Girando a la derecha' : 'Girando a la izquierda') : dy < 0 ? 'Bajando' : 'Subiendo')
    api<{ limit?: boolean }>(bridge, '/api/ptz', { x, y }).then(
      (r) => r.limit && setTurning('Tope: no gira más hacia allá'),
      (e) => setTurning(e.message),
    )
    swipeStop.current = window.setTimeout(() => {
      void api(bridge, '/api/ptz', { stop: true }).catch(() => {})
      setTurning('')
    }, ms)
  }
  const rect = () => box.current!.parentElement!.getBoundingClientRect()
  const zoomBy = (k: number) => {
    const r = rect()
    setView((v) => zoomAt(v, k, r.width / 2, r.height / 2, r.width, r.height))
  }
  // Rueda o pellizco del trackpad (llega como rueda con ctrl) en la computadora. No pasivo para que la página no
  // se desplace mientras tanto.
  useEffect(() => {
    const el = box.current?.parentElement
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && viewRef.current.s === 1) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      setView((v) => zoomAt(v, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - r.left, e.clientY - r.top, r.width, r.height))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  const down = (e: PEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    try {
      e.currentTarget.setPointerCapture(e.pointerId) // el arrastre sigue aunque el dedo salga del recuadro
    } catch {}
    const r = rect()
    touches.current.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top })
    if (touches.current.size === 1)
      swipe.current = { x: e.clientX - r.left, y: e.clientY - r.top, multi: false, at: Date.now(), view: viewRef.current }
    else if (swipe.current) swipe.current.multi = true
    if (touches.current.size === 2) {
      const [a, b] = [...touches.current.values()]
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }
    } else if (touches.current.size === 1) {
      // Doble toque: vuelve a 1x, o acerca 2,5x donde tocaste si estaba sin zoom.
      const now = Date.now()
      if (now - lastTap.current < 300) {
        const p = touches.current.get(e.pointerId)!
        setView((v) => (v.s > 1 ? { s: 1, x: 0, y: 0 } : zoomAt(v, zoomHome.current.s, p.x, p.y, r.width, r.height)))
        lastTap.current = 0
      } else lastTap.current = now
    }
  }
  const moveP = (e: PEvent) => {
    const prev = touches.current.get(e.pointerId)
    if (!prev) return
    const r = rect()
    const p = { x: e.clientX - r.left, y: e.clientY - r.top }
    touches.current.set(e.pointerId, p)
    if (touches.current.size >= 2 && pinch.current) {
      const [a, b] = [...touches.current.values()]
      const d = Math.hypot(a.x - b.x, a.y - b.y)
      const mx = (a.x + b.x) / 2
      const my = (a.y + b.y) / 2
      const last = pinch.current
      pinch.current = { d, mx, my }
      // Escala alrededor del punto medio y lo sigue si los dedos se desplazan juntos.
      setView((v) => {
        const z = zoomAt(v, d / last.d, last.mx, last.my, r.width, r.height)
        return clampView({ ...z, x: z.x + mx - last.mx, y: z.y + my - last.my }, r.width, r.height)
      })
    } else if (touches.current.size === 1 && viewRef.current.s > 1) {
      setView((v) => clampView({ ...v, x: v.x + p.x - prev.x, y: v.y + p.y - prev.y }, r.width, r.height))
    }
  }
  const up = (e: PEvent) => {
    const r = rect()
    const p = touches.current.has(e.pointerId) ? { x: e.clientX - r.left, y: e.clientY - r.top } : null
    const sw = swipe.current
    // Sin zoom cualquier deslizamiento gira; con zoom solo uno rápido (un golpe de menos de 250 ms), porque el
    // arrastre lento desplaza la imagen. Ese golpe no debe mover la imagen: vuelve a como estaba.
    if (p && sw && !sw.multi && touches.current.size === 1 && ptz && e.type === 'pointerup') {
      const dx = p.x - sw.x
      const dy = p.y - sw.y
      const flick = Date.now() - sw.at < 250
      if (Math.hypot(dx, dy) > 40 && (sw.view.s === 1 || flick)) {
        if (sw.view.s > 1) setView(sw.view)
        turn(dx, dy, r.width)
      }
    }
    if (touches.current.size === 1) swipe.current = null
    touches.current.delete(e.pointerId)
    if (touches.current.size < 2) pinch.current = null
  }

  useEffect(() => {
    let el: HTMLElement | null = null
    let gone = false
    import(/* @vite-ignore */ `${base(bridge)}/video-stream.js`)
      .then(() => {
        if (gone || !box.current) return
        el = document.createElement('video-stream')
        // Propiedades, no atributos: VideoRTC no lee atributos. WebRTC primero (menos retraso) y si no conecta
        // (puertos UDP cerrados, fuera de casa) MSE, que va por el mismo WebSocket.
        const player = el as HTMLElement & { src: string; mode: string }
        player.mode = 'webrtc,mse'
        player.src = `${base(bridge)}/api/ws?token=${encodeURIComponent(bridge.token)}`
        box.current.appendChild(el)
      })
      .catch(() => setError('No pude cargar el reproductor de go2rtc desde el puente (¿go2rtc está corriendo?).'))
    return () => {
      gone = true
      el?.remove()
    }
  }, [bridge])

  function photo() {
    const v = box.current?.querySelector('video')
    if (!v || !v.videoWidth) return
    const c = document.createElement('canvas')
    c.width = v.videoWidth
    c.height = v.videoHeight
    c.getContext('2d')!.drawImage(v, 0, 0)
    const a = document.createElement('a')
    a.href = c.toDataURL('image/jpeg', 0.92)
    a.download = `camara-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`
    a.click()
  }

  return (
    <section
      className={`screen${view.s > 1 ? ' zoomed' : ''}${ptz ? ' swipes' : ''}`}
      aria-label="Video en vivo"
      onPointerDown={down}
      onPointerMove={moveP}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {/* Sin transform: en el iPhone un <video> con un ancestro transformado se ve negro y su pantalla completa
          nativa se queda colgada (solo se salía bloqueando el teléfono). El zoom agranda la caja y la corre. */}
      <div
        className="video"
        ref={box}
        style={
          view.s > 1
            ? { left: view.x, top: view.y, width: `${view.s * 100}%`, height: `${view.s * 100}%` }
            : undefined
        }
      />
      <div className="osd top" aria-live="polite">
        <span className={`lamp${rec?.motion && !rec.held ? ' hot' : ''}`} aria-hidden="true" />
        <span>{state || 'En vivo'}</span>
        <time>{now.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
      </div>
      {turning && <div className="osd turning" role="status">{turning}</div>}
      <div className="osd zoom" role="group" aria-label="Zoom digital">
        <button className="icon-btn" onClick={() => zoomBy(1 / 1.5)} disabled={view.s <= 1} aria-label="Alejar" title="Alejar">
          <Icon name="zout" />
        </button>
        {view.s > 1 && (
          <button className="icon-btn level" onClick={() => setView({ s: 1, x: 0, y: 0 })} aria-label="Volver a 1x" title="Volver a 1x">
            {view.s.toFixed(1)}x
          </button>
        )}
        <button className="icon-btn" onClick={() => zoomBy(1.5)} disabled={view.s >= ZOOM_MAX} aria-label="Acercar" title="Acercar">
          <Icon name="zin" />
        </button>
      </div>
      <div className="osd actions">
        <button className="icon-btn" onClick={photo} aria-label="Guardar foto" title="Guardar foto">
          <Icon name="photo" />
        </button>
        <button
          className="icon-btn"
          onClick={() => {
            // iPhone no deja poner en pantalla completa más que el <video> mismo.
            const screen = box.current?.parentElement
            const v = box.current?.querySelector('video') as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
            if (screen?.requestFullscreen) void screen.requestFullscreen()
            else v?.webkitEnterFullscreen?.()
          }}
          aria-label="Pantalla completa"
          title="Pantalla completa"
        >
          <Icon name="full" />
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  )
}

// Mantener apretado mueve; soltar detiene. El puente detiene solo a los 3 s por si se pierde el "soltar".
function Pad({ bridge, onError }: { bridge: Bridge; onError: (m: string) => void }) {
  const send = (body: object) =>
    api<{ limit?: boolean }>(bridge, '/api/ptz', body)
      .then((r) => {
        // Soltar el botón no borra el aviso del tope.
        if (r.limit) onError('Tope alcanzado: no gira más hacia allá.')
        else if (!('stop' in body)) onError('')
      })
      .catch((e) => onError(e.message))
  const dir = (label: string, x: number, y: number, area: string) => (
    <button
      style={{ gridArea: area }}
      aria-label={label}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        void send({ x, y })
      }}
      onPointerUp={() => void send({ stop: true })}
      onPointerCancel={() => void send({ stop: true })}
      onContextMenu={(e) => e.preventDefault()}
    >
      {label === 'Arriba' ? '▲' : label === 'Abajo' ? '▼' : label === 'Izquierda' ? '◀' : '▶'}
    </button>
  )
  return (
    <div className="pad">
      {dir('Arriba', 0, 0.5, 'up')}
      {dir('Izquierda', -0.5, 0, 'left')}
      <button style={{ gridArea: 'mid' }} className="ghost" aria-label="Parar" onClick={() => void send({ stop: true })}>
        ■
      </button>
      {dir('Derecha', 0.5, 0, 'right')}
      {dir('Abajo', 0, -0.5, 'down')}
    </div>
  )
}

// Casa: la posición preferida, a la que vuelve el seguimiento, termina la prueba y va al arrancar el puente.
function Home({ bridge, onError }: { bridge: Bridge; onError: (m: string) => void }) {
  const [home, setHome] = useState('')
  const [msg, setMsg] = useState('')
  useEffect(() => {
    api<{ home: string }>(bridge, '/api/home').then((r) => setHome(r.home), () => {})
  }, [bridge])
  const post = (b: object, ok: string) =>
    api<{ home: string }>(bridge, '/api/home', b).then(
      (r) => {
        setHome(r.home)
        setMsg(ok)
        onError('')
      },
      (e) => onError(e.message),
    )
  return (
    <div className="row home">
      <button disabled={!home} onClick={() => void post({ go: true }, '')}>
        Ir a casa
      </button>
      <button className="ghost" onClick={() => void post({ set: true }, 'Casa guardada: aquí vuelve sola.')}>
        Fijar casa aquí
      </button>
      {msg && <span className="muted small">{msg}</span>}
    </div>
  )
}

// Ir a un tope con el otro eje centrado (a medio camino entre sus topes), o al centro de todo.
function GoLimits({ bridge, onError }: { bridge: Bridge; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false)
  const go = (b: object) => {
    setBusy(true)
    api(bridge, '/api/limits/go', b)
      .then(() => onError(''), (e) => onError(e.message))
      .finally(() => setBusy(false))
  }
  return (
    <div className="golimits">
      <p className="muted small">Con el otro eje centrado entre sus topes.</p>
      <div className="cross" role="group" aria-label="Ir al tope">
        <button style={{ gridArea: 'up' }} disabled={busy} onClick={() => go({ side: 'up' })}>Arriba</button>
        <button style={{ gridArea: 'left' }} disabled={busy} onClick={() => go({ side: 'left' })}>Izquierda</button>
        <button style={{ gridArea: 'mid' }} disabled={busy} onClick={() => go({ center: true })}>Centro</button>
        <button style={{ gridArea: 'right' }} disabled={busy} onClick={() => go({ side: 'right' })}>Derecha</button>
        <button style={{ gridArea: 'down' }} disabled={busy} onClick={() => go({ side: 'down' })}>Abajo</button>
      </div>
      {busy && (
        <button className="ghost" onClick={() => void api(bridge, '/api/limits/go', { cancel: true })}>
          Parar
        </button>
      )}
    </div>
  )
}

interface Defaults {
  limits: Record<string, number | null>
  positions: { token: string; name: string }[]
  home: string
  zoom?: ZoomDefault
  saved: number
}

// Una foto de los topes, las posiciones, la casa y el zoom actuales, para volver a ellos. El puente los vuelve a
// poner solo tras una primera calibración, que borra topes y posiciones.
function Defaults({ bridge }: { bridge: Bridge }) {
  const [d, setD] = useState<Defaults | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  useLive(() => void api<Defaults | null>(bridge, '/api/defaults').then(setD, (e) => setMsg(e.message)))
  const post = (b: object, ok: string) => {
    setBusy(true)
    api<Defaults>(bridge, '/api/defaults', b)
      .then(
        (r) => {
          setD(r)
          setMsg(ok)
          changed()
          if ('restore' in b && r.zoom) window.dispatchEvent(new CustomEvent('cam-zoom', { detail: r.zoom }))
        },
        (e) => setMsg(e.message),
      )
      .finally(() => setBusy(false))
  }
  const tops = d ? Object.values(d.limits ?? {}).filter((v) => v != null).length : 0
  return (
    <div className="defaults">
      <p className="muted small">
        {d
          ? `Guardados el ${new Date(d.saved).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' })}: ${tops} de 4 topes, ${d.positions.length} posiciones${d.home ? ', casa' : ''} y zoom ${(d.zoom?.s ?? 2).toFixed(1)}x. Vuelven solos si recalibras desde cero.`
          : 'Guarda los topes, las posiciones, la casa y el zoom de ahora para volver a ellos cuando quieras.'}
      </p>
      <div className="row">
        <button
          disabled={busy}
          onClick={() =>
            (!d || confirm('¿Reemplazar los predeterminados por lo de ahora?')) &&
            post({ save: true, zoom: zoomNow }, 'Predeterminados guardados.')
          }
        >
          Guardar como predeterminados
        </button>
        {d && (
          <button
            className="ghost"
            disabled={busy}
            onClick={() =>
              confirm('¿Volver a los predeterminados? Se reemplazan los topes y las posiciones de ahora.') &&
              post({ restore: true }, 'Predeterminados restaurados; la cámara va a casa.')
            }
          >
            Restaurar
          </button>
        )}
      </div>
      {msg && <p className="muted small">{msg}</p>}
    </div>
  )
}

interface LimitsState {
  mode: 'camara' | 'estimada' | 'probar'
  limits: { left: number | null; right: number | null; up: number | null; down: number | null }
  calibrated?: boolean
  first?: boolean
  restored?: boolean
}

// Topes de giro: marcas hasta dónde puede girar y el puente no deja pasar (flechas y seguimiento).
function Limits({ bridge }: { bridge: Bridge }) {
  const [l, setL] = useState<LimitsState | null>(null)
  const [msg, setMsg] = useState('')
  const [calibrating, setCalibrating] = useState(false)
  useLive(() => void api<LimitsState>(bridge, '/api/limits').then(setL, (e) => setMsg(e.message)))
  if (!l) return null
  const post = (b: object, ok: string) =>
    api<LimitsState>(bridge, '/api/limits', b).then(
      (r) => {
        setL(r)
        setMsg(ok)
        changed()
      },
      (e) => setMsg(e.message),
    )
  const side = (k: keyof LimitsState['limits'], label: string) => (
    <button className={l.limits[k] != null ? 'primary' : ''} onClick={() => void post({ mark: k }, `Tope ${label.toLowerCase()} guardado.`)}>
      {label}
    </button>
  )
  return (
    <div className="limits">
      <p className="muted small">
        Gira con las flechas hasta el borde que quieres y toca ese lado. Los resaltados ya tienen tope.
        {l.mode === 'estimada' &&
          ' Esta cámara no dice su posición: se calcula por tiempo y se desvía. Recalibrar la lleva a su esquina de abajo a la izquierda (tarda ~40 s) y desde ahí cuenta de nuevo.'}
        {l.mode === 'estimada' && !l.calibrated && ' Calibra antes de marcar los topes y la casa.'}
      </p>
      <div className="cross" role="group" aria-label="Marcar tope aquí">
        <span style={{ gridArea: 'up' }}>{side('up', 'Arriba')}</span>
        <span style={{ gridArea: 'left' }}>{side('left', 'Izquierdo')}</span>
        <span style={{ gridArea: 'right' }}>{side('right', 'Derecho')}</span>
        <span style={{ gridArea: 'down' }}>{side('down', 'Abajo')}</span>
      </div>
      <div className="row">
        <button className="ghost" onClick={() => void post({ clear: true }, 'Topes quitados.')}>
          Quitar topes
        </button>
        {l.mode === 'estimada' && (
          <button
            className={l.calibrated ? 'ghost' : 'primary'}
            disabled={calibrating}
            title="Si la moviste con la app de Jooan o se fue a la pared: la lleva a su esquina y cuenta desde ahí"
            onClick={() => {
              setCalibrating(true)
              setMsg('Calibrando: va a su esquina de abajo a la izquierda…')
              void api<LimitsState>(bridge, '/api/limits', { calibrate: true })
                .then(
                  (r) => {
                    setL(r)
                    changed()
                    setMsg(
                      r.restored
                        ? 'Calibrada, con los topes y posiciones predeterminados, y de vuelta a casa.'
                        : r.first
                          ? 'Calibrada. Ahora marca los topes y la casa.'
                          : 'Calibrada y de vuelta a casa.',
                    )
                  },
                  (e) => setMsg(e.message),
                )
                .finally(() => setCalibrating(false))
            }}
          >
            {calibrating ? 'Calibrando…' : 'Recalibrar'}
          </button>
        )}
      </div>
      {msg && <p className="muted small">{msg}</p>}
      <TestRun bridge={bridge} />
    </div>
  )
}

interface TestState {
  running: boolean
  step: string
  steps: { label: string; result: string }[]
  error: string
}

// Prueba de una vez: cada posición guardada y cada tope, para ver la imagen y confirmar que se detiene.
function TestRun({ bridge }: { bridge: Bridge }) {
  const [t, setT] = useState<TestState | null>(null)
  const [error, setError] = useState('')
  const running = t?.running ?? false

  useEffect(() => {
    const get = () => api<TestState>(bridge, '/api/limits/test').then(setT, (e) => setError(e.message))
    void get()
    if (!running) return
    const id = setInterval(get, 1000)
    return () => clearInterval(id)
  }, [bridge, running])

  const post = (b: object) => api<TestState>(bridge, '/api/limits/test', b).then(setT, (e) => setError(e.message))

  return (
    <div className="test">
      {running ? (
        <button className="ghost" onClick={() => void post({ cancel: true })}>
          Cancelar prueba
        </button>
      ) : (
        <>
          <button onClick={() => void post({})}>Probar posiciones y topes</button>
          <p className="muted small">Pasa por cada posición guardada y empuja hacia cada tope. Mira el video mientras tanto.</p>
        </>
      )}
      {running && <p className="rec on">● {t?.step || 'Empezando…'}</p>}
      {t && t.steps.length > 0 && (
        <ol className="small">
          {t.steps.map((s, i) => (
            <li key={i}>
              {s.label}: <span className={s.result.startsWith('no ') ? 'error' : 'muted'}>{s.result}</span>
            </li>
          ))}
        </ol>
      )}
      {(t?.error || error) && <p className="error">{t?.error || error}</p>}
    </div>
  )
}

interface Preset {
  token: string
  name: string
}

interface Tour {
  on: boolean
  dwell: number
  at: string | null
  error: string
}

// Posiciones guardadas en la cámara (ONVIF) y el recorrido entre ellas, que corre en el puente.
function Presets({ bridge, onError }: { bridge: Bridge; onError: (m: string) => void }) {
  const [list, setList] = useState<Preset[]>([])
  const [tour, setTour] = useState<Tour | null>(null)
  const [name, setName] = useState('')
  const [dwell, setDwell] = useState(20)
  const [home, setHome] = useState('')

  const run = async <T,>(p: Promise<T>) => {
    try {
      const r = await p
      onError('')
      return r
    } catch (e) {
      onError((e as Error).message)
    }
  }
  const refresh = async () => {
    const l = await run(api<Preset[]>(bridge, '/api/presets'))
    if (l) setList(l)
    const h = await api<{ home: string }>(bridge, '/api/track').catch(() => null)
    setHome(h?.home ?? '')
    const t = await run(api<Tour>(bridge, '/api/tour'))
    if (t) {
      setTour(t)
      if (t.error) onError(`Recorrido detenido: ${t.error}`)
    }
  }

  const edit = async (b: object) => {
    const l = await run(api<Preset[]>(bridge, '/api/presets/edit', b))
    if (l) setList(l)
    changed()
  }

  useLive(() => void refresh())

  return (
    <div className="presets">
      <h2>Posiciones guardadas</h2>
      {/* Casa la guarda el puente aparte (la CAM720 no guarda posiciones): se ve aquí, fuera del recorrido. */}
      {home && !list.some((p) => p.token === home) && (
        <div className="poslist">
          <div className="posrow">
            <span className="n" aria-hidden="true">⌂</span>
            <button
              className="grow name"
              onClick={() => void run(api(bridge, '/api/presets/goto', { token: home })).then(refresh)}
            >
              Casa <span className="muted small">· no entra en el recorrido</span>
            </button>
          </div>
        </div>
      )}
      {list.length === 0 ? (
        <p className="muted small">
          Todavía no hay posiciones para el recorrido. Gira la cámara, escribe un nombre abajo y toca Guardar aquí.
        </p>
      ) : (
        <p className="muted small">El número es el orden del recorrido. Toca un nombre para ir ahí.</p>
      )}
      {/* Una lista numerada porque el orden importa: es la secuencia que sigue el recorrido. */}
      <ol className="poslist">
        {list.map((p, i) => (
          <li key={p.token} className={tour?.on && tour.at === p.name ? 'here' : ''}>
            <span className="n" aria-hidden="true">{i + 1}</span>
            <button
              className="grow name"
              onClick={() => void run(api(bridge, '/api/presets/goto', { token: p.token })).then(refresh)}
            >
              {p.name}
              {tour?.on && tour.at === p.name && <span className="muted small"> · ahora</span>}
            </button>
            <button
              className="ghost sq"
              disabled={i === 0}
              aria-label={`Subir ${p.name}`}
              onClick={() => void edit({ token: p.token, move: -1 })}
            >
              ↑
            </button>
            <button
              className="ghost sq"
              disabled={i === list.length - 1}
              aria-label={`Bajar ${p.name}`}
              onClick={() => void edit({ token: p.token, move: 1 })}
            >
              ↓
            </button>
            <button
              className="ghost sq"
              aria-label={`Renombrar ${p.name}`}
              onClick={() => {
                const n = prompt('Nuevo nombre', p.name)?.trim()
                if (n && n !== p.name) void edit({ token: p.token, name: n })
              }}
            >
              ✎
            </button>
            <button
              className="ghost sq"
              aria-label={`Borrar ${p.name}`}
              onClick={() => confirm(`¿Borrar "${p.name}"?`) && void edit({ token: p.token, remove: true })}
            >
              ✕
            </button>
          </li>
        ))}
      </ol>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          void run(api(bridge, '/api/presets', { name: name.trim() })).then(() => {
            setName('')
            changed()
          })
        }}
      >
        <input className="grow" value={name} onChange={(e) => setName(e.target.value)} placeholder="Puerta, patio…" />
        <button>Guardar aquí</button>
      </form>

      <h2>Recorrido</h2>
      <div className="row">
        <label className="grow inline">
          Cada
          <input
            type="number"
            min={5}
            max={600}
            value={dwell}
            onChange={(e) => setDwell(Number(e.target.value))}
          />
          s
        </label>
        <button
          className={tour?.on ? 'primary' : ''}
          disabled={!tour?.on && list.length < 2}
          onClick={() => void run(api<Tour>(bridge, '/api/tour', { on: !tour?.on, dwell })).then((t) => t && setTour(t))}
        >
          {tour?.on ? 'Detener' : 'Iniciar'}
        </button>
      </div>
      <p className="muted small">
        {tour?.on
          ? `Recorriendo · ahora en ${tour.at ?? '…'} · sigue aunque cierres la página`
          : list.length < 2
            ? 'Guarda al menos 2 posiciones para el recorrido.'
            : `Va ${list.map((p) => p.name).join(' → ')} y vuelve a empezar. Mover a mano lo detiene.`}
      </p>
    </div>
  )
}

interface Track {
  enabled: boolean
  moves: number
  away: boolean
  paused: boolean
  home: string
  returnAfter: number
  invertX: boolean
  invertY: boolean
  error: string
}

// Seguimiento automático, hecho por el puente: gira hacia lo que se mueve y vuelve a "casa" al rato.
function Tracking({ bridge }: { bridge: Bridge }) {
  const [t, setT] = useState<Track | null>(null)
  const [list, setList] = useState<{ token: string; name: string }[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    const get = () => api<Track>(bridge, '/api/track').then(setT, (e) => setError(e.message))
    void get()
    const id = setInterval(get, 3000)
    return () => clearInterval(id)
  }, [bridge])
  useLive(() => void api<{ token: string; name: string }[]>(bridge, '/api/presets').then(setList, () => {}), 10000)

  if (!t) return null
  const set = (b: Partial<Track>) =>
    api<Track>(bridge, '/api/track', b).then(
      (r) => {
        setT(r)
        setError('')
      },
      (e) => setError(e.message),
    )

  return (
    <section className="card">
      <h2>Seguimiento automático</h2>
      <label className="toggle">
        <span>
          Seguir lo que se mueve
          <small className="muted">Apaga el recorrido. Si mueves la cámara a mano, espera 30 s.</small>
        </span>
        <input type="checkbox" role="switch" checked={t.enabled} onChange={() => void set({ enabled: !t.enabled })} />
      </label>
      {t.enabled && (
        <p className={t.paused ? 'rec' : 'rec on'}>
          {t.paused ? 'En pausa: la moviste a mano' : '● Siguiendo'} · {t.moves} giros
        </p>
      )}
      <label className="inline">
        Volver a
        <select value={t.home} onChange={(e) => void set({ home: e.target.value })} aria-label="Casa">
          <option value="">(no volver)</option>
          {t.home.startsWith('pos:') && <option value={t.home}>Casa (guardada en el puente)</option>}
          {list.map((p) => (
            <option key={p.token} value={p.token}>
              {p.name}
            </option>
          ))}
        </select>
        tras
        <input
          type="number"
          min={10}
          max={3600}
          defaultValue={t.returnAfter}
          onBlur={(e) => void set({ returnAfter: Number(e.target.value) })}
          aria-label="Segundos"
        />
        s sin movimiento
      </label>
      <label className="inline">
        <input type="checkbox" checked={t.invertX} onChange={() => void set({ invertX: !t.invertX })} />
        Invertir izquierda/derecha
      </label>
      <label className="inline">
        <input type="checkbox" checked={t.invertY} onChange={() => void set({ invertY: !t.invertY })} />
        Invertir arriba/abajo
      </label>
      {(t.error || error) && <p className="error">{t.error || error}</p>}
    </section>
  )
}

interface Rec {
  enabled: boolean
  held?: boolean
  motion: boolean
  clips: number
  uploaded: number
  pending: number
  lastUpload: string | null
  error: string
  remote: string
  keepDays: number
}

// Grabación por movimiento y subida a la nube (rclone), en el puente.
function Recording({ bridge }: { bridge: Bridge }) {
  const [rec, setRec] = useState<Rec | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const get = () => api<Rec>(bridge, '/api/record').then(setRec, (e) => setError(e.message))
    void get()
    const id = setInterval(get, 3000)
    return () => clearInterval(id)
  }, [bridge])

  if (!rec) return null
  const toggle = () =>
    api<Rec>(bridge, '/api/record', { enabled: !rec.enabled }).then(setRec, (e) => setError(e.message))

  return (
    <section className="card">
      <h2>Grabación por movimiento</h2>
      <label className="toggle">
        <span>
          Grabar y subir a la nube
          <small className="muted">{rec.remote ? `a ${rec.remote}` : 'falta "remote" en config.json'}</small>
        </span>
        <input type="checkbox" role="switch" checked={rec.enabled} onChange={() => void toggle()} />
      </label>
      {rec.enabled && (
        <p className={rec.motion ? 'rec on' : 'rec'}>{rec.held ? 'En pausa durante la prueba de topes' : rec.motion ? '● Grabando: hay movimiento' : 'Vigilando…'}</p>
      )}
      <p className="muted small">
        {rec.uploaded} clips subidos{rec.pending ? ` · ${rec.pending} por subir` : ''}
        {rec.lastUpload ? ` · último ${rec.lastUpload.replace('.mp4', '').replace('T', ' ')}` : ''}
        {rec.keepDays ? ` · se borran a los ${rec.keepDays} días` : ''}
      </p>
      {(rec.error || error) && <p className="error">{rec.error || error}</p>}
    </section>
  )
}

interface Clip {
  name: string
  size: number
  time: string // HH:MM:SS
}

const dayLabel = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' })

// Los clips que subió la grabación, por día y por hora, servidos por el puente desde la nube.
function Clips({ bridge }: { bridge: Bridge }) {
  const [days, setDays] = useState<string[] | null>(null)
  const [day, setDay] = useState('')
  const [clips, setClips] = useState<Clip[] | null>(null)
  const [playing, setPlaying] = useState<Clip | null>(null)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)

  const loadDays = () =>
    api<{ days: string[] }>(bridge, '/api/clips').then(
      (r) => {
        setDays(r.days)
        setError('')
        setDay((d) => d || r.days[0] || '')
        setTick((t) => t + 1)
      },
      (e) => setError(e.message),
    )

  useEffect(() => {
    void loadDays()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge])

  useEffect(() => {
    if (!day) return
    let gone = false
    api<{ clips: Clip[] }>(bridge, `/api/clips/${day}`).then(
      (r) => {
        if (gone) return
        setClips(r.clips)
        setError('')
      },
      (e) => !gone && setError(e.message),
    )
    return () => {
      gone = true
    }
  }, [bridge, day, tick])

  const hours = new Map<string, Clip[]>()
  for (const c of clips ?? []) {
    const h = c.time.slice(0, 2)
    hours.set(h, [...(hours.get(h) ?? []), c])
  }
  const src = (c: Clip) =>
    `${base(bridge)}/api/clips/${day}/${encodeURIComponent(c.name)}?token=${encodeURIComponent(bridge.token)}`
  // Borrar en la nube. En Google Drive van a la papelera (se recuperan unos 30 días desde drive.google.com).
  const [deleting, setDeleting] = useState(false)
  const remove = (what: string, names?: string[]) => {
    if (!confirm(`¿Borrar ${what} de la nube? En Google Drive van a la papelera y se recuperan desde ahí unos 30 días.`))
      return
    setDeleting(true)
    api<{ removed: number }>(bridge, '/api/clips/delete', { day, names })
      .then(
        () => {
          if (!names || names.includes(playing?.name ?? '')) setPlaying(null)
          if (!names || names.length === clips?.length) {
            setDay('')
            setClips(null)
            void loadDays()
          } else setTick((t) => t + 1)
        },
        (e) => setError(e.message),
      )
      .finally(() => setDeleting(false))
  }

  return (
    <section className="card live clips">
      <div className="split">
        <h2>Clips grabados</h2>
        <button className="ghost" onClick={() => void loadDays()}>
          Actualizar
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {days && days.length === 0 && <p className="muted small">Todavía no hay clips en la nube.</p>}
      {days && days.length > 0 && (
        <div className="row">
          <select
            className="grow"
            value={day}
            onChange={(e) => {
              setDay(e.target.value)
              setClips(null)
              setPlaying(null)
            }}
            aria-label="Día"
          >
            {days.map((d) => (
              <option key={d} value={d}>
                {dayLabel(d)}
              </option>
            ))}
          </select>
          {clips && clips.length > 0 && (
            <button
              className="ghost danger"
              disabled={deleting}
              onClick={() => remove(clips.length === 1 ? `el único clip de ${dayLabel(day)}` : `los ${clips.length} clips de ${dayLabel(day)}`)}
            >
              Borrar día
            </button>
          )}
        </div>
      )}
      {playing && (
        <div className="player">
          <video key={playing.name} src={src(playing)} controls autoPlay playsInline />
          <div className="row">
            <span className="muted grow">
              {dayLabel(day)} · {playing.time}
            </span>
            <a className="button ghost" href={src(playing)} download={playing.name}>
              Descargar
            </a>
            <button
              className="ghost danger"
              disabled={deleting}
              onClick={() => remove(`el clip de las ${playing.time}`, [playing.name])}
            >
              Borrar
            </button>
          </div>
        </div>
      )}
      {clips && clips.length === 0 && <p className="muted small">Sin clips este día.</p>}
      {[...hours].map(([h, list]) => (
        <div key={h} className="hour">
          <div className="split">
            <h3>
              {h}:00 <span className="muted small">· {list.length}</span>
            </h3>
            <button
              className="ghost danger"
              disabled={deleting}
              onClick={() => remove(list.length === 1 ? `el clip de las ${list[0].time}` : `los ${list.length} clips de las ${h}:00`, list.map((c) => c.name))}
            >
              Borrar hora
            </button>
          </div>
          <div className="row">
            {list.map((c) => (
              <button
                key={c.name}
                className={playing?.name === c.name ? 'primary' : ''}
                onClick={() => setPlaying(c)}
              >
                {c.time.slice(0, 5)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}
