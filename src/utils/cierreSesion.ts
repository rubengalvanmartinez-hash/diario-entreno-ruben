/**
 * Lógica pura del cierre de sesiones (v2.7.2). Sin efectos: se testea en test-logic.mts.
 *
 * Problema que resuelve: la pantalla "Sesión completada" aparecía con la sesión
 * todavía ABIERTA (solo se cerraba al pulsar "Cerrar"). Si se cerraba la app desde
 * el resumen, al día siguiente salía "Sesión en curso" y, al empezar otra rutina,
 * esa sesión se descartaba sin pasar al historial.
 */
import { serieConDatos, type Sesion } from '../types/models'

/** Horas sin tocar una sesión a partir de las cuales se da por terminada */
export const HORAS_SESION_ABANDONADA = 4

/** true si algún ejercicio (no saltado) tiene alguna serie con datos reales */
export function sesionTieneDatos(s: Sesion): boolean {
  return s.ejercicios.some((e) => !e.saltado && e.series.some(serieConDatos))
}

/** true si todos los ejercicios están guardados o saltados (ya se mostró "Sesión completada") */
export function sesionTerminada(s: Sesion): boolean {
  return s.ejercicios.length > 0 && s.ejercicios.every((e) => e.completado)
}

export type DecisionSesionActiva = 'mantener' | 'cerrar' | 'descartar'

/**
 * Qué hacer con la sesión activa al abrir la app o al volver a ella.
 *  - arranque: la app se abrió de cero → si la sesión estaba terminada (se cerró la
 *    app en el resumen) se archiva ya; el resumen ya no existe en pantalla.
 *  - regreso: la app vuelve de segundo plano con la pantalla tal cual → solo se
 *    cierra si lleva HORAS_SESION_ABANDONADA horas sin tocarse.
 * Sin registro de actividad (sesiones de versiones anteriores) se usa la fecha:
 * una sesión de un día anterior se considera abandonada.
 */
export function decidirSesionActiva(
  s: Sesion,
  opts: { momento: 'arranque' | 'regreso'; ahora: number; ultimaActividad: number | null; hoy: string },
): DecisionSesionActiva {
  const terminada = sesionTerminada(s)
  if (opts.momento === 'arranque' && terminada) return 'cerrar'
  const abandonada = opts.ultimaActividad !== null
    ? opts.ahora - opts.ultimaActividad >= HORAS_SESION_ABANDONADA * 3_600_000
    : s.fecha < opts.hoy
  if (!abandonada) return 'mantener'
  return terminada || sesionTieneDatos(s) ? 'cerrar' : 'descartar'
}

/**
 * Deja la sesión lista para el historial: lo que tenga datos queda como
 * completado y lo que no se llegó a tocar, como saltado. Así una sesión cerrada
 * automáticamente conserva todo lo apuntado (también el ejercicio a medias).
 */
export function prepararSesionParaCerrar(s: Sesion): Sesion {
  return {
    ...s,
    sincronizado: false,
    ejercicios: s.ejercicios.map((e) => {
      if (e.completado) return e
      return e.series.some(serieConDatos)
        ? { ...e, completado: true }
        : { ...e, completado: true, saltado: true }
    }),
  }
}

/**
 * Fusiona el historial local con el de Supabase.
 * Una sesión local PENDIENTE de subir (sincronizado=false) manda sobre la remota
 * con el mismo id: la remota puede estar a medias (solo llegaron algunos
 * ejercicios). Todo lo demás lo decide Supabase, que es la fuente de verdad.
 */
export function fusionarHistorial(local: Sesion[], remoto: Sesion[]): Sesion[] {
  const pendientes = local.filter((s) => !s.sincronizado)
  const ids = new Set(pendientes.map((s) => s.id))
  return [...pendientes, ...remoto.filter((s) => !ids.has(s.id))]
}

/** Huella del contenido subible de una sesión (para no subir dos veces lo mismo) */
export function claveContenidoSesion(s: Sesion): string {
  return JSON.stringify([
    s.id, s.fecha, String(s.dia), s.gimnasio ?? null,
    s.ejercicios.map((e) => [
      e.ejercicioId, e.nombreSustituido ?? e.nombreSnapshot, !!e.completado, !!e.saltado,
      e.notaSesion ?? '', !!e.ayudaFede,
      e.series.map((x) => [x.numero, x.reps, x.pesoKg, x.etiqueta ?? null]),
    ]),
  ])
}
