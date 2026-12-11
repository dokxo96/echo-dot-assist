import { useEffect, useRef, useState } from 'react'
import {
  connect,
  findEchos,
  normalizeUrl,
  subscribeEntities,
  type Connection,
  type Echo,
  type HassEntities,
} from './ha'
import { Controls } from './Controls'
import { CameraPage } from './Camera'

const STORE = 'echo-control'
const VIEW = 'echo-control-view'

interface Saved {
  url: string
  token: string
  echo?: string
}

function load(): Saved | null {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? 'null')
  } catch {
    return null
  }
}

function save(s: Saved | null) {
  if (s) localStorage.setItem(STORE, JSON.stringify(s))
  else localStorage.removeItem(STORE)
}

export default function App() {
  const [saved, setSaved] = useState<Saved | null>(load)
  const [conn, setConn] = useState<Connection | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [echos, setEchos] = useState<Echo[] | null>(null)
  const [states, setStates] = useState<HassEntities>({})
  const [online, setOnline] = useState(true)
  const tried = useRef(false)
  const [view, setView] = useState(() => localStorage.getItem(VIEW) ?? 'echo')
  const show = (v: string) => {
    localStorage.setItem(VIEW, v)
    setView(v)
  }

  async function start(s: Saved) {
    setBusy(true)
    setError('')
    try {
      const c = await connect(s.url, s.token)
      c.addEventListener('disconnected', () => setOnline(false))
      c.addEventListener('ready', () => setOnline(true))
      setEchos(await findEchos(c))
      subscribeEntities(c, setStates)
      setConn(c)
      setSaved(s)
      save(s)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (view !== 'camera' && saved && !tried.current) {
      tried.current = true
      void start(saved)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function logout() {
    conn?.close()
    setConn(null)
    setEchos(null)
    setStates({})
    save(null)
    setSaved(null)
  }

  if (view === 'camera') {
    return (
      <CameraPage
        onBack={() => {
          show('echo')
          if (saved && !conn && !tried.current) {
            tried.current = true
            void start(saved)
          }
        }}
      />
    )
  }

  if (!conn || !echos) {
    return <Login initial={saved} busy={busy} error={error} onSubmit={start} onCamera={() => show('camera')} />
  }

  const current = echos.find((e) => e.deviceId === saved?.echo) ?? echos[0]
  const pick = (id: string) => {
    const s = { ...saved!, echo: id }
    setSaved(s)
    save(s)
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="dot" /> Echo Control
        </div>
        {echos.length > 1 && (
          <select value={current.deviceId} onChange={(e) => pick(e.target.value)} aria-label="Echo">
            {echos.map((e) => (
              <option key={e.deviceId} value={e.deviceId}>
                {e.name}
              </option>
            ))}
          </select>
        )}
        <button className="ghost" onClick={() => show('camera')}>
          Cámara
        </button>
        <button className="ghost" onClick={logout}>
          Salir
        </button>
      </header>
      {!online && <div className="banner">Sin conexión con Home Assistant, reintentando…</div>}
      {echos.length === 0 ? (
        <div className="card empty">
          <h2>No encontré ningún Echo</h2>
          <p>
            Home Assistant no tiene dispositivos de hassmic. Instala hassmic en el Echo (ver{' '}
            <code>devices/&lt;modelo&gt;/README.md</code>) y añádelo en HA con la integración ESPHome.
          </p>
        </div>
      ) : (
        <Controls key={current.deviceId} conn={conn} echo={current} states={states} />
      )}
    </div>
  )
}

function Login(props: {
  initial: Saved | null
  busy: boolean
  error: string
  onSubmit: (s: Saved) => void
  onCamera: () => void
}) {
  const [url, setUrl] = useState(props.initial?.url ?? '')
  const [token, setToken] = useState(props.initial?.token ?? '')
  const insecure = location.protocol === 'https:' && normalizeUrl(url || 'x').startsWith('http://')

  return (
    <div className="app narrow">
      <form
        className="card login"
        onSubmit={(e) => {
          e.preventDefault()
          props.onSubmit({ url, token, echo: props.initial?.echo })
        }}
      >
        <div className="brand big">
          <span className="dot" /> Echo Control
        </div>
        <p className="muted">Conecta con tu Home Assistant para controlar tus Echo con hassmic.</p>
        <label>
          URL de Home Assistant
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://ha.tudominio.com"
            autoComplete="url"
            required
          />
        </label>
        {insecure && (
          <p className="warn">
            Esta página es https, así que el navegador bloqueará una URL http://. Usa la dirección https de tu
            túnel de Cloudflare.
          </p>
        )}
        <label>
          Token de acceso de larga duración
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Perfil → Seguridad → Crear token"
            autoComplete="current-password"
            required
          />
        </label>
        {props.error && <p className="error">{props.error}</p>}
        <button className="primary" disabled={props.busy}>
          {props.busy ? 'Conectando…' : 'Conectar'}
        </button>
        <p className="muted small">El token se guarda solo en este navegador; no pasa por ningún servidor.</p>
        <button type="button" className="ghost" onClick={props.onCamera}>
          Ver la cámara (sin Home Assistant)
        </button>
      </form>
    </div>
  )
}
