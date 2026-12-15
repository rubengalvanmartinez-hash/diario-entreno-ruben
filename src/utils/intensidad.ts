// PROVISIONAL: interfaz pública; el cálculo se sustituye por el modelo validado.
import type { Sesion } from '../types/models'
import { serieConDatos } from '../types/models'

export type NivelIntensidad = 1 | 2 | 3 | 4

export const NIVELES_INTENSIDAD: Record<NivelIntensidad, { nombre: string; descripcion: string; min: number }> = {
  1: { nombre: 'Suave',       descripcion: 'descarga o día ligero',            min: 0 },
  2: { nombre: 'Moderado',    descripcion: 'por debajo de tu nivel habitual', min: 40 },
  3: { nombre: 'Intenso',     descripcion: 'en tu nivel de trabajo',           min: 60 },
  4: { nombre: 'Muy intenso', descripcion: 'cerca del máximo o al fallo',      min: 78 },
}

export function nivelDeScore(score: number): NivelIntensidad {
  return score >= 78 ? 4 : score >= 60 ? 3 : score >= 40 ? 2 : 1
}

export interface ComponenteIntensidad {
  id: string
  nombre: string
  /** 0-100 */
  valor: number
  texto: string
}

export interface IntensidadDia {
  fecha: string
  score: number
  nivel: NivelIntensidad | null
  sesiones: number
  seriesEfectivas: number
  componentes: ComponenteIntensidad[]
  notas: string[]
}

export function calcularIntensidadDias(historial: Sesion[]): Map<string, IntensidadDia> {
  const out = new Map<string, IntensidadDia>()
  for (const s of historial) {
    const prev = out.get(s.fecha)
    let series = prev?.seriesEfectivas ?? 0
    for (const e of s.ejercicios) if (e.completado && !e.saltado) series += e.series.filter(serieConDatos).length
    const score = Math.min(100, series * 5)
    out.set(s.fecha, {
      fecha: s.fecha, score, nivel: series > 0 ? nivelDeScore(score) : null,
      sesiones: (prev?.sesiones ?? 0) + 1, seriesEfectivas: series,
      componentes: [{ id: 'vol', nombre: 'Volumen', valor: score, texto: `${series} series` }], notas: [],
    })
  }
  return out
}
