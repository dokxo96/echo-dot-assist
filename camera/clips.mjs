// Los clips grabados, leídos de la nube con rclone: lista de días, clips de un día y el video en sí.
// El video va por `rclone cat` con --offset/--count, así que el navegador puede saltar a cualquier punto
// (peticiones Range: Safari no reproduce un MP4 sin ellas).
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const NAME = /^[\w-]+\.mp4$/

export function createClips({ remote, rclone = 'rclone' }) {
  const base = (remote ?? '').replace(/\/$/, '')
  const cache = new Map() // día -> { at, files }

  function run(args) {
    return new Promise((ok, fail) => {
      const p = spawn(rclone, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      let err = ''
      p.stdout.on('data', (d) => (out += d))
      p.stderr.on('data', (d) => (err = (err + d).slice(-400)))
      p.on('error', (e) => fail(new Error(e.code === 'ENOENT' ? `no encuentro ${rclone}` : e.message)))
      p.on('exit', (c) => (c === 0 ? ok(out) : fail(new Error(err.trim().split('\n').pop() || `rclone salió con ${c}`))))
    })
  }

  async function days() {
    if (!base) throw new Error('falta "remote" en la grabación')
    const list = JSON.parse((await run(['lsjson', base, '--dirs-only']).catch(notFound)) || '[]')
    return list.map((d) => d.Name).filter((n) => DAY.test(n)).sort().reverse()
  }

  async function files(day) {
    if (!DAY.test(day)) throw new Error('día no válido')
    const c = cache.get(day)
    if (c && Date.now() - c.at < 30_000) return c.files
    const list = JSON.parse((await run(['lsjson', `${base}/${day}`, '--files-only']).catch(notFound)) || '[]')
    const out = list
      .filter((f) => NAME.test(f.Name))
      .map((f) => ({ name: f.Name, size: f.Size, time: f.Name.slice(11, 19).replace(/-/g, ':') }))
      .sort((a, b) => (a.name < b.name ? 1 : -1))
    cache.set(day, { at: Date.now(), files: out })
    return out
  }

  // Un día sin carpeta todavía no es un error: lista vacía.
  function notFound(e) {
    if (/not found|doesn't exist|no such/i.test(e.message)) return '[]'
    throw e
  }

  async function serve(req, res, day, name, cors) {
    if (!DAY.test(day) || !NAME.test(name)) return res.writeHead(400, cors).end('nombre no válido')
    let f = (await files(day)).find((x) => x.name === name)
    if (!f) {
      cache.delete(day)
      f = (await files(day)).find((x) => x.name === name)
    }
    if (!f) return res.writeHead(404, cors).end('no existe')
    let start = 0
    let end = f.size - 1
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    if (m) {
      if (m[1]) start = Number(m[1])
      if (m[2]) end = Math.min(Number(m[2]), f.size - 1)
      if (!m[1] && m[2]) {
        start = Math.max(0, f.size - Number(m[2]))
        end = f.size - 1
      }
      if (start > end || start >= f.size) {
        return res.writeHead(416, { ...cors, 'Content-Range': `bytes */${f.size}` }).end()
      }
    }
    const head = {
      ...cors,
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': 'private, max-age=3600',
    }
    if (m) head['Content-Range'] = `bytes ${start}-${end}/${f.size}`
    res.writeHead(m ? 206 : 200, head)
    if (req.method === 'HEAD') return res.end()
    const p = spawn(rclone, ['cat', `${base}/${day}/${name}`, '--offset', String(start), '--count', String(end - start + 1)], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    p.stdout.pipe(res)
    res.on('close', () => p.kill())
  }

  // Borrar clips de un día: los nombrados, o todos si no se nombra ninguno. En Google Drive rclone los manda a la
  // papelera (use_trash, por omisión): se recuperan desde drive.google.com unos 30 días. En otras nubes o una
  // carpeta local se borran del todo. El día sin clips se quita también.
  async function remove(day, names) {
    if (!DAY.test(day)) throw new Error('día no válido')
    if (names && (!Array.isArray(names) || names.some((n) => !NAME.test(n)))) throw new Error('nombre no válido')
    cache.delete(day)
    const all = await files(day)
    const gone = names ? all.filter((f) => names.includes(f.name)).map((f) => f.name) : all.map((f) => f.name)
    if (gone.length) {
      const dir = mkdtempSync(join(tmpdir(), 'clips-'))
      try {
        writeFileSync(join(dir, 'list'), gone.join('\n') + '\n')
        await run(['delete', `${base}/${day}`, '--files-from-raw', join(dir, 'list')])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    cache.delete(day)
    if (gone.length === all.length) await run(['rmdir', `${base}/${day}`]).catch(() => {}) // puede no estar vacío
    return { removed: gone.length }
  }

  return { days, files, serve, remove }
}
