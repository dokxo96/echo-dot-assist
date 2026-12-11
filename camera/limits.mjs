// Límites de giro: la cámara da la vuelta entera y a veces se queda mirando la pared. Marcas dónde están el tope
// izquierdo, derecho, de arriba y de abajo, y el puente no deja pasar de ahí: ni las flechas, ni el seguimiento.
//
// La posición se lee de la cámara (ONVIF GetStatus) si la da. Si no, se estima: velocidad x tiempo de cada
// movimiento, en "segundos a velocidad 1". Esa estimación se desvía un poco con cada giro; ir a una posición
// guardada la vuelve a poner donde estaba al guardarla, así que "ir a casa" de vez en cuando la corrige.

const SIDES = { left: ['x', -1], right: ['x', 1], down: ['y', -1], up: ['y', 1] }

export function createLimits({ saved = {}, getStatus, stop, save }) {
  const st = {
    // 'camara' | 'estimada'; 'probar' mientras no se sabe si la posición que da la cámara cambia de verdad
    // (hay cámaras que contestan GetStatus con 0,0 siempre).
    mode: saved.mode === 'camara' || saved.mode === 'estimada' ? saved.mode : null,
    limits: { left: null, right: null, up: null, down: null, ...(saved.limits ?? {}) },
    est: { x: 0, y: 0, ...(saved.est ?? {}) },
    presets: { ...(saved.presets ?? {}) }, // token -> posición estimada al guardarla
    // Calibrada: la esquina de abajo a la izquierda (el tope físico de la cámara) es 0,0. De ahí no puede pasar,
    // así que la estimación tampoco: lo que se pierde empujando contra el tope ya no se acumula.
    calibrated: saved.calibrated === true,
  }
  let motion = null // { vx, vy, t0 }
  let watch = null
  let stopping = false
  let camStart = null

  const persist = () =>
    save({ mode: st.mode, limits: st.limits, est: st.est, presets: st.presets, calibrated: st.calibrated })

  async function readCamera() {
    try {
      return await getStatus()
    } catch {
      return null
    }
  }

  async function mode() {
    if (!st.mode) {
      st.mode = (await readCamera()) ? 'probar' : 'estimada'
      if (st.mode === 'estimada') persist()
    }
    return st.mode
  }

  function estNow() {
    if (!motion) return { ...st.est }
    const dt = (Date.now() - motion.t0) / 1000
    const p = { x: st.est.x + motion.vx * dt, y: st.est.y + motion.vy * dt }
    if (st.calibrated) {
      p.x = Math.max(0, p.x)
      p.y = Math.max(0, p.y)
    }
    return p
  }

  async function pos() {
    if ((await mode()) === 'camara') return (await readCamera()) ?? estNow()
    return estNow()
  }

  // Ya en el tope (o más allá) y queriendo seguir hacia él.
  function blocked(p, axis, v) {
    if (!v) return false
    const lim = v < 0 ? st.limits[axis === 'x' ? 'left' : 'down'] : st.limits[axis === 'x' ? 'right' : 'up']
    if (lim == null) return false
    return v < 0 ? p[axis] <= lim : p[axis] >= lim
  }

  function settle() {
    if (motion) st.est = estNow()
    motion = null
    clearInterval(watch)
    watch = null
  }

  return {
    // Antes de mover: quita el componente que iría más allá de un tope. Devuelve la velocidad a usar.
    async before(x, y) {
      const p = await pos()
      settle()
      if (st.mode === 'probar' && !camStart) camStart = await readCamera()
      const vx = blocked(p, 'x', x) ? 0 : x
      const vy = blocked(p, 'y', y) ? 0 : y
      return { x: vx, y: vy }
    },
    // Ya se mandó el movimiento: vigilar hasta que llegue a un tope.
    started(vx, vy, free = false) {
      if (!vx && !vy) return
      motion = { vx, vy, t0: Date.now() }
      if (free) return // calibrando: va a propósito más allá de los topes, hasta el tope físico
      watch = setInterval(async () => {
        if (!motion || stopping) return
        const p = await pos()
        if (!motion) return
        if (blocked(p, 'x', motion.vx) || blocked(p, 'y', motion.vy)) {
          stopping = true
          try {
            await stop()
          } catch {}
          stopping = false
        }
      }, st.mode === 'camara' ? 250 : 100)
    },
    async stopped() {
      const lasted = motion ? Date.now() - motion.t0 : 0
      settle()
      if (st.mode === 'probar' && camStart && lasted > 300) {
        const end = await readCamera()
        const moved = end && (Math.abs(end.x - camStart.x) > 0.001 || Math.abs(end.y - camStart.y) > 0.001)
        st.mode = moved ? 'camara' : 'estimada'
        camStart = null
      }
      persist()
    },
    async mark(side) {
      if (!(side in SIDES)) throw new Error('lado no válido')
      settle()
      if ((await mode()) === 'probar') throw new Error('mueve la cámara una vez con las flechas antes de marcar un tope')
      const p = await pos()
      st.limits[side] = Math.round(p[SIDES[side][0]] * 1000) / 1000
      persist()
    },
    clear() {
      for (const k of Object.keys(st.limits)) st.limits[k] = null
      persist()
    },
    presetSaved(token) {
      settle()
      if (token) st.presets[token] = { ...st.est }
      persist()
    },
    presetReached(token) {
      settle()
      if (st.presets[token]) st.est = { ...st.presets[token] }
      persist()
    },
    // La cámara está en su esquina física de abajo a la izquierda: ahí es 0,0. La primera vez cambia el origen,
    // así que los topes y las posiciones de antes ya no valen. Devuelve true si fue la primera.
    calibrate() {
      settle()
      const first = !st.calibrated
      st.est = { x: 0, y: 0 }
      st.calibrated = true
      if (first) {
        st.presets = {}
        for (const k of Object.keys(st.limits)) st.limits[k] = null
      }
      persist()
      return first
    },
    // Los topes de los predeterminados. Valen en las coordenadas de la calibración con que se guardaron.
    restore(l = {}) {
      for (const k of Object.keys(st.limits)) st.limits[k] = Number.isFinite(l[k]) ? l[k] : null
      persist()
    },
    // Si moviste la cámara con la app de Jooan o la giraste con la mano, la estimación se pierde:
    // esto dice "aquí es el cero" de nuevo (los topes se borran, ya no valen).
    reset() {
      settle()
      st.est = { x: 0, y: 0 }
      st.presets = {}
      st.calibrated = false
      for (const k of Object.keys(st.limits)) st.limits[k] = null
      persist()
    },
    async status() {
      return { mode: await mode(), limits: { ...st.limits }, pos: await pos(), calibrated: st.calibrated }
    },
  }
}
