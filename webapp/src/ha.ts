// Conexión con Home Assistant por WebSocket y descubrimiento de los Echo con hassmic.
//
// hassmic se presenta en HA como dispositivo ESPHome cuyo fabricante es "hassmic" (la primera mitad del
// project name, ver src/hassmic/proto_esphome.c send_device_info). Sus entidades se reconocen por el dominio y
// el final del unique_id que da la integración ESPHome ("<mac>-<tipo>-<object_id>"), con los object_id de
// proto_esphome.c; no por entity_id, que el usuario puede renombrar.
// El WebSocket no pasa por CORS: basta con que HA sea alcanzable por wss:// desde el navegador.
import {
  callService,
  createConnection,
  createLongLivedTokenAuth,
  ERR_INVALID_AUTH,
  subscribeEntities,
  type Connection,
  type HassEntities,
} from 'home-assistant-js-websocket'

export type Role =
  | 'media'
  | 'satellite'
  | 'mute'
  | 'dnd'
  | 'wakeSound'
  | 'light'
  | 'nextTimer'
  | 'nextTimerName'
  | 'nextTimerLength'
  | 'lastHeard'
  | 'lastReply'
  | 'identify'
  | 'restart'

// dominio + object_id de cada entidad de hassmic; null = la única de ese dominio en el dispositivo
const ROLES: Record<Role, [string, string | null]> = {
  media: ['media_player', null],
  satellite: ['assist_satellite', null],
  mute: ['switch', 'mute'],
  dnd: ['switch', 'do_not_disturb'],
  wakeSound: ['select', 'wake_sound'],
  light: ['light', 'light_ring'],
  nextTimer: ['sensor', 'next_timer'],
  nextTimerName: ['sensor', 'next_timer_name'],
  nextTimerLength: ['sensor', 'next_timer_length'],
  lastHeard: ['sensor', 'last_heard'],
  lastReply: ['sensor', 'last_reply'],
  identify: ['button', 'identify'],
  restart: ['button', 'restart'],
}

export interface Echo {
  deviceId: string
  name: string
  model: string
  entities: Partial<Record<Role, string>>
}

interface DeviceEntry {
  id: string
  name: string | null
  name_by_user: string | null
  manufacturer: string | null
  model: string | null
}

interface EntityEntry {
  entity_id: string
  device_id: string | null
  platform: string
  unique_id: string
  disabled_by: string | null
}

export function normalizeUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url
  return url
}

export async function connect(url: string, token: string): Promise<Connection> {
  const auth = createLongLivedTokenAuth(normalizeUrl(url), token.trim())
  try {
    return await createConnection({ auth })
  } catch (err) {
    if (err === ERR_INVALID_AUTH) throw new Error('El token no es válido.')
    throw new Error(
      'No se pudo conectar. Revisa la URL (debe ser https:// si la app está en internet) y que Home Assistant esté encendido.',
    )
  }
}

export function roleOf(entry: EntityEntry): Role | null {
  const domain = entry.entity_id.split('.')[0]
  for (const [role, [d, obj]] of Object.entries(ROLES) as [Role, [string, string | null]][]) {
    if (d !== domain) continue
    if (obj === null) return role
    if (entry.unique_id?.endsWith(`-${obj}`)) return role
  }
  return null
}

export async function findEchos(conn: Connection): Promise<Echo[]> {
  const [devices, entities] = await Promise.all([
    conn.sendMessagePromise<DeviceEntry[]>({ type: 'config/device_registry/list' }),
    conn.sendMessagePromise<EntityEntry[]>({ type: 'config/entity_registry/list' }),
  ])
  const echos = new Map<string, Echo>()
  for (const d of devices) {
    if ((d.manufacturer ?? '').toLowerCase() !== 'hassmic') continue
    echos.set(d.id, { deviceId: d.id, name: d.name_by_user || d.name || 'Echo', model: d.model ?? '', entities: {} })
  }
  for (const e of entities) {
    const echo = e.device_id ? echos.get(e.device_id) : undefined
    if (!echo || e.disabled_by) continue
    const role = roleOf(e)
    if (role && !echo.entities[role]) echo.entities[role] = e.entity_id
  }
  return [...echos.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export { callService, subscribeEntities }
export type { Connection, HassEntities }
