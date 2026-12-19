/**
 * Registro de sesiones que ESTE dispositivo ya cerró (terminadas, descartadas o
 * sustituidas), con la hora del cierre. Lo usa la sincronización en vivo para no
 * resucitar una sesión vieja que otro móvil (que no se enteró del "fin") vuelve a
 * ofrecer al reconectarse.
 */
const KEY = 'fitlog-sesiones-cerradas'
const MAX = 30

type Registro = Record<string, number>

function leer(): Registro {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown
    return r && typeof r === 'object' ? (r as Registro) : {}
  } catch {
    return {}
  }
}

function guardar(r: Registro): void {
  try { localStorage.setItem(KEY, JSON.stringify(r)) } catch { /* ignorar */ }
}

export function registrarSesionCerrada(id: string, ts = Date.now()): void {
  const r = leer()
  r[id] = ts
  const recientes = Object.entries(r).sort((a, b) => b[1] - a[1]).slice(0, MAX)
  guardar(Object.fromEntries(recientes))
}

/** La sesión vuelve a estar activa aquí (p. ej. se retomó): deja de contar como cerrada */
export function olvidarSesionCerrada(id: string): void {
  const r = leer()
  if (!(id in r)) return
  delete r[id]
  guardar(r)
}

/** Hora (ms) a la que este dispositivo cerró la sesión, o null si no la cerró */
export function sesionCerradaEn(id: string): number | null {
  const v = leer()[id]
  return typeof v === 'number' ? v : null
}
