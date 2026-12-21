/**
 * Datos de Tendencias → "Por ejercicio" y "Personal Records" (antes dentro de
 * TendenciasPage; aquí para poder testearlos).
 *
 * Saben qué significan los kg (utils/asistencia):
 *  - carga:      lo de siempre. Solo cuentan las series con kg > 0.
 *  - lastre:     Dominadas. 0 kg (peso corporal) también cuenta; el mejor peso
 *                es el MÁS lastre y el 1RM/volumen usan la carga efectiva
 *                (peso corporal + lastre).
 *  - asistencia: Dominadas asistidas. El mejor "peso" es la MENOR ayuda y el
 *                1RM/volumen usan peso corporal − ayuda.
 * El peso corporal es UNO para todo el histórico (el actual), así un cambio de
 * peso corporal no fabrica progresos.
 */
import type { EtiquetaSerie, Sesion, Serie } from '../types/models'
import { matchesEjercicio } from './normalizar'
import { cargaEfectiva, kgMejor, PESO_CORPORAL_DEFECTO, type TipoPeso } from './asistencia'

export interface PuntoSesion {
  fecha:    string
  fechaISO: string
  /** Mejores kg apuntados: el máximo (lastre/carga) o la menor ayuda (asistencia) */
  pesoMax:  number
  repsMax:  number
  /** Σ reps × carga efectiva */
  volumen:  number
  /** 1RM estimado (Epley) con la carga efectiva */
  rm1Max:   number
  etiqueta?: EtiquetaSerie
  /** Gimnasio de la sesión (undefined = Entrena-T) */
  gimnasio?: Sesion['gimnasio']
  pesoMA?:  number
  rm1MA?:   number
  repsMA?:  number
}

export interface ResumenEjercicio {
  mejorPeso:    { valor: number; fecha: string }
  mejorVolumen: { valor: number; fecha: string }
  mejor1RM:     { valor: number; fecha: string }
  progresoMes:  number | null
  racha:        number
}

export function epley(peso: number, reps: number): number {
  return reps <= 1 ? peso : peso * (1 + reps / 30)
}

export function mediaMovil(datos: number[], n = 3): (number | undefined)[] {
  return datos.map((_, i) => {
    if (i < n - 1) return undefined
    const s = datos.slice(i - n + 1, i + 1)
    return s.reduce((a, b) => a + b, 0) / n
  })
}

function formatFecha(iso: string): string {
  const [, mm, dd] = iso.split('-'); return `${dd}/${mm}`
}

type SerieNum = Serie & { pesoKg: number; reps: number }

/** Series que cuentan, con su carga efectiva (> 0) */
export function seriesValidas(series: Serie[], tipo: TipoPeso, pesoCorporal: number): (SerieNum & { carga: number })[] {
  return series
    .filter((s): s is SerieNum =>
      typeof s.pesoKg === 'number' && typeof s.reps === 'number' && s.reps > 0 &&
      (tipo === 'carga' ? s.pesoKg > 0 : s.pesoKg >= 0))
    .map((s) => ({ ...s, carga: cargaEfectiva(tipo, s.pesoKg, pesoCorporal) }))
    .filter((s) => s.carga > 0)
}

const mejorKg = (tipo: TipoPeso, kgs: number[]) => (tipo === 'asistencia' ? Math.min(...kgs) : Math.max(...kgs))

export function procesarDatos(
  sesiones: Sesion[], ejercicioId: string, nombre: string,
  tipo: TipoPeso = 'carga', pesoCorporal: number = PESO_CORPORAL_DEFECTO,
): PuntoSesion[] {
  const puntos = sesiones
    .filter((s) => s.ejercicios.some((e) => matchesEjercicio(e, ejercicioId, nombre) && e.completado))
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
    .flatMap((sesion): PuntoSesion[] => {
      const ej = sesion.ejercicios.find((e) => matchesEjercicio(e, ejercicioId, nombre))
      if (!ej) return []
      const val = seriesValidas(ej.series, tipo, pesoCorporal)
      if (val.length === 0) return []
      const pesoMax = mejorKg(tipo, val.map((s) => s.pesoKg))
      const repsMax = Math.max(...val.map((s) => s.reps))
      const volumen = val.reduce((a, s) => a + s.reps * s.carga, 0)
      const rm1Max  = Math.max(...val.map((s) => epley(s.carga, s.reps)))
      const serie   = val.find((s) => s.pesoKg === pesoMax)
      return [{ fecha: formatFecha(sesion.fecha), fechaISO: sesion.fecha,
                pesoMax, repsMax, volumen, rm1Max, etiqueta: serie?.etiqueta,
                ...(sesion.gimnasio ? { gimnasio: sesion.gimnasio } : {}) }]
    })

  const pesoMA = mediaMovil(puntos.map((p) => p.pesoMax))
  const rm1MA  = mediaMovil(puntos.map((p) => p.rm1Max))
  const repsMA = mediaMovil(puntos.map((p) => p.repsMax))
  return puntos.map((p, i) => ({ ...p, pesoMA: pesoMA[i], rm1MA: rm1MA[i], repsMA: repsMA[i] }))
}

/**
 * Resumen de las tarjetas. "Último mes" compara la media del peso (carga) o,
 * en lastre/asistencia, del 1RM efectivo (así 0 kg de lastre o la ayuda que
 * baja no salen como 0 % o como bajada).
 */
export function calcularResumen(
  puntos: PuntoSesion[], tipo: TipoPeso = 'carga', hoyDate: Date = new Date(),
): ResumenEjercicio | null {
  if (puntos.length === 0) return null
  const idxPeso  = puntos.reduce((b, p, i) => kgMejor(tipo, p.pesoMax, puntos[b].pesoMax) ? i : b, 0)
  const idxVol   = puntos.reduce((b, p, i) => p.volumen > puntos[b].volumen  ? i : b, 0)
  const idx1RM   = puntos.reduce((b, p, i) => p.rm1Max  > puntos[b].rm1Max  ? i : b, 0)

  const hoy  = hoyDate.toISOString().slice(0, 10)
  const d30  = new Date(hoyDate); d30.setDate(d30.getDate() - 30)
  const d60  = new Date(hoyDate); d60.setDate(d60.getDate() - 60)
  const iso30 = d30.toISOString().slice(0, 10)
  const iso60 = d60.toISOString().slice(0, 10)
  const mes1  = puntos.filter((p) => p.fechaISO >= iso30 && p.fechaISO <= hoy)
  const mes2  = puntos.filter((p) => p.fechaISO >= iso60 && p.fechaISO <  iso30)
  const metrica = (p: PuntoSesion) => (tipo === 'carga' ? p.pesoMax : p.rm1Max)
  let progresoMes: number | null = null
  if (mes1.length > 0 && mes2.length > 0) {
    const avg1 = mes1.reduce((a, p) => a + metrica(p), 0) / mes1.length
    const avg2 = mes2.reduce((a, p) => a + metrica(p), 0) / mes2.length
    if (avg2 > 0) progresoMes = ((avg1 - avg2) / avg2) * 100
  }

  let racha = 0
  for (let i = puntos.length - 1; i > 0; i--) {
    if (kgMejor(tipo, puntos[i].pesoMax, puntos[i-1].pesoMax) || puntos[i].volumen > puntos[i-1].volumen) racha++
    else break
  }

  return {
    mejorPeso:    { valor: puntos[idxPeso].pesoMax, fecha: puntos[idxPeso].fechaISO },
    mejorVolumen: { valor: puntos[idxVol].volumen,  fecha: puntos[idxVol].fechaISO  },
    mejor1RM:     { valor: puntos[idx1RM].rm1Max,   fecha: puntos[idx1RM].fechaISO  },
    progresoMes,
    racha,
  }
}

/** Mejor serie: los mejores kg (más lastre / menos ayuda) y, a igual kg, más reps */
export function calcularMejorSerie(
  sesiones: Sesion[], ejercicioId: string, nombre: string,
  tipo: TipoPeso = 'carga', pesoCorporal: number = PESO_CORPORAL_DEFECTO,
): { peso: number; reps: number; fecha: string } | null {
  let mejor: { peso: number; reps: number; fecha: string } | null = null
  for (const s of sesiones) {
    const ej = s.ejercicios.find((e) => matchesEjercicio(e, ejercicioId, nombre) && e.completado)
    if (!ej) continue
    for (const sr of seriesValidas(ej.series, tipo, pesoCorporal)) {
      if (!mejor || kgMejor(tipo, sr.pesoKg, mejor.peso) || (sr.pesoKg === mejor.peso && sr.reps > mejor.reps)) {
        mejor = { peso: sr.pesoKg, reps: sr.reps, fecha: s.fecha }
      }
    }
  }
  return mejor
}

/** Fila de "Personal Records": mejores kg (con su fecha) y mejor 1RM efectivo */
export function recordEjercicio(
  sesiones: Sesion[], ejercicioId: string, nombre: string,
  tipo: TipoPeso = 'carga', pesoCorporal: number = PESO_CORPORAL_DEFECTO,
): { mejorPeso: number; mejor1RM: number; mejorFecha: string } | null {
  let r: { mejorPeso: number; mejor1RM: number; mejorFecha: string } | null = null
  for (const ses of sesiones) {
    const e = ses.ejercicios.find((x) => matchesEjercicio(x, ejercicioId, nombre) && x.completado)
    if (!e) continue
    for (const s of seriesValidas(e.series, tipo, pesoCorporal)) {
      const rm = epley(s.carga, s.reps)
      if (!r) { r = { mejorPeso: s.pesoKg, mejor1RM: rm, mejorFecha: ses.fecha }; continue }
      if (kgMejor(tipo, s.pesoKg, r.mejorPeso)) { r.mejorPeso = s.pesoKg; r.mejorFecha = ses.fecha }
      if (rm > r.mejor1RM) r.mejor1RM = rm
    }
  }
  return r
}
