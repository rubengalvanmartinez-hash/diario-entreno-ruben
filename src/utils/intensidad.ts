/**
 * Intensidad de cada día de entreno (0-100) para el mapa de calor del historial.
 *
 *   score = 100 · Q · F        Q = 0,4·C + 0,6·P
 *
 *  - C · CARGA RELATIVA: la mejor serie de cada ejercicio (1RM estimado, Epley)
 *        frente a SU PROPIA referencia reciente (mejor de sus últimas 6 sesiones
 *        en 120 días). Nunca kg absolutos: un día de pierna no "gana" a uno de
 *        brazos por mover más kilos.
 *  - P · CERCANÍA AL FALLO: media de las series, sin las de APROXIMACIÓN (las
 *        de < 90 % de la carga más alta del ejercicio ANTES de llegar a ella,
 *        en rampa o pirámide; las back-off posteriores sí cuentan). Sin etiqueta se
 *        estima el RIR con Epley contra la referencia (con descuento por la
 *        fatiga acumulada entre series); las etiquetas Fallo / RIR 0 / RIR 1 y la
 *        ayuda de Fede solo pueden SUBIRLA y con tope (+0,15), así los meses sin
 *        etiquetas no salen artificialmente flojos.
 *  - F · VOLUMEN: √min(1, series del día / series de un día normal tuyo).
 *        Solo penaliza las sesiones cortas (parcial/extra); pasarse no suma.
 *
 * Propiedades garantizadas (ver test-logic.mts):
 *  - CAUSAL: un día solo depende de él y de días anteriores → el color de un
 *    día no cambia al mirar otro rango ni al añadir sesiones posteriores.
 *  - Autocalibrado por perfil: ninguna constante en kg (invariante a escala),
 *    salvo el peso corporal por defecto del lastre sin registros de peso.
 *  - Primera vez de un ejercicio → contribución neutra (0,65), encogida hacia
 *    neutro mientras haya < 3 sesiones previas.
 *  - Lastre (Dominadas, v3): carga efectiva = peso corporal + lastre, y 0 kg es
 *    a peso corporal, en continuidad (pasar de 0 kg a lastre es subir carga).
 *    Peso corporal = el registrado (último ≤ fecha) o, sin registros,
 *    PESO_CORPORAL_DEFECTO (75 kg): la ÚNICA constante en kg del modelo; solo
 *    cambia la magnitud, no el sentido (más lastre = más carga).
 *  - Asistidos ("Dominadas asistidas"; hasta v2, todas las Dominadas): carga
 *    efectiva = peso corporal − ayuda, y 0 kg es "sin ayuda" (la primera
 *    dominada sin ayuda es un récord). Peso corporal = el registrado (último ≤
 *    fecha) o, sin registros, 2 × la ayuda máxima usada (vista en ≥ 2 sesiones;
 *    si la ayuda de partida fue pequeña, se queda corta).
 *  - Series > 1,5× la referencia = errata probable → neutras y no contaminan
 *    la referencia. Si son al menos la mitad de las series pesadas del ejercicio
 *    y en la SIGUIENTE sesión vuelve a pasar a nivel parecido, es un cambio de
 *    máquina/régimen y pasan a ser la referencia (una errata no se repite). Las series muy por DEBAJO
 *    no son erratas: un día de técnica al 30 % es un día suave.
 *  - Otro gimnasio SIN factor de equivalencia para un ejercicio → referencia
 *    propia de ese gimnasio (comparar sus kg con los de Entrena-T daría récords
 *    y descargas falsos durante semanas).
 *
 * Niveles (umbrales fijos): Suave < 30 ≤ Moderado < 60 ≤ Intenso < 75 ≤ Muy
 * intenso. Calibrados con simulaciones (doble progresión, ruido de forma,
 * RIR 0-2, descargas): un día a la altura de tus marcas ≈ 65-70, un día con
 * 2 reps en reserva o un 5-10 % por debajo ≈ 40-58, récords ≥ 75.
 *
 * Modelo diseñado con un agente externo, validado con fixtures y auditado;
 * umbrales calibrados solo con datos sintéticos. Cambiar el modelo recolorea
 * TODO el histórico: los tests "golden" de test-logic.mts lo detectan; si el
 * cambio es intencionado, actualizarlos y subir MODELO_INTENSIDAD_VERSION.
 */
import type { GimnasioId, Sesion } from '../types/models'
import { GIMNASIO_REFERENCIA, serieConDatos } from '../types/models'
import { nombreCanonico } from './normalizar'
import { esEjercicioAsistido, esEjercicioLastre, PESO_CORPORAL_DEFECTO } from './asistencia'

/** Versión del modelo: sube con cada cambio que altera los scores (ver tests golden). */
export const MODELO_INTENSIDAD_VERSION = 3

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

// ── Tonos del mapa ───────────────────────────────────────────────────────────
// 8 tonos, 2 por nivel: cada nivel se parte en su mitad baja y su mitad alta.
// Los cortes de índice impar (30, 60, 75) son los umbrales de nivel, así que
// el tono siempre cae dentro de su nivel: nivel = floor(tono / 2) + 1.

export type TonoIntensidad = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7

export const CORTES_TONO = [15, 30, 45, 60, 68, 75, 88] as const

export function tonoDeScore(score: number): TonoIntensidad {
  let t = 0
  for (const c of CORTES_TONO) if (score >= c) t++
  return t as TonoIntensidad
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
  K_ASIST: 2,        // sin registros de peso: peso corporal ≈ 2 × la ayuda máxima usada nunca
  TRABAJO: 0.9,      // serie pesada: ≥ 90 % de la carga más alta del ejercicio ese día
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

/** El peso es ASISTENCIA solo si el nombre lo dice ("Dominadas asistidas"); ver utils/asistencia */
export function esAsistenciaPorNombre(nombre: string): boolean {
  return esEjercicioAsistido(nombre)
}

// ── Estado de la pasada ──────────────────────────────────────────────────────

type Modo = 'carga' | 'corporal' | 'asistido' | 'lastre'
/** Modos cuya referencia guarda pares (kg, reps): la carga efectiva depende del peso corporal */
type ModoPares = 'asistido' | 'lastre'
const conPares = (m: Modo): m is ModoPares => m === 'asistido' || m === 'lastre'
interface Entrada { fecha: string; v: number }
interface EntradaAsist { fecha: string; pares: [ayuda: number, reps: number][] }
interface EstadoEj {
  carga: Entrada[]
  corporal: Entrada[]
  asistido: EntradaAsist[]
  /** Lastre (Dominadas): pares (lastre, reps), con 0 kg = peso corporal */
  lastre: EntradaAsist[]
  /**
   * Las 2 mayores ayudas máximas por sesión de TODA la historia. El peso
   * corporal estimado sale de la 2ª (una ayuda tiene que verse en 2 sesiones:
   * una errata en una sola no lo envenena) y no de la ventana: si saliera de la
   * ventana se hundiría al bajar la ayuda y 7,5 → 7,5 kg parecería un récord.
   */
  ayudaTop: number[]
  /** Series muy por encima de la referencia en la última sesión: si se repiten, son la nueva referencia */
  cand: { carga?: Entrada; corporal?: Entrada; asistido?: EntradaAsist; lastre?: EntradaAsist }
}

interface SerieEval {
  ie: number
  /** null = sin kg o reps válidos */
  modo: Modo | null
  /** Carga efectiva (kg, o peso corporal − ayuda); null a peso corporal puro */
  carga: number | null
  kg: number
  reps: number
  R: number | null
  rir: number
  w: number
  atipica: boolean
  conRef: boolean
  /** Cercanía al fallo declarada (etiqueta o ayuda de Fede); 0 si no hay */
  el: number
}

interface Unidad {
  n: number
  w: number
  Rtop: number | null
  evaluables: number
  atipicas: number
  clave: string
  modo: Modo
}

export interface OpcionesIntensidad {
  esAsistencia?: (nombre: string) => boolean
  /** true si los kg son lastre sobre el peso corporal (por defecto: Dominadas sin asistencia) */
  esLastre?: (nombre: string) => boolean
  /**
   * true si existe factor de equivalencia para ese ejercicio en ese gimnasio
   * (entonces el historial ya viene en kg de referencia y se compara con
   * Entrena-T). Por defecto false: cada gimnasio sin factor usa su referencia.
   */
  tieneEquivalencia?: (nombre: string, gimnasio: GimnasioId) => boolean
  /**
   * Peso corporal registrado en esa fecha (el último registro ≤ fecha, nunca
   * uno posterior: causalidad). Sin registros: asistidos → se estima con la
   * ayuda máxima; lastre → PESO_CORPORAL_DEFECTO.
   */
  pesoCorporal?: (fecha: string) => number | null
}

/**
 * pesoCorporal(fecha) a partir de los registros de peso del store (vienen del
 * más reciente al más antiguo): el último registro ≤ fecha, nunca uno
 * posterior, para que registrar el peso hoy no recoloree días pasados.
 */
export function crearPesoCorporal(registros: { fecha: string; pesoKg: number }[]): (fecha: string) => number | null {
  const pesos = registros
    .filter((r) => Number.isFinite(r.pesoKg) && r.pesoKg > 0)
    .map((r) => ({ fecha: r.fecha, kg: r.pesoKg }))
    .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0))
  return (fecha) => {
    let lo = 0, hi = pesos.length - 1, kg: number | null = null
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (pesos[mid].fecha <= fecha) { kg = pesos[mid].kg; lo = mid + 1 } else hi = mid - 1
    }
    return kg
  }
}

const esDiaNormal = (dia: Sesion['dia']): dia is 1 | 2 | 3 => dia === 1 || dia === 2 || dia === 3

/** Magnitud comparable de una entrada de referencia (para confirmar un cambio de máquina) */
function fuerza(modo: Modo, e: Entrada | EntradaAsist, pc: number): number {
  if (modo === 'carga') return (e as Entrada).v
  if (modo === 'corporal') return 30 + (e as Entrada).v
  const signo = modo === 'lastre' ? 1 : -1
  const vs = (e as EntradaAsist).pares.map(([a, r]) => epley(pc + signo * a, r)).filter((v) => v > 0)
  return vs.length > 0 ? Math.max(...vs) : 0
}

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
  const esLastre = opciones.esLastre ?? esEjercicioLastre
  const tieneEquivalencia = opciones.tieneEquivalencia ?? (() => false)
  const pesoCorporal = opciones.pesoCorporal ?? (() => null)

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
  const estadoDe = (clave: string): EstadoEj => {
    let st = estado.get(clave)
    if (!st) { st = { carga: [], corporal: [], asistido: [], lastre: [], ayudaTop: [], cand: {} }; estado.set(clave, st) }
    return st
  }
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

    // Peso corporal por ejercicio asistido: el registrado o, sin registros,
    // K_ASIST × la ayuda máxima usada (robusta en la ventana, y la 2ª mayor de
    // toda la historia para que no se hunda al bajar la ayuda).
    // Mismo valor para hoy y para la referencia → misma ayuda y reps = R 1 exacto.
    const pcDia = new Map<string, number>()
    const ayudaMaxHoy = new Map<string, number>()
    const bwReal = pesoCorporal(fecha)
    for (const e of ejs) {
      if (pcDia.has(e.clave)) continue
      // Lastre: el peso registrado o el de por defecto (mismo para hoy y la referencia)
      if (!esAsistencia(e.nombre) && esLastre(e.nombre)) {
        pcDia.set(e.clave, bwReal !== null && Number.isFinite(bwReal) && bwReal > 0 ? bwReal : PESO_CORPORAL_DEFECTO)
        continue
      }
      if (!esAsistencia(e.nombre)) continue
      const A = ventana(estado.get(e.clave)?.asistido).flatMap((x) => x.pares.map(([a]) => a)).filter((a) => a > 0)
      let maxHoy = 0
      for (const e2 of ejs) if (e2.clave === e.clave) for (const s of e2.series) {
        const a = s.pesoKg === '' ? NaN : Number(s.pesoKg)
        const r = s.reps === '' ? NaN : Number(s.reps)
        if (a > 0 && r >= 1) { A.push(a); maxHoy = Math.max(maxHoy, a) }
      }
      if (maxHoy > 0) ayudaMaxHoy.set(e.clave, maxHoy)
      const robMax = A.length > 0 ? Math.max(...A.filter((a) => a <= K.T_ERRATA * mediana(A))) : 0
      const estimado = K.K_ASIST * Math.max(estado.get(e.clave)?.ayudaTop[1] ?? 0, robMax)
      const pc = bwReal !== null && Number.isFinite(bwReal) && bwReal > robMax ? bwReal : estimado
      // Sin ayudas ni registros (siempre 0 kg): el peso corporal se cancela en R
      pcDia.set(e.clave, pc > 0 ? pc : 1)
    }

    // 2) Evaluar cada serie frente a la referencia de su ejercicio
    const evals: SerieEval[] = []
    let alLimite = 0, noEvaluables = 0
    ejs.forEach((e, ie) => {
      const st = estado.get(e.clave)
      // Asistidos: también 0 kg (sin ayuda) es modo asistido, en continuidad
      // con la ayuda (a peso corporal puro las fórmulas son idénticas: pc se cancela)
      const asist = esAsistencia(e.nombre)
      const lastre = !asist && esLastre(e.nombre)
      const pc = pcDia.get(e.clave) ?? 1
      e.series.forEach((s, idx) => {
        const fede = e.ayudaFede && idx === e.series.length - 1
        const el = fede ? 1 : s.etiqueta ? (K.E_ETQ[s.etiqueta] ?? 0) : 0
        if (s.etiqueta === 'fallo' || s.etiqueta === 'rir0' || fede) alLimite++
        const r = s.reps === '' ? NaN : Number(s.reps)
        const kg = s.pesoKg === '' ? NaN : Number(s.pesoKg)
        if (!(Number.isFinite(r) && r >= 1 && r <= K.REPS_MAX && Number.isFinite(kg) && kg >= 0)) {
          noEvaluables++
          evals.push({ ie, modo: null, carga: null, kg: 0, reps: 0, R: null, rir: 0, w: 0, atipica: false, conRef: false, el })
          return
        }
        // Lastre: también 0 kg (peso corporal) es modo lastre, en continuidad
        const modo: Modo = asist ? 'asistido' : lastre ? 'lastre' : kg === 0 ? 'corporal' : 'carga'
        let ref: number | null = null
        let R: number | null = null
        let rir = 0
        let atipica = false
        let nVentana = 0
        let carga: number | null = null
        if (modo === 'corporal') {
          const win = ventana(st?.corporal)
          nVentana = win.length
          ref = refRobusta(win.map((x) => x.v))
          if (ref !== null) { R = (30 + r) / (30 + ref); rir = ref - r }
        } else {
          let vals: number[]
          if (modo === 'carga') {
            const win = ventana(st?.carga)
            nVentana = win.length
            carga = kg
            vals = win.map((x) => x.v)
          } else {
            const win = ventana(st?.[modo])
            nVentana = win.length
            carga = modo === 'lastre' ? pc + kg : pc - kg
            vals = win.map((x) => fuerza(modo, x, pc)).filter((v) => v > 0)
          }
          ref = refRobusta(vals)
          if (carga <= 0) atipica = true // ayuda ≥ peso corporal: errata
          else if (ref !== null) { R = epley(carga, r) / ref; rir = 30 * (ref / carga - 1) - r }
        }
        if (R !== null && R > K.R_HI) { atipica = true; R = null }
        const w = R !== null ? Math.min(1, nVentana / K.N_CONF) : 0
        evals.push({ ie, modo, carga, kg, reps: r, R, rir, w, atipica, conRef: ref !== null, el })
      })
    })

    // Series de APROXIMACIÓN: por debajo del 90 % de la carga más alta (no atípica)
    // del ejercicio y ANTES de la primera serie con esa carga (rampa/pirámide).
    // No cuentan para la cercanía al fallo (sí para el volumen). Las ligeras
    // DESPUÉS de la top (back-off, bajadas) sí cuentan. Con series rectas, todas.
    const topCarga = new Map<string, { carga: number; pos: number }>()
    evals.forEach((x, pos) => {
      if (x.modo === null || x.atipica || x.carga === null) return
      const uk = `${x.ie}|${x.modo}`
      const t = topCarga.get(uk)
      if (!t || x.carga > t.carga) topCarga.set(uk, { carga: x.carga, pos })
    })
    const pesada = (x: SerieEval, uk: string) => {
      const t = topCarga.get(uk)
      return x.atipica || x.carga === null || t === undefined || x.carga >= K.TRABAJO * t.carga
    }

    const unidades = new Map<string, Unidad>()
    const eFb: number[] = []
    const eLab: number[] = []
    const idxTrabajo = new Map<number, number>()
    for (let pos = 0; pos < evals.length; pos++) {
      const x = evals[pos]
      const i = idxTrabajo.get(x.ie) ?? 0
      if (x.modo === null) {
        idxTrabajo.set(x.ie, i + 1)
        eFb.push(K.NEUTRO)
        eLab.push(Math.max(K.NEUTRO, x.el))
        continue
      }
      const uk = `${x.ie}|${x.modo}`
      const u = unidades.get(uk) ?? { n: 0, w: x.w, Rtop: null, evaluables: 0, atipicas: 0, clave: ejs[x.ie].clave, modo: x.modo }
      unidades.set(uk, u)
      u.n++
      u.w = Math.max(u.w, x.w)
      if (x.R !== null) u.Rtop = Math.max(u.Rtop ?? -Infinity, x.R)
      if (x.conRef || x.atipica) { u.evaluables++; if (x.atipica) u.atipicas++ }

      const esPesada = pesada(x, uk)
      const deTrabajo = esPesada || pos > topCarga.get(uk)!.pos
      if (!deTrabajo && x.el === 0) continue
      let ef = K.NEUTRO
      if (x.R !== null) {
        const fatiga = K.FAT * Math.min(i, K.FAT_MAX)
        const rirAj = x.rir > 0 ? Math.max(0, x.rir - fatiga) : x.rir
        ef = x.w * cercania(rirAj) + (1 - x.w) * K.NEUTRO
      }
      if (deTrabajo) idxTrabajo.set(x.ie, i + 1)
      // Serie LIGERA etiquetada (aproximación, back-off o bajada al fallo):
      // cuenta solo por su etiqueta. Su estimación es poco fiable (Epley a baja
      // carga y la fatiga acumulada la dan como muy lejos del fallo) y, si
      // entrara, marcar "fallo" en una bajada podría BAJAR el día.
      if (esPesada || x.el === 0) eFb.push(ef)
      eLab.push(Math.max(ef, x.el))
    }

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
    if (atipicas > 0) notas.push(`${atipicas} serie${atipicas !== 1 ? 's' : ''} muy por encima de tu marca: no cuenta${atipicas !== 1 ? 'n' : ''} (¿error al teclear o máquina nueva? Si se repite en la próxima sesión, pasa a ser tu referencia).`)
    if (noEvaluables > 0) notas.push(`${noEvaluables} serie${noEvaluables !== 1 ? 's' : ''} sin kg o reps válidos: neutra${noEvaluables !== 1 ? 's' : ''}.`)

    out.set(fecha, {
      fecha, score, nivel: nivelDeScore(score), sesiones: sesDia.length, seriesEfectivas: S, componentes, notas,
    })

    // 4) Actualizar el estado DESPUÉS de puntuar el día (causalidad)
    type Agg = { clave: string; modo: Modo; v: number; vAt: number; pares: [number, number][]; paresAt: [number, number][]; pesadas: number; nAt: number }
    const agg = new Map<string, Agg>()
    for (const x of evals) {
      if (x.modo === null) continue
      const clave = ejs[x.ie].clave
      const k = `${clave}|${x.modo}`
      const a = agg.get(k) ?? { clave, modo: x.modo, v: -Infinity, vAt: -Infinity, pares: [], paresAt: [], pesadas: 0, nAt: 0 }
      agg.set(k, a)
      if (pesada(x, `${x.ie}|${x.modo}`)) a.pesadas++
      if (x.atipica && x.carga !== null && x.carga <= 0) continue // ayuda ≥ peso corporal: errata pura
      if (x.atipica) a.nAt++
      const v = x.modo === 'carga' ? epley(x.kg, x.reps) : x.reps
      if (x.atipica) { a.vAt = Math.max(a.vAt, v); a.paresAt.push([x.kg, x.reps]) }
      else { a.v = Math.max(a.v, v); a.pares.push([x.kg, x.reps]) }
    }
    for (const a of agg.values()) {
      const st = estadoDe(a.clave)
      const pc = pcDia.get(a.clave) ?? 1
      const pares = conPares(a.modo)
      // Candidata a nueva referencia solo si las atípicas son al menos la mitad de
      // las series pesadas (≥ 90 % de la top): [900, 90, 90] es una errata, pero
      // [aprox., 180, 180] o [aprox., aprox., 180] tras 90 kg es una máquina nueva
      const hayCand = a.nAt > 0 && 2 * a.nAt >= a.pesadas
      const hoyAt: Entrada | EntradaAsist | null = !hayCand ? null : pares
        ? { fecha, pares: a.paresAt }
        : { fecha, v: a.vAt }
      const cand = st.cand[a.modo]
      // Una errata no se repite; un cambio de máquina/régimen sí: series muy por
      // encima en DOS sesiones SEGUIDAS del ejercicio y a nivel parecido → nueva
      // referencia (la candidata se borra en cuanto hay una sesión sin ellas)
      const confirma = hoyAt !== null && cand !== undefined && (() => {
        const f0 = fuerza(a.modo, cand, pc), f1 = fuerza(a.modo, hoyAt, pc)
        return f0 > 0 && f1 / f0 >= 1 / K.T_ERRATA && f1 / f0 <= K.T_ERRATA
      })()
      if (confirma) {
        if (conPares(a.modo)) st[a.modo] = [cand as EntradaAsist, { fecha, pares: [...a.pares, ...a.paresAt] }]
        else st[a.modo as 'carga' | 'corporal'] = [cand as Entrada, { fecha, v: Math.max(a.v, a.vAt) }]
        delete st.cand[a.modo]
      } else {
        if (hoyAt) {
          if (conPares(a.modo)) st.cand[a.modo] = hoyAt as EntradaAsist
          else st.cand[a.modo as 'carga' | 'corporal'] = hoyAt as Entrada
        } else delete st.cand[a.modo]
        if (conPares(a.modo)) { if (a.pares.length > 0) pushMax(st[a.modo], { fecha, pares: a.pares }, K.N_REF) }
        else if (a.v > -Infinity) pushMax(st[a.modo as 'carga' | 'corporal'], { fecha, v: a.v }, K.N_REF)
      }
    }
    for (const [clave, maxHoy] of ayudaMaxHoy) {
      const st = estadoDe(clave)
      st.ayudaTop = [...st.ayudaTop, maxHoy].sort((a, b) => b - a).slice(0, 2)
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
