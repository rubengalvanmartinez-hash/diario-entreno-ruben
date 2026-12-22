/**
 * Qué significa el "peso" apuntado en cada ejercicio.
 *
 *  - carga:      el peso que mueves (lo normal). Más kg = mejor.
 *  - lastre:     Dominadas. Los kg son el LASTRE que añades al cuerpo y 0 kg es
 *                a peso corporal. Carga efectiva = peso corporal + lastre.
 *                Más kg = mejor.
 *  - asistencia: ejercicios cuyo nombre lo dice ("Dominadas asistidas"). Los kg
 *                son la AYUDA de la máquina. Carga efectiva = peso corporal −
 *                ayuda. Menos kg = mejor (0 kg = sin ayuda).
 *
 * Hasta la v2.8.2 TODAS las "Dominadas" se trataban como asistidas; desde
 * entonces solo las que se llaman así. Las Dominadas asistidas son un ejercicio
 * aparte, fuera de las rutinas ("Ejercicio extra" → Dominadas asistidas), y el
 * histórico antiguo de Dominadas con asistencia se reclasifica al LEER
 * (reclasificarDominadasAsistidas): los datos guardados no se tocan.
 */
import type { Sesion, SesionEjercicio, Serie } from '../types/models'
import { nombreCanonico, normalizarNombre } from './normalizar'

export type TipoPeso = 'carga' | 'lastre' | 'asistencia'

export const NOMBRE_DOMINADAS_ASISTIDAS = 'Dominadas asistidas'

/**
 * Peso corporal cuando no hay ningún registro de peso (solo para lastre y
 * asistencia: es la única constante en kg). Solo afecta a la magnitud: el
 * sentido (más lastre = mejor) es el mismo con cualquier valor.
 */
export const PESO_CORPORAL_DEFECTO = 75

/**
 * Día del cambio (v2.8.2). Solo las sesiones ANTERIORES se reclasifican: lo
 * registrado desde hoy ya va en su ejercicio (Dominadas o Dominadas asistidas).
 */
export const FECHA_CAMBIO_DOMINADAS = '2026-12-21'

/** "Dominadas asistidas", "Dominada asistida", "Dominadas con asistencia"… (no "sin asistencia") */
export function esEjercicioAsistido(nombre: string): boolean {
  const n = normalizarNombre(nombre)
  if (/\bsin (asistencia|asistid|ayuda)/.test(n)) return false
  return n.includes('asistid') || n.includes('asistencia')
}

/** Dominadas (sin asistencia): el peso es lastre sobre el peso corporal. */
export function esEjercicioLastre(nombre: string): boolean {
  return !esEjercicioAsistido(nombre) && normalizarNombre(nombre).includes('dominada')
}

export function tipoPeso(nombre: string): TipoPeso {
  return esEjercicioAsistido(nombre) ? 'asistencia' : esEjercicioLastre(nombre) ? 'lastre' : 'carga'
}

/** Carga que realmente mueves. ≤ 0 en asistencia = ayuda ≥ peso corporal (errata). */
export function cargaEfectiva(tipo: TipoPeso, kg: number, pesoCorporal: number): number {
  if (tipo === 'lastre') return pesoCorporal + kg
  if (tipo === 'asistencia') return pesoCorporal - kg
  return kg
}

/** true si `a` es mejor que `b` en kg apuntados (en asistencia, menos es mejor) */
export function kgMejor(tipo: TipoPeso, a: number, b: number): boolean {
  return tipo === 'asistencia' ? a < b : a > b
}

/** Peso corporal de una fecha: el registro (último ≤ fecha) o el valor por defecto */
export function pesoCorporalO(
  pesoCorporal: ((fecha: string) => number | null) | undefined,
  fecha: string,
): number {
  const kg = pesoCorporal?.(fecha)
  return kg !== null && kg !== undefined && Number.isFinite(kg) && kg > 0 ? kg : PESO_CORPORAL_DEFECTO
}

// ── Reclasificación del histórico antiguo ────────────────────────────────────

const valida = (s: Serie) => s.reps !== '' && Number(s.reps) > 0 && s.pesoKg !== '' && Number(s.pesoKg) >= 0
const conAyuda = (s: Serie) => valida(s) && Number(s.pesoKg) > 0
const conReps = (s: Serie) => s.reps !== '' && Number(s.reps) > 0
/**
 * ¿Hizo alguna serie a peso corporal? 0 kg, o el kg en blanco con reps cuando
 * NINGUNA serie de ese día lleva kg (se guardó sin escribir el peso). Un kg en
 * blanco suelto entre series con ayuda ([30, '', 30]) es un olvido, no la frontera.
 */
const aPesoCorporal = (series: Serie[]) =>
  series.some((s) => valida(s) && Number(s.pesoKg) === 0) ||
  (!series.some(conAyuda) && series.some((s) => conReps(s) && s.pesoKg === ''))
const nombreDe = (e: SesionEjercicio) => e.nombreSustituido ?? e.nombreSnapshot
/** Orden total de sesiones: fecha y, el mismo día, id (fecha de largo fijo) */
const orden = (x: { fecha: string; id: string }) => `${x.fecha}|${x.id}`
const SUFIJO_ASISTIDAS = '~asistidas'

function comoAsistidas(e: SesionEjercicio, series: Serie[]): SesionEjercicio {
  return {
    ...e,
    ejercicioId: `${e.ejercicioId}${SUFIJO_ASISTIDAS}`,
    nombreSnapshot: NOMBRE_DOMINADAS_ASISTIDAS,
    ...(e.nombreSustituido !== undefined ? { nombreSustituido: NOMBRE_DOMINADAS_ASISTIDAS } : {}),
    series,
  }
}

/**
 * Frontera de cada Dominadas (clave canónica) en el histórico antiguo. Regla: antes de FECHA_CAMBIO_DOMINADAS, los kg de
 * Dominadas son AYUDA hasta la primera sesión con alguna serie a 0 kg o con el
 * kg en blanco y reps (llegar a peso corporal); en esa sesión las series con kg siguen siendo ayuda y,
 * desde la siguiente, los kg son lastre.
 * Limitaciones conocidas: sin ninguna sesión a 0 kg, todo lo anterior al
 * cambio se lee como asistencia; volver a usar ayuda después de haber llegado
 * a 0 kg se lee como lastre.
 */
function fasesAsistencia(historial: Sesion[]): Map<string, { frontera: string | null }> {
  const porClave = new Map<string, { fecha: string; id: string; e: SesionEjercicio }[]>()
  for (const s of historial) {
    if (!(s.fecha < FECHA_CAMBIO_DOMINADAS)) continue
    for (const e of s.ejercicios) {
      const nombre = nombreDe(e)
      if (!nombre || !esEjercicioLastre(nombre)) continue
      const clave = nombreCanonico(nombre)
      const l = porClave.get(clave) ?? []
      l.push({ fecha: s.fecha, id: s.id, e })
      porClave.set(clave, l)
    }
  }
  const out = new Map<string, { frontera: string | null }>()
  for (const [clave, l] of porClave) {
    l.sort((a, b) => (orden(a) < orden(b) ? -1 : orden(a) > orden(b) ? 1 : 0))
    const frontera = l.find((x) => aPesoCorporal(x.e.series))
    out.set(clave, { frontera: frontera ? orden(frontera) : null })
  }
  return out
}

/**
 * Última fecha que se ha pasado a "Dominadas asistidas" al reclasificar (sobre
 * el historial YA reclasificado). Para avisarlo en la app: si la regla se
 * equivoca con tus datos, lo ves.
 */
export function ultimaAsistidaReclasificada(historial: Sesion[]): string | null {
  let ultima: string | null = null
  for (const s of historial) for (const e of s.ejercicios) {
    if (e.ejercicioId.endsWith(SUFIJO_ASISTIDAS) && (ultima === null || s.fecha > ultima)) ultima = s.fecha
  }
  return ultima
}

/**
 * Historial con las Dominadas antiguas con asistencia pasadas a "Dominadas
 * asistidas" (id y nombre propios, así no se comparan con las de lastre).
 * Solo para LEER (tendencias, comparativas, intensidad): nunca guardar ni
 * subir el resultado. Las sesiones sin cambios se devuelven tal cual (mismo
 * objeto) y aplicarlo dos veces no cambia nada.
 */
export function reclasificarDominadasAsistidas(historial: Sesion[]): Sesion[] {
  const fases = fasesAsistencia(historial)
  if (fases.size === 0) return historial
  return historial.map((s) => {
    if (!(s.fecha < FECHA_CAMBIO_DOMINADAS)) return s
    let cambio = false
    const ejercicios: SesionEjercicio[] = []
    for (const e of s.ejercicios) {
      const nombre = nombreDe(e)
      const f = nombre && esEjercicioLastre(nombre) ? fases.get(nombreCanonico(nombre)) : undefined
      if (!f || !e.series.some(conAyuda)) { ejercicios.push(e); continue }
      const clave = orden(s)
      const antes = f.frontera === null || clave < f.frontera
      if (antes) {
        // Fase de asistencia: todo el ejercicio era con ayuda
        ejercicios.push(comoAsistidas(e, e.series))
        cambio = true
      } else if (clave === f.frontera) {
        // Sesión en la que llegó a 0 kg: las series con kg aún eran ayuda
        ejercicios.push({ ...e, series: e.series.filter((x) => !conAyuda(x)) })
        ejercicios.push(comoAsistidas(e, e.series.filter(conAyuda)))
        cambio = true
      } else ejercicios.push(e)
    }
    return cambio ? { ...s, ejercicios } : s
  })
}
