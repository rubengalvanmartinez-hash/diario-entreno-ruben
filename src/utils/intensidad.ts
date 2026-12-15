/**
 * Intensidad de cada día de entreno (0-100) para el mapa de calor del historial.
 *
 *   score = 100 · Q · F        Q = 0,4·C + 0,6·P
 *
 *  - C · CARGA RELATIVA: la mejor serie de cada ejercicio (1RM estimado, Epley)
 *        frente a SU PROPIA referencia reciente (mejor de sus últimas 6 sesiones
 *        en 120 días). Nunca kg absolutos: un día de pierna no "gana" a uno de
 *        brazos por mover más kilos.
 *  - P · CERCANÍA AL FALLO: media de todas las series. Sin etiqueta se estima
 *        el RIR con Epley contra la referencia (con descuento por la fatiga
 *        acumulada entre series); las etiquetas Fallo / RIR 0 / RIR 1 y la ayuda
 *        de Fede solo pueden SUBIRLA y con tope (+0,15), así los meses sin
 *        etiquetas no salen artificialmente flojos.
 *  - F · VOLUMEN: √min(1, series del día / series de un día normal tuyo).
 *        Solo penaliza las sesiones cortas (parcial/extra); pasarse no suma.
 *
 * Propiedades garantizadas (ver test-logic.mts):
 *  - CAUSAL: un día solo depende de él y de días anteriores → el color de un
 *    día no cambia al mirar otro rango ni al añadir sesiones posteriores.
 *  - Autocalibrado por perfil: ninguna constante en kg (invariante a escala).
 *  - Primera vez de un ejercicio → contribución neutra (0,65), encogida hacia
 *    neutro mientras haya < 3 sesiones previas.
 *  - Asistidos (Dominadas): más ayuda = menos carga efectiva.
 *  - Series ≥ 1,5× la referencia = errata probable → neutras y no contaminan
 *    la referencia (si TODAS las series lo son, es un cambio de máquina/régimen
 *    y la referencia se reinicia). Las series muy por DEBAJO no son erratas:
 *    un día de técnica al 30 % es un día suave.
 *  - Otro gimnasio SIN factor de equivalencia para un ejercicio → referencia
 *    propia de ese gimnasio (comparar sus kg con los de Entrena-T daría récords
 *    y descargas falsos durante semanas).
 *
 * Niveles (umbrales fijos): Suave < 30 ≤ Moderado < 60 ≤ Intenso < 75 ≤ Muy
 * intenso. Calibrados con simulaciones (doble progresión, ruido de forma,
 * RIR 0-2, descargas): un día a la altura de tus marcas ≈ 65-70, un día con
 * 2 reps en reserva o un 5-10 % por debajo ≈ 40-58, récords ≥ 75.
 *
 * Modelo diseñado con un agente externo y validado con fixtures; umbrales
 * calibrados solo con datos sintéticos. Cambiar constantes recolorea TODO el
 * histórico: subir MODELO_INTENSIDAD_VERSION si se tocan.
 */
import type { GimnasioId, Sesion } from '../types/models'
import { GIMNASIO_REFERENCIA, serieConDatos } from '../types/models'
import { nombreCanonico, normalizarNombre } from './normalizar'

export const MODELO_INTENSIDAD_VERSION = 1

// ── Niveles ──────────────────────────────────────────────────────────────────

export type NivelIntensidad = 1 | 2 | 3 | 4

export const NIVELES_INTENSIDAD: Record<NivelIntensidad, { nombre: string; descripcion: string; min: number }> = {
  1: { nombre: 'Suave',       descripcion: 'descarga, técnica o sesión mínima',     min: 0 },
  2: { nombre: 'Moderado',    descripcion: 'por debajo de tus marcas o sesión corta', min: 30 },
  3: { nombre: 'Intenso',     descripcion: 'a la altura de tus marcas',              min: 60 },
  4: { nombre: 'Muy intenso', descripcion: 'superando tus marcas o al fallo',        min: 75 },
}

export function nivelDeScore(score: number): NivelIntensidad {
  return score >= 75 ? 4 : score >= 60 ? 3 : score >= 30 ? 2 : 1
}

// ── Resultado ────────────────────────────────────────────────────────────────

export interface ComponenteIntensidad {
  id: 'carga' | 'esfuerzo' | 'volumen'
  nombre: string
  /** 0-100 */
  valor: number
  texto: string
}

export interface IntensidadDia {
  fecha: string
  /** 0-100 (0 si no hay datos evaluables) */
  score: number
  /** null = hubo sesión pero ninguna serie con datos: no se puede valorar */
  nivel: NivelIntensidad | null
  sesiones: number
  seriesEfectivas: number
  componentes: ComponenteIntensidad[]
  notas: string[]
}

// ── Constantes (adimensionales) ──────────────────────────────────────────────

const K = {
  N_REF: 6,          // sesiones previas que forman la referencia de un ejercicio
  DIAS_REF: 120,     // antigüedad máxima de esas sesiones
  N_CONF: 3,         // con menos sesiones previas se encoge hacia neutro
  R_HI: 1.5,         // > 1,5× la referencia = errata probable
  REPS_MAX: 50,      // más "reps" = segundos (planchas…): no evaluable
  T_ERRATA: 1.25,    // filtro de outliers altos al construir la referencia
  G_R0: 0.75, G1: 0.70, R_PR: 0.025,  // curva de carga: 75 %→0, igualar→0,70, +2,5 %→1
  E_REF: 0.68, E_PEND: 0.08,          // cercanía estimada: RIR 0→0,68, −0,08 por rep en reserva
  FAT: 1, FAT_MAX: 2,                 // reps que se pierden por fatiga en la 2ª/3ª serie
  E_ETQ: { fallo: 1, rir0: 1, rir1: 0.8 } as Record<string, number>,
  LIFT_MAX: 0.15,    // lo máximo que las etiquetas suben P
  NEUTRO: 0.65,
  W_C: 0.4, W_P: 0.6,
  S_PRIOR: 15,       // series de un día normal mientras no haya historial
  N_VOL_DIA: 6, N_VOL_GLOBAL: 8,
  K_ASIST: 2,        // peso corporal estimado ≈ 2 × la ayuda máxima usada
}

// ── Utilidades ───────────────────────────────────────────────────────────────

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
const media = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
function mediana(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
/** Máximo descartando valores > T_ERRATA × mediana (un tecleo no fija la referencia). */
function refRobusta(vals: number[]): number | null {
  if (vals.length === 0) return null
  const m = mediana(vals)
  return Math.max(...vals.filter((v) => v <= K.T_ERRATA * m))
}
const epley = (kg: number, reps: number) => (reps <= 1 ? kg : kg * (1 + reps / 30))
/** Curva de carga relativa → 0..1 */
const curvaCarga = (R: number) =>
  R <= 1 ? K.G1 * clamp((R - K.G_R0) / (1 - K.G_R0), 0, 1) : K.G1 + (1 - K.G1) * Math.min(1, (R - 1) / K.R_PR)
/** RIR estimado (con signo: negativo = por encima de la referencia) → cercanía al fallo 0..1 */
const cercania = (rir: number) =>
  rir >= 0 ? clamp(K.E_REF - K.E_PEND * rir, 0, 1) : Math.min(1, K.E_REF + (1 - K.E_REF) * -rir)
function diasEntre(a: string, b: string): number {
  const [ya, ma, da] = a.split('-').map(Number)
  const [yb, mb, db] = b.split('-').map(Number)
  return (Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000
}
function pushMax<T>(arr: T[], x: T, n: number) {
  arr.push(x)
  if (arr.length > n) arr.shift()
}

/** Criterio de la app (SesionPage): en "Dominadas" el peso es ASISTENCIA. */
export function esAsistenciaPorNombre(nombre: string): boolean {
  return normalizarNombre(nombre).includes('dominadas')
}

// ── Estado de la pasada ──────────────────────────────────────────────────────

type Modo = 'carga' | 'corporal' | 'asistido'
interface Entrada { fecha: string; v: number }
interface EntradaAsist { fecha: string; pares: [ayuda: number, reps: number][] }
interface EstadoEj { carga: Entrada[]; corporal: Entrada[]; asistido: EntradaAsist[] }

interface SerieCruda { modo: Modo; kg: number; reps: number; atipica: boolean }
interface Unidad {
  n: number
  w: number
  Rtop: number | null
  evaluables: number
  atipicas: number
  crudas: SerieCruda[]
  clave: string
  modo: Modo
}

export interface OpcionesIntensidad {
  esAsistencia?: (nombre: string) => boolean
  /**
   * true si existe factor de equivalencia para ese ejercicio en ese gimnasio
   * (entonces el historial ya viene en kg de referencia y se compara con
   * Entrena-T). Por defecto false: cada gimnasio sin factor usa su referencia.
   */
  tieneEquivalencia?: (nombre: string, gimnasio: GimnasioId) => boolean
}

const esDiaNormal = (dia: Sesion['dia']): dia is 1 | 2 | 3 => dia === 1 || dia === 2 || dia === 3

// ── Cálculo ──────────────────────────────────────────────────────────────────

/**
 * Intensidad de cada fecha con sesiones. Una sola pasada cronológica sobre TODO
 * el historial (en kg de referencia: usar historialAReferencia/useHistorialRef).
 */
export function calcularIntensidadDias(
  historial: Sesion[],
  opciones: OpcionesIntensidad = {},
): Map<string, IntensidadDia> {
  const esAsistencia = opciones.esAsistencia ?? esAsistenciaPorNombre
  const tieneEquivalencia = opciones.tieneEquivalencia ?? (() => false)

  // Deduplicar por id (el pull de Supabase puede traer la misma sesión dos veces)
  const porFecha = new Map<string, Sesion[]>()
  const vistos = new Set<string>()
  for (const s of historial) {
    if (vistos.has(s.id)) continue
    vistos.add(s.id)
    const l = porFecha.get(s.fecha) ?? []
    l.push(s)
    porFecha.set(s.fecha, l)
  }

  const estado = new Map<string, EstadoEj>()
  const volDia: Record<string, number[]> = { 1: [], 2: [], 3: [] }
  const volGlobal: number[] = []
  const out = new Map<string, IntensidadDia>()

  for (const fecha of [...porFecha.keys()].sort()) {
    // Orden canónico: el resultado no depende del orden de llegada de las sesiones
    const sesDia = [...porFecha.get(fecha)!].sort((a, b) => a.id.localeCompare(b.id))

    // 1) Ejercicios con series con datos
    const ejs: { clave: string; nombre: string; series: Sesion['ejercicios'][number]['series']; ayudaFede: boolean }[] = []
    for (const ses of sesDia) for (const ej of ses.ejercicios) {
      if (!ej.completado || ej.saltado) continue
      const nombre = ej.nombreSustituido ?? ej.nombreSnapshot
      if (!nombre) continue
      const series = ej.series.filter(serieConDatos)
      if (series.length === 0) continue
      const otroGimnasio = ses.gimnasio && ses.gimnasio !== GIMNASIO_REFERENCIA && !tieneEquivalencia(nombre, ses.gimnasio)
      const clave = otroGimnasio ? `${nombreCanonico(nombre)}@${ses.gimnasio}` : nombreCanonico(nombre)
      ejs.push({ clave, nombre, series, ayudaFede: !!ej.ayudaFede })
    }
    const S = ejs.reduce((a, e) => a + e.series.length, 0)
    if (S === 0) {
      out.set(fecha, { fecha, score: 0, nivel: null, sesiones: sesDia.length, seriesEfectivas: 0, componentes: [], notas: [] })
      continue
    }

    const ventana = <T extends { fecha: string }>(arr: T[] | undefined): T[] =>
      (arr ?? []).filter((x) => diasEntre(x.fecha, fecha) <= K.DIAS_REF).slice(-K.N_REF)

    // Ayuda máxima robusta por ejercicio asistido (ventana + hoy) → peso corporal estimado
    const pesoCorpEst = new Map<string, number>()
    for (const e of ejs) {
      if (!esAsistencia(e.nombre) || pesoCorpEst.has(e.clave)) continue
      const A = ventana(estado.get(e.clave)?.asistido).flatMap((x) => x.pares.map(([a]) => a))
      for (const e2 of ejs) if (e2.clave === e.clave) for (const s of e2.series) {
        if (s.pesoKg !== '' && Number(s.pesoKg) > 0 && s.reps !== '' && Number(s.reps) >= 1) A.push(Number(s.pesoKg))
      }
      if (A.length > 0) {
        const m = mediana(A)
        pesoCorpEst.set(e.clave, K.K_ASIST * Math.max(...A.filter((a) => a <= K.T_ERRATA * m)))
      }
    }

    // 2) Evaluar cada serie
    const unidades = new Map<string, Unidad>()
    const eFb: number[] = []
    const eLab: number[] = []
    let alLimite = 0, noEvaluables = 0
    ejs.forEach((e, ie) => {
      const st = estado.get(e.clave)
      const asist = esAsistencia(e.nombre)
      e.series.forEach((s, idx) => {
        const r = s.reps === '' ? NaN : Number(s.reps)
        const kg = s.pesoKg === '' ? null : Number(s.pesoKg)
        let ef = K.NEUTRO
        if (Number.isFinite(r) && r >= 1 && r <= K.REPS_MAX && kg !== null && kg >= 0) {
          const modo: Modo = kg === 0 ? 'corporal' : asist ? 'asistido' : 'carga'
          let ref: number | null = null
          let R: number | null = null
          let rir = 0
          let atipica = false
          let nVentana = 0
          if (modo === 'corporal') {
            const win = ventana(st?.corporal)
            nVentana = win.length
            ref = refRobusta(win.map((x) => x.v))
            if (ref !== null) { R = (30 + r) / (30 + ref); rir = ref - r }
          } else {
            let carga: number
            let vals: number[]
            if (modo === 'carga') {
              const win = ventana(st?.carga)
              nVentana = win.length
              carga = kg
              vals = win.map((x) => x.v)
            } else {
              const win = ventana(st?.asistido)
              nVentana = win.length
              const pc = pesoCorpEst.get(e.clave) ?? 0
              carga = pc - kg
              vals = win.map((x) => Math.max(...x.pares.map(([a, rr]) => epley(pc - a, rr))))
            }
            ref = refRobusta(vals)
            if (carga <= 0) atipica = true // ayuda ≥ peso corporal estimado: errata
            else if (ref !== null) { R = epley(carga, r) / ref; rir = 30 * (ref / carga - 1) - r }
          }
          if (R !== null && R > K.R_HI) { atipica = true; R = null }
          const w = R !== null ? Math.min(1, nVentana / K.N_CONF) : 0
          if (R !== null) {
            const fatiga = K.FAT * Math.min(idx, K.FAT_MAX)
            const rirAj = rir > 0 ? Math.max(0, rir - fatiga) : rir
            ef = w * cercania(rirAj) + (1 - w) * K.NEUTRO
          }
          const uk = `${ie}|${modo}`
          const u = unidades.get(uk) ?? { n: 0, w, Rtop: null, evaluables: 0, atipicas: 0, crudas: [], clave: e.clave, modo }
          unidades.set(uk, u)
          u.n++
          u.w = Math.max(u.w, w)
          if (R !== null) u.Rtop = Math.max(u.Rtop ?? -Infinity, R)
          if (ref !== null || atipica) { u.evaluables++; if (atipica) u.atipicas++ }
          u.crudas.push({ modo, kg, reps: r, atipica })
        } else {
          noEvaluables++
        }
        let el = s.etiqueta ? (K.E_ETQ[s.etiqueta] ?? 0) : 0
        if (e.ayudaFede && idx === e.series.length - 1) el = 1
        if (s.etiqueta === 'fallo' || s.etiqueta === 'rir0' || (e.ayudaFede && idx === e.series.length - 1)) alLimite++
        eFb.push(ef)
        eLab.push(Math.max(ef, el))
      })
    })

    // 3) Componentes
    let num = 0, den = 0, sumR = 0, nR = 0, mejoras = 0, pocosDatos = 0, atipicas = 0
    for (const u of unidades.values()) {
      const cu = u.Rtop === null ? K.NEUTRO : u.w * curvaCarga(u.Rtop) + (1 - u.w) * K.NEUTRO
      num += u.n * cu
      den += u.n
      if (u.Rtop !== null) { sumR += u.Rtop * u.n; nR += u.n; if (u.Rtop > 1 + 1e-9 && u.w > 0) mejoras++ }
      if (u.w < 1) pocosDatos++
      atipicas += u.atipicas
    }
    const C = den > 0 ? num / den : K.NEUTRO
    const pFb = media(eFb)
    const P = Math.min(media(eLab), pFb + K.LIFT_MAX)
    const Q = K.W_C * C + K.W_P * P
    const refGlobal = volGlobal.length > 0 ? mediana(volGlobal) : K.S_PRIOR
    // Solo días 1-3 (un 'dia' corrupto de Supabase, p. ej. NaN, no rompe nada)
    const normales = sesDia.filter((s) => esDiaNormal(s.dia))
    const refVol = normales.length > 0
      ? Math.max(...normales.map((s) => (volDia[String(s.dia)].length ? mediana(volDia[String(s.dia)]) : refGlobal)))
      : refGlobal
    const ratioVol = S / refVol
    const F = Math.sqrt(clamp(ratioVol, 0, 1))
    const score = Math.round(100 * clamp(Q * F, 0, 1))

    const componentes: ComponenteIntensidad[] = [
      {
        id: 'carga', nombre: 'Carga frente a tus marcas', valor: Math.round(100 * C),
        texto: nR === 0
          ? 'sin referencias previas'
          : `${Math.round((100 * sumR) / nR)} % de tu mejor reciente${mejoras > 0 ? ` · ${mejoras} por encima` : ''}`,
      },
      {
        id: 'esfuerzo', nombre: 'Cercanía al fallo', valor: Math.round(100 * P),
        texto: alLimite > 0
          ? `${alLimite} serie${alLimite !== 1 ? 's' : ''} al límite (fallo/RIR 0)`
          : 'estimada con kg y reps',
      },
      {
        id: 'volumen', nombre: 'Volumen del día', valor: Math.round(100 * Math.min(1, ratioVol)),
        texto: `${S} series de ~${Math.round(refVol)}${volGlobal.length === 0 ? ' (estimado)' : ' habituales'}`,
      },
    ]
    const notas: string[] = []
    if (pocosDatos > 0) notas.push(`${pocosDatos} ejercicio${pocosDatos !== 1 ? 's' : ''} con pocas sesiones previas: cuenta${pocosDatos !== 1 ? 'n' : ''} de forma neutra.`)
    if (atipicas > 0) notas.push(`${atipicas} serie${atipicas !== 1 ? 's' : ''} muy por encima de tu marca (¿error al teclear?): no cuenta${atipicas !== 1 ? 'n' : ''}.`)
    if (noEvaluables > 0) notas.push(`${noEvaluables} serie${noEvaluables !== 1 ? 's' : ''} sin kg o reps válidos: neutra${noEvaluables !== 1 ? 's' : ''}.`)

    out.set(fecha, {
      fecha, score, nivel: nivelDeScore(score), sesiones: sesDia.length, seriesEfectivas: S, componentes, notas,
    })

    // 4) Actualizar el estado DESPUÉS de puntuar el día (causalidad)
    const agg = new Map<string, { clave: string; modo: Modo; v: number; pares: [number, number][]; reset: boolean }>()
    for (const u of unidades.values()) {
      // Todas las series comparables "atípicas": cambio de máquina/régimen, no errata
      const cambio = u.evaluables >= 2 && u.atipicas === u.evaluables
      const k = `${u.clave}|${u.modo}`
      const a = agg.get(k) ?? { clave: u.clave, modo: u.modo, v: -Infinity, pares: [], reset: false }
      agg.set(k, a)
      if (cambio) a.reset = true
      for (const x of u.crudas) {
        if (x.atipica && !cambio) continue
        if (x.modo === 'carga') a.v = Math.max(a.v, epley(x.kg, x.reps))
        else if (x.modo === 'corporal') a.v = Math.max(a.v, x.reps)
        else a.pares.push([x.kg, x.reps])
      }
    }
    for (const a of agg.values()) {
      const st = estado.get(a.clave) ?? { carga: [], corporal: [], asistido: [] }
      estado.set(a.clave, st)
      if (a.modo === 'asistido') {
        if (a.reset) st.asistido = []
        if (a.pares.length > 0) pushMax(st.asistido, { fecha, pares: a.pares }, K.N_REF)
      } else {
        if (a.reset) st[a.modo] = []
        if (a.v > -Infinity) pushMax(st[a.modo], { fecha, v: a.v }, K.N_REF)
      }
    }
    for (const s of normales) {
      const n = s.ejercicios
        .filter((e) => e.completado && !e.saltado && (e.nombreSustituido ?? e.nombreSnapshot))
        .reduce((acc, e) => acc + e.series.filter(serieConDatos).length, 0)
      if (n > 0) {
        pushMax(volDia[String(s.dia)], n, K.N_VOL_DIA)
        pushMax(volGlobal, n, K.N_VOL_GLOBAL)
      }
    }
  }
  return out
}
