/**
 * Cierre seguro de sesiones (v2.7.2).
 *
 *  - Al llegar a "Sesión completada" la sesión se sube YA entera a Supabase,
 *    aunque luego no se pulse "Cerrar".
 *  - Al abrir la app (o volver a ella) se cierra la sesión que quedó colgada:
 *    la del resumen que nunca se cerró, o una olvidada hace horas.
 *  - Empezar otra rutina con una sesión a medias la guarda antes; nunca se
 *    descarta en silencio.
 */
import { useFitLogStore } from '../store/useFitLogStore'
import { fechaHoy, type Sesion } from '../types/models'
import { getUsuarioActivo, getIdActivo, getPerfilVisto } from './supabase'
import { sincronizarSesion } from './googleSheets'
import { enqueueSesionCompleta, enqueueCompletarSesion, hayOpsDeSesion } from './syncQueue'
import { registrarSesionCerrada, olvidarSesionCerrada } from './sesionesCerradas'
import {
  decidirSesionActiva,
  claveContenidoSesion,
  sesionTieneDatos,
  type DecisionSesionActiva,
} from '../utils/cierreSesion'

// ── Última actividad y dueño de la sesión activa ─────────────────────────────

const ACTIVIDAD_KEY = 'fitlog-sesion-actividad'

interface Actividad {
  id: string
  /** Última vez que la sesión cambió (edición local o remota) */
  ts: number
  /** UUID de Supabase al que pertenece (perfil activo cuando empezó) */
  usuarioId: string | null
}

function leerActividad(): Actividad | null {
  try {
    const a = JSON.parse(localStorage.getItem(ACTIVIDAD_KEY) ?? 'null') as Actividad | null
    return a && typeof a.id === 'string' && typeof a.ts === 'number' ? a : null
  } catch {
    return null
  }
}

function guardarActividad(a: Actividad): void {
  try { localStorage.setItem(ACTIVIDAD_KEY, JSON.stringify(a)) } catch { /* ignorar */ }
}

/** Usuario de Supabase al que hay que subir la sesión */
function duenyoDe(s: Sesion): string | null {
  const a = leerActividad()
  if (a?.id === s.id && a.usuarioId) return a.usuarioId
  return getIdActivo()
}

// ── API ──────────────────────────────────────────────────────────────────────

/**
 * Sube a Supabase la sesión en curso tal como está, sin cerrarla. Se llama al
 * mostrarse "Sesión completada": si la app se cierra ahí, los datos ya están a salvo.
 */
export function guardarSesionEnCurso(): void {
  const s = useFitLogStore.getState().sesionActiva
  if (!s || !getUsuarioActivo()) return
  const uid = duenyoDe(s)
  if (uid) enqueueSesionCompleta(uid, s, claveContenidoSesion(s))
}

/**
 * Cierra la sesión activa: pasa al historial (pendiente de subir) y se encola su
 * subida. Devuelve la sesión archivada, o null si no había ninguna (idempotente).
 *  - 'usuario': pulsó "Cerrar" en el dispositivo donde se entrenó → subida completa.
 *  - 'auto':    cierre automático → solo se sube lo que falte en Supabase.
 */
export function cerrarSesionActiva(modo: 'usuario' | 'auto'): Sesion | null {
  const activa = useFitLogStore.getState().sesionActiva
  if (!activa) return null
  const uid = getUsuarioActivo() ? duenyoDe(activa) : null
  const final = useFitLogStore.getState().completarSesion()
  if (!final || !uid) return final

  const clave = claveContenidoSesion(final)
  const r = modo === 'usuario'
    ? enqueueSesionCompleta(uid, final, clave)
    : enqueueCompletarSesion(uid, final, clave)
  if (r === 'ya-subida') useFitLogStore.getState().marcarSesionSincronizada(final.id)

  // Google Sheets (solo Rubén en su propio perfil, como antes al pulsar Cerrar)
  const usuario = getUsuarioActivo()
  if (modo === 'usuario' && usuario?.esRuben && !getPerfilVisto()) {
    const { googleConfig, isAuthenticated } = useFitLogStore.getState()
    if (isAuthenticated && googleConfig.spreadsheetId) {
      sincronizarSesion(googleConfig.accessToken, googleConfig.spreadsheetId, final)
        .catch((e) => console.warn('[CierreSesion] Google Sheets:', e))
    }
  }
  return final
}

/** Antes de empezar otra sesión: guarda la que hubiera (o la descarta si está vacía) */
export function cerrarSesionPrevia(): void {
  const s = useFitLogStore.getState().sesionActiva
  if (!s) return
  if (sesionTieneDatos(s)) cerrarSesionActiva('auto')
  else useFitLogStore.getState().cancelarSesion()
}

const ARRANQUE_MS = Date.now()
let archivadaAlArrancar: { dia: Sesion['dia'] } | null = null

/**
 * true si este mismo arranque acaba de archivar una sesión de ese día: la app se
 * reabrió directamente en la pantalla de la sesión (p. ej. se recargó en el resumen
 * al instalarse una actualización). Ahí hay que ir a Inicio, no empezar otra vacía.
 */
export function recienArchivadaAlArrancar(dia: Sesion['dia']): boolean {
  return !!archivadaAlArrancar
    && String(archivadaAlArrancar.dia) === String(dia)
    && Date.now() - ARRANQUE_MS < 3_000
}

/** Al abrir la app o volver a ella: cierra la sesión que se quedó colgada */
export function revisarSesionActiva(momento: 'arranque' | 'regreso'): DecisionSesionActiva | 'ninguna' {
  if (!getUsuarioActivo()) return 'ninguna'
  const s = useFitLogStore.getState().sesionActiva
  if (!s) return 'ninguna'
  const a = leerActividad()
  const decision = decidirSesionActiva(s, {
    momento,
    ahora: Date.now(),
    ultimaActividad: a?.id === s.id ? a.ts : null,
    hoy: fechaHoy(),
  })
  if (decision === 'cerrar') cerrarSesionActiva('auto')
  else if (decision === 'descartar') useFitLogStore.getState().cancelarSesion()
  if (decision !== 'mantener' && momento === 'arranque') archivadaAlArrancar = { dia: s.dia }
  if (decision !== 'mantener') {
    console.info(`[CierreSesion] sesión ${s.id.slice(0, 6)} (${s.fecha}, día ${s.dia}): ${decision} al ${momento}`)
  }
  return decision
}

/**
 * Sesiones del historial pendientes de subir sin ninguna subida en cola (p. ej. de
 * versiones anteriores, cuyo reintento se perdía): se encolan para rellenar huecos.
 */
export function barrerSesionesPendientes(): void {
  if (!getUsuarioActivo() || getPerfilVisto()) return   // viendo otro perfil: el historial no es el propio
  const uid = getIdActivo()
  if (!uid) return
  for (const s of useFitLogStore.getState().historialSesiones) {
    if (s.sincronizado || hayOpsDeSesion(s.id)) continue
    enqueueCompletarSesion(uid, s)
  }
}

// ── Arranque ─────────────────────────────────────────────────────────────────

let iniciado = false

/**
 * Llamar UNA vez al cargar la app, antes de pintar nada (ver App.tsx):
 * empieza a seguir la actividad, revisa la sesión que quedó abierta y deja
 * programada la misma revisión cada vez que la app vuelve a primer plano.
 */
export function iniciarCierreSeguro(): void {
  if (iniciado) return
  iniciado = true

  useFitLogStore.subscribe((state, prev) => {
    const a = state.sesionActiva
    const b = prev.sesionActiva
    if (a === b) return
    // La sesión anterior se cerró (terminada, descartada o sustituida)
    if (b && (!a || a.id !== b.id)) registrarSesionCerrada(b.id)
    if (!a) return
    const previa = leerActividad()
    if (b && a.id === b.id) {
      guardarActividad({ id: a.id, ts: Date.now(), usuarioId: previa?.id === a.id ? previa.usuarioId : getIdActivo() })
      return
    }
    // Sesión nueva, o que vuelve (retomada de otro móvil / rehidratación)
    olvidarSesionCerrada(a.id)
    if (previa?.id === a.id) return
    guardarActividad({ id: a.id, ts: Date.now(), usuarioId: getIdActivo() })
  })

  // Registrado antes que el de la sesión en vivo: si la sesión estaba abandonada,
  // se cierra ANTES de que se vuelva a ofrecer a otros dispositivos
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    revisarSesionActiva('regreso')
    barrerSesionesPendientes()
  })

  revisarSesionActiva('arranque')
  barrerSesionesPendientes()
}
