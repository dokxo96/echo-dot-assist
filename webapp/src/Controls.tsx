import { useEffect, useRef, useState, type ReactNode } from 'react'
import { callService, type Connection, type Echo, type HassEntities } from './ha'

interface Props {
  conn: Connection
  echo: Echo
  states: HassEntities
}

const WAKE_SOUND: Record<string, string> = { Off: 'Apagado', On: 'Encendido', Automatic: 'Automático' }

export function Controls({ conn, echo, states }: Props) {
  const ent = (role: keyof Echo['entities']) => {
    const id = echo.entities[role]
    return id ? states[id] : undefined
  }
  const [toast, setToast] = useState('')

  async function call(domain: string, service: string, entity: string | undefined, data: object = {}) {
    if (!entity) return
    try {
      await callService(conn, domain, service, data, { entity_id: entity })
    } catch (e) {
      setToast((e as { message?: string }).message ?? 'Error al llamar al servicio')
      setTimeout(() => setToast(''), 4000)
    }
  }

  const media = ent('media')
  const mute = ent('mute')
  const dnd = ent('dnd')
  const light = ent('light')
  const wake = ent('wakeSound')
  const sat = ent('satellite')
  const heard = ent('lastHeard')
  const reply = ent('lastReply')

  return (
    <main className="grid">
      <section className="card hero">
        <div>
          <h1>{echo.name}</h1>
          <p className="muted">
            {echo.model && <>{echo.model} · </>}
            {statusText(sat?.state, media?.state)}
          </p>
        </div>
        <div className="row">
          {echo.entities.identify && (
            <button onClick={() => call('button', 'press', echo.entities.identify)}>Identificar</button>
          )}
          {echo.entities.restart && (
            <button
              className="ghost"
              onClick={() => confirm('¿Reiniciar el Echo?') && call('button', 'press', echo.entities.restart)}
            >
              Reiniciar
            </button>
          )}
        </div>
      </section>

      {media && (
        <Card title="Música y volumen">
          {media.attributes.media_title && (
            <p className="now">
              <strong>{media.attributes.media_title}</strong>
              {media.attributes.media_artist && <span className="muted"> · {media.attributes.media_artist}</span>}
            </p>
          )}
          <Slider
            label="Volumen"
            value={Math.round((media.attributes.volume_level ?? 0) * 100)}
            onCommit={(v) => call('media_player', 'volume_set', media.entity_id, { volume_level: v / 100 })}
          />
          <div className="row">
            <button onClick={() => call('media_player', 'media_play_pause', media.entity_id)}>
              {media.state === 'playing' ? 'Pausa' : 'Reproducir'}
            </button>
            <button className="ghost" onClick={() => call('media_player', 'media_stop', media.entity_id)}>
              Detener
            </button>
          </div>
        </Card>
      )}

      <Card title="Micrófono y avisos">
        {mute && (
          <Toggle
            label="Silenciar micrófono"
            hint="El Echo deja de escuchar la palabra de activación."
            on={mute.state === 'on'}
            onChange={(on) => call('switch', on ? 'turn_on' : 'turn_off', mute.entity_id)}
          />
        )}
        {dnd && (
          <Toggle
            label="No molestar"
            on={dnd.state === 'on'}
            onChange={(on) => call('switch', on ? 'turn_on' : 'turn_off', dnd.entity_id)}
          />
        )}
        {wake && (
          <label className="field">
            Sonido al activarse
            <select
              value={wake.state}
              onChange={(e) => call('select', 'select_option', wake.entity_id, { option: e.target.value })}
            >
              {(wake.attributes.options as string[] | undefined)?.map((o) => (
                <option key={o} value={o}>
                  {WAKE_SOUND[o] ?? o}
                </option>
              ))}
            </select>
          </label>
        )}
      </Card>

      {light && <LightCard light={light} call={call} />}

      <TimerCard echo={echo} states={states} />

      {sat && (
        <Card title="Anunciar">
          <Announce onSend={(message) => call('assist_satellite', 'announce', sat.entity_id, { message })} />
        </Card>
      )}

      {(heard || reply) && (
        <Card title="Última conversación">
          {heard && (
            <p>
              <span className="muted">Oyó: </span>
              {usable(heard.state) ? heard.state : '—'}
            </p>
          )}
          {reply && (
            <p>
              <span className="muted">Respondió: </span>
              {usable(reply.state) ? reply.state : '—'}
            </p>
          )}
        </Card>
      )}

      {toast && <div className="toast">{toast}</div>}
    </main>
  )
}

const usable = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable'

function statusText(sat?: string, media?: string): string {
  if (sat === 'unavailable' || media === 'unavailable') return 'Desconectado'
  const map: Record<string, string> = {
    idle: 'En espera',
    listening: 'Escuchando…',
    processing: 'Pensando…',
    responding: 'Respondiendo…',
  }
  if (sat && map[sat]) return media === 'playing' ? `${map[sat]} · reproduciendo` : map[sat]
  return media === 'playing' ? 'Reproduciendo' : 'Conectado'
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

function Toggle(props: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="toggle">
      <span>
        {props.label}
        {props.hint && <small className="muted">{props.hint}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={props.on}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </label>
  )
}

// Muestra el valor de HA, pero mientras se arrastra muestra el propio y manda el cambio al soltar.
function Slider(props: { label: string; value: number; onCommit: (v: number) => void; min?: number }) {
  const [local, setLocal] = useState<number | null>(null)
  const shown = local ?? props.value
  const commit = () => {
    if (local !== null) props.onCommit(local)
    setLocal(null)
  }
  return (
    <label className="field">
      <span className="split">
        {props.label} <span className="muted">{shown}%</span>
      </span>
      <input
        type="range"
        min={props.min ?? 0}
        max={100}
        value={shown}
        onChange={(e) => setLocal(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
    </label>
  )
}

type Call = (domain: string, service: string, entity: string | undefined, data?: object) => Promise<void>

function LightCard({ light, call }: { light: HassEntities[string]; call: Call }) {
  const on = light.state === 'on'
  const rgb = (light.attributes.rgb_color as [number, number, number] | undefined) ?? [34, 211, 238]
  const hex = '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('')
  const effects = (light.attributes.effect_list as string[] | undefined) ?? []
  const brightness = Math.round(((light.attributes.brightness as number | undefined) ?? 255) / 2.55)
  const id = light.entity_id

  return (
    <Card title="Anillo de luz">
      <Toggle label="Encendido" on={on} onChange={(v) => call('light', v ? 'turn_on' : 'turn_off', id)} />
      <label className="field">
        <span className="split">
          Color <span className="swatch" style={{ background: on ? hex : 'transparent' }} />
        </span>
        <input
          type="color"
          value={hex}
          onChange={(e) => call('light', 'turn_on', id, { rgb_color: hexToRgb(e.target.value) })}
        />
      </label>
      <Slider
        label="Brillo"
        min={1}
        value={on ? brightness : 0}
        onCommit={(v) => call('light', 'turn_on', id, { brightness_pct: v })}
      />
      {effects.length > 0 && (
        <label className="field">
          Efecto
          <select
            value={(light.attributes.effect as string | undefined) ?? ''}
            onChange={(e) => call('light', 'turn_on', id, { effect: e.target.value })}
          >
            <option value="" disabled>
              —
            </option>
            {effects.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>
      )}
    </Card>
  )
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function TimerCard({ echo, states }: { echo: Echo; states: HassEntities }) {
  const end = echo.entities.nextTimer ? states[echo.entities.nextTimer] : undefined
  const name = echo.entities.nextTimerName ? states[echo.entities.nextTimerName] : undefined
  const [now, setNow] = useState(() => Date.now())
  const endMs = end && usable(end.state) ? Date.parse(end.state) : NaN
  const running = Number.isFinite(endMs) && endMs > now - 1000

  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])

  if (!end) return null
  return (
    <Card title="Temporizador">
      {running ? (
        <>
          <p className="countdown">{fmt(Math.max(0, endMs - now))}</p>
          {name && usable(name.state) && name.state && <p className="muted">{name.state}</p>}
          <p className="muted small">Termina a las {new Date(endMs).toLocaleTimeString()}</p>
        </>
      ) : (
        <p className="muted">No hay temporizadores activos. Pídele uno al Echo: “pon un temporizador de 5 minutos”.</p>
      )}
    </Card>
  )
}

function fmt(ms: number): string {
  const s = Math.ceil(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n: number) => n.toString().padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`
}

function Announce({ onSend }: { onSend: (msg: string) => Promise<void> }) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  return (
    <form
      className="row"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!text.trim()) return
        setSending(true)
        await onSend(text.trim())
        setSending(false)
        setText('')
        input.current?.focus()
      }}
    >
      <input
        ref={input}
        className="grow"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="La cena está lista"
        aria-label="Mensaje"
      />
      <button className="primary" disabled={sending || !text.trim()}>
        {sending ? 'Enviando…' : 'Decir'}
      </button>
    </form>
  )
}
