/**
 * Comparativas de la sesión con los entrenos anteriores (antes dentro de
 * SesionPage; aquí para poder testearlas):
 *  - getPesoColor: verde/rojo de cada campo de kg mientras entrenas.
 *  - calcularProgresos: "Progreso de hoy" del resumen (fuerza y escalón).
 *  - pesoReferencia / mejoraKg: el "¡Nuevo récord!" de cada ejercicio.
 *
 * Todas saben qué significan los kg (utils/asistencia): en Dominadas son
 * LASTRE (más = mejor, 0 kg = peso corporal) y en las asistidas son AYUDA
 * (menos = mejor, 0 kg = sin ayuda).
 */
import type { SesionEjercicio, Serie, Sesion } from '../types/models'
import { serieConDatos } from '../types/models'
import { matchesEjercicio } from './normalizar'
import { cargaEfectiva, kgMejor, PESO_CORPORAL_DEFECTO, tipoPeso, type TipoPeso } from './asistencia'

// ── Colores de los campos de kg ──────────────────────────────────────────────

export type PesoColor = 'superado' | 'bajo' | 'neutro'

/**
 * Colorea el campo de kg: la serie 1 frente a la mejor del último entreno y
 * las siguientes frente a la serie anterior. En lastre y asistencia 0 kg es
 * un valor real (peso corporal / sin ayuda), así que también cuenta.
 */
export function getPesoColor(
  i: number,
  pesosRaw: string[],
  ultimoEntreno: { series: { pesoKg: number | string; reps?: number | string }[] } | null,
  tipo: TipoPeso = 'carga',
): PesoColor {
  const minimo = tipo === 'carga' ? 0 : -1 // carga: 0 kg no es un dato; lastre/asistencia: sí
  const num = parseFloat((pesosRaw[i] ?? '').replace(',', '.'))
  if ((pesosRaw[i] ?? '').trim() === '' || !Number.isFinite(num) || num <= minimo) return 'neutro'

  const comparar = (ref: number): PesoColor =>
    kgMejor(tipo, num, ref) ? 'superado' : kgMejor(tipo, ref, num) ? 'bajo' : 'neutro'

  if (i === 0) {
    // Serie 1: frente a la MEJOR del último entreno (más kg; menos ayuda en asistencia)
    if (!ultimoEntreno) return 'neutro'
    // lastre/asistencia: una fila suelta a 0 kg sin reps no es "sin ayuda" ni "peso corporal"
    const vals = ultimoEntreno.series
      .filter((s) => tipo === 'carga' || s.reps === undefined || (s.reps !== '' && Number(s.reps) > 0))
      .map((s) => parseFloat(String(s.pesoKg).replace(',', '.')))
      .filter((v) => Number.isFinite(v) && v > minimo)
    if (vals.length === 0) return 'neutro'
    return comparar(tipo === 'asistencia' ? Math.min(...vals) : Math.max(...vals))
  }

  // Series 2+: frente a la serie anterior. Si está vacía → neutro (cascada)
  const prevRaw = pesosRaw[i - 1] ?? ''
  const prevNum = parseFloat(prevRaw.replace(',', '.'))
  if (prevRaw.trim() === '' || !Number.isFinite(prevNum) || prevNum <= minimo) return 'neutro'
  return comparar(prevNum)
}

// ── Récord por kg ────────────────────────────────────────────────────────────

/** Mejores kg de las series (más; en asistencia, la menor ayuda). null si no hay. */
export function pesoReferencia(series: Serie[], tipo: TipoPeso): number | null {
  const vals = series
    .filter((s) => s.pesoKg !== '' && Number.isFinite(Number(s.pesoKg)) && (tipo === 'carga' ? Number(s.pesoKg) > 0 : Number(s.pesoKg) >= 0))
    .filter((s) => tipo === 'carga' || (s.reps !== '' && Number(s.reps) > 0))
    .map((s) => Number(s.pesoKg))
  if (vals.length === 0) return null
  return tipo === 'asistencia' ? Math.min(...vals) : Math.max(...vals)
}

/**
 * ¿Se ha alcanzado el peso objetivo (🎯)? Más kg en carga y lastre; en
 * asistencia, ayuda ≤ objetivo. null si aún no hay kg apuntados.
 */
export function objetivoAlcanzado(series: Pick<Serie, 'pesoKg'>[], objetivo: number, tipo: TipoPeso): boolean | null {
  const vals = series
    .filter((s) => s.pesoKg !== '' && Number.isFinite(Number(s.pesoKg)) && (tipo === 'carga' ? Number(s.pesoKg) > 0 : Number(s.pesoKg) >= 0))
    .map((s) => Number(s.pesoKg))
  if (vals.length === 0) return null
  return tipo === 'asistencia' ? Math.min(...vals) <= objetivo : Math.max(...vals) >= objetivo
}

// ── Progreso de hoy ──────────────────────────────────────────────────────────

/**
 * Progreso de un ejercicio al acabar la sesión. El VEREDICTO lo decide la
 * FUERZA (1RM estimado de la mejor serie; reps si es a peso corporal), que es
 * indiferente al intercambio peso↔reps: 60×12 ≈ 65×8. Subir de peso con menos
 * reps ya no sale en rojo — es un "escalón nuevo". El volumen queda como dato
 * secundario y nunca decide el color.
 * Dominadas (lastre) y asistidas: la fuerza es el 1RM con la carga efectiva
 * (peso corporal ± kg), así 0 kg y con lastre se comparan en la misma escala.
 */
export interface ProgresoEjercicio {
  nombre: string
  esAsistencia: boolean
  tipo: TipoPeso
  /** 'e1rm' con peso; 'reps' a peso corporal */
  metrica: 'e1rm' | 'reps'
  fuerzaHoy: number
  fuerzaAnterior: number | null
  /** Kg de la mejor serie (para detectar el escalón) */
  pesoTopHoy: number | null
  pesoTopAnterior: number | null
  /** true si hoy la mejor serie lleva MÁS peso (o MENOS asistencia) que el último entreno */
  escalonNuevo: boolean
  /** Fuerza de las sesiones anteriores (cronológico: la más antigua primero, máx. 4) */
  fuerzaPrevias: number[]
  /** Media de la fuerza de las sesiones anteriores (hasta 4) */
  fuerzaMedia: number | null
  volActual: number
  volAnterior: number | null
  veredicto: 'escalon' | 'sube' | 'igual' | 'baja'
}

/** Tolerancia para considerar "misma fuerza" (±2 %) */
export const TOLERANCIA_FUERZA = 0.02

const epley = (kg: number, reps: number) => kg * (reps <= 1 ? 1 : 1 + reps / 30)
const round1 = (x: number) => Math.round(x * 10) / 10

export function fuerzaDe(
  series: Serie[],
  tipo: TipoPeso = 'carga',
  pesoCorporal: number = PESO_CORPORAL_DEFECTO,
): { valor: number; metrica: 'e1rm' | 'reps'; pesoTop: number | null } {
  const validas = series.filter((s) => s.reps !== '' && Number(s.reps) > 0 && s.pesoKg !== '' && Number(s.pesoKg) >= 0)
  if (tipo !== 'carga') {
    const xs = validas
      .map((s) => ({ kg: Number(s.pesoKg), reps: Number(s.reps), c: cargaEfectiva(tipo, Number(s.pesoKg), pesoCorporal) }))
      .filter((x) => x.c > 0)
    if (xs.length === 0) return { valor: 0, metrica: 'e1rm', pesoTop: null }
    const kgs = xs.map((x) => x.kg)
    return {
      valor: round1(Math.max(...xs.map((x) => epley(x.c, x.reps)))),
      metrica: 'e1rm',
      pesoTop: tipo === 'asistencia' ? Math.min(...kgs) : Math.max(...kgs),
    }
  }
  const conPeso = validas.filter((s) => Number(s.pesoKg) > 0)
  if (conPeso.length > 0) {
    const e1rm = Math.max(...conPeso.map((s) => epley(Number(s.pesoKg), Number(s.reps))))
    return { valor: round1(e1rm), metrica: 'e1rm', pesoTop: Math.max(...conPeso.map((s) => Number(s.pesoKg))) }
  }
  if (validas.length > 0) {
    return { valor: Math.max(...validas.map((s) => Number(s.reps))), metrica: 'reps', pesoTop: null }
  }
  return { valor: 0, metrica: 'e1rm', pesoTop: null }
}

export function calcularVolumen(series: Serie[]): number {
  return series.reduce((sum, s) => {
    if (s.pesoKg === '' || s.reps === '') return sum
    const kg   = Number(s.pesoKg)
    const reps = Number(s.reps)
    if (!isFinite(kg) || !isFinite(reps) || kg <= 0 || reps <= 0) return sum
    return sum + kg * reps
  }, 0)
}

/**
 * Para cada ejercicio completado, compara la FUERZA de hoy con la del último
 * entreno con datos y detecta si se ha subido de escalón de peso.
 * sesionActualId excluye la sesión recién completada del historial (puede
 * estar ahí si el pull de Supabase la trajo antes de mostrar el resumen).
 * pesoCorporal: el de HOY, el mismo para todas las sesiones comparadas (así un
 * cambio de peso corporal no fabrica progresos); solo afecta a lastre/asistencia.
 */
export function calcularProgresos(
  completados: SesionEjercicio[],
  historialOrdenado: Sesion[],
  sesionActualId: string,
  pesoCorporal: number = PESO_CORPORAL_DEFECTO,
): ProgresoEjercicio[] {
  const resultado: ProgresoEjercicio[] = []
  for (const ej of completados) {
    const nombre = ej.nombreSustituido ?? ej.nombreSnapshot
    const tipo = tipoPeso(nombre)
    const hoy = fuerzaDe(ej.series, tipo, pesoCorporal)
    if (hoy.valor <= 0) continue

    // Hasta 4 entrenos previos con datos de este ejercicio (más reciente primero)
    const previas: Serie[][] = []
    for (const ses of historialOrdenado) {
      if (ses.id === sesionActualId) continue
      const ejPrev = ses.ejercicios.find(
        (e) => matchesEjercicio(e, ej.ejercicioId, nombre) && e.completado && !e.saltado,
      )
      if (ejPrev && ejPrev.series.some(serieConDatos)) {
        previas.push(ejPrev.series)
        if (previas.length >= 4) break
      }
    }
    if (previas.length === 0) continue // primera vez: ya lo celebra el listado con ⭐

    const seriesPrev = previas[0]
    const prev = fuerzaDe(seriesPrev, tipo, pesoCorporal)
    if (prev.valor <= 0) continue

    // Si hoy es a peso corporal y antes con peso (o viceversa), comparar en reps
    // (solo en ejercicios de carga: en lastre/asistencia todo va en 1RM efectivo)
    const repsMax = (series: Serie[]) => Math.max(0, ...series.filter((x) => x.reps !== '' && Number(x.reps) > 0).map((x) => Number(x.reps)))
    let fuerzaHoy = hoy.valor, fuerzaAnterior = prev.valor, metrica = hoy.metrica
    if (hoy.metrica !== prev.metrica) {
      metrica = 'reps'
      fuerzaHoy = repsMax(ej.series)
      fuerzaAnterior = repsMax(seriesPrev)
      if (fuerzaHoy <= 0 || fuerzaAnterior <= 0) continue
    }

    // Fuerza de cada sesión previa con la MISMA métrica (cronológico)
    const fuerzaPrevias = previas
      .map((sp) => {
        if (metrica === 'reps') return repsMax(sp)
        const f = fuerzaDe(sp, tipo, pesoCorporal)
        return f.metrica === 'e1rm' ? f.valor : 0
      })
      .filter((v) => v > 0)
      .reverse()
    const fuerzaMedia = fuerzaPrevias.length > 0
      ? Math.round((fuerzaPrevias.reduce((a, b) => a + b, 0) / fuerzaPrevias.length) * 10) / 10
      : null

    // Escalón: la mejor serie de hoy lleva más peso (más lastre, o menos asistencia)
    const escalonNuevo =
      hoy.pesoTop !== null && prev.pesoTop !== null && kgMejor(tipo, hoy.pesoTop, prev.pesoTop)

    const ratio = fuerzaHoy / fuerzaAnterior
    let veredicto: ProgresoEjercicio['veredicto']
    if (escalonNuevo) veredicto = 'escalon'
    else if (ratio > 1 + TOLERANCIA_FUERZA) veredicto = 'sube'
    else if (ratio < 1 - TOLERANCIA_FUERZA) veredicto = 'baja'
    else veredicto = 'igual'

    resultado.push({
      nombre,
      esAsistencia: tipo === 'asistencia',
      tipo,
      metrica,
      fuerzaHoy,
      fuerzaAnterior,
      pesoTopHoy: hoy.pesoTop,
      pesoTopAnterior: prev.pesoTop,
      escalonNuevo,
      fuerzaPrevias,
      fuerzaMedia,
      volActual: calcularVolumen(ej.series),
      volAnterior: calcularVolumen(seriesPrev),
      veredicto,
    })
  }
  return resultado
}
