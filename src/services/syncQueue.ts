import type { Sesion, SesionEjercicio } from '../types/models'
import {
  sincronizarEjercicioSupabase,
  sincronizarEntrenoSupabase,
  completarSesionSupabase,
} from './supabase'
import { useFitLogStore } from '../store/useFitLogStore'
import { ColaSync, type OpCola, type ResultadoEncolar, type SesionInfo, type SyncStatus } from './colaSync'

export type { SyncStatus } from './colaSync'

// ---------------------------------------------------------------------------
// Cola persistente en localStorage (sobrevive a cerrar la app)
// Toda escritura en la tabla `entrenos` desde la app pasa por aquí, de una en una.
// ---------------------------------------------------------------------------

const QUEUE_KEY = 'fitlog-sync-queue'
const RETRY_INTERVAL_MS = 30_000

// ---------------------------------------------------------------------------
// Estado y suscriptores
// ---------------------------------------------------------------------------

type StatusListener = (s: SyncStatus) => void
const listeners = new Set<StatusListener>()
let _status: SyncStatus = 'synced'

function setStatus(s: SyncStatus): void {
  if (_status === s) return
  _status = s
  listeners.forEach(l => l(s))
}

/** Suscríbete a cambios de estado. Devuelve la función de baja. */
export function subscribeSyncStatus(fn: StatusListener): () => void {
  listeners.add(fn)
  fn(_status)           // notifica el estado actual inmediatamente
  return () => { listeners.delete(fn) }
}

// ---------------------------------------------------------------------------
// Instancia
// ---------------------------------------------------------------------------

const cola = new ColaSync(
  {
    leer: () => JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as unknown[],
    guardar: (ops: OpCola[]) => {
      try { localStorage.setItem(QUEUE_KEY, JSON.stringify(ops)) }
      catch (e) { console.error('[Cola] no se pudo guardar la cola', e) }
    },
  },
  {
    ejercicio: (op) => sincronizarEjercicioSupabase(op.usuarioId, op.sesion, op.ejercicio),
    sesion:    (op) => sincronizarEntrenoSupabase(op.usuarioId, op.sesion),
    completar: (op) => completarSesionSupabase(op.usuarioId, op.sesion),
  },
  {
    alSubirSesion: (sesionId) => useFitLogStore.getState().marcarSesionSincronizada(sesionId),
    onEstado: setStatus,
    online: () => navigator.onLine,
  },
)

_status = cola.ops().length > 0 ? 'error' : 'synced'

/** Intenta vaciar la cola ahora (sin esperar al reintento periódico). */
export function flushQueue(): Promise<void> {
  return cola.vaciar()
}

function vaciarEnSegundoPlano(): void {
  cola.vaciar().catch((e) => console.error('[Cola] error inesperado', e))
}

// ---------------------------------------------------------------------------
// API pública
// ---------------------------------------------------------------------------

/**
 * Encola la subida de un ejercicio (al pulsar Guardar).
 * Si ya había una para este ejercicio en esta sesión, la sustituye (idempotente).
 */
export function enqueueEjercicio(
  usuarioId: string,
  sesion: SesionInfo,
  ejercicio: SesionEjercicio,
): void {
  cola.encolarEjercicio(usuarioId, sesion, ejercicio)
  setStatus('syncing')
  vaciarEnSegundoPlano()
}

/**
 * Encola la subida COMPLETA de la sesión (sustituye lo pendiente de esa sesión).
 * 'ya-subida' = Supabase ya tiene exactamente esto: no hace falta volver a subirla.
 */
export function enqueueSesionCompleta(usuarioId: string, sesion: Sesion, clave: string): ResultadoEncolar {
  const r = cola.encolarSesion(usuarioId, sesion, clave)
  if (r === 'encolada') { setStatus('syncing'); vaciarEnSegundoPlano() }
  return r
}

/** Encola subir solo los ejercicios que falten en Supabase (nunca borra nada). */
export function enqueueCompletarSesion(usuarioId: string, sesion: Sesion, clave?: string): ResultadoEncolar {
  const r = cola.encolarCompletar(usuarioId, sesion, clave)
  if (r === 'encolada') { setStatus('syncing'); vaciarEnSegundoPlano() }
  return r
}

/** true si queda alguna subida pendiente de esa sesión */
export function hayOpsDeSesion(sesionId: string): boolean {
  return cola.hayPendientesDeSesion(sesionId)
}

// ---------------------------------------------------------------------------
// Bootstrap: reintento periódico + eventos de red
// ---------------------------------------------------------------------------

setInterval(vaciarEnSegundoPlano, RETRY_INTERVAL_MS)

window.addEventListener('online',  () => vaciarEnSegundoPlano())
window.addEventListener('offline', () => setStatus('offline'))
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') vaciarEnSegundoPlano()
})

// Intentar vaciar la cola de sesiones anteriores al cargar
if (cola.ops().length > 0) vaciarEnSegundoPlano()
