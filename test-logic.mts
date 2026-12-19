// Tests de lógica pura — bundle con rolldown y ejecutar con node (ver memoria / changelog 2.2.7)
import { normalizarNombre, nombreCanonico, matchesEjercicio } from './src/utils/normalizar'
import { serieConDatos } from './src/types/models'
import { DEFAULT_EJERCICIOS, esConfigPorDefecto } from './src/store/defaultData'
import { grupoDeEjercicio } from './src/utils/gruposMusculares'
import { factorEquivalencia, tieneEquivalencia, aReferencia, aGimnasio, factorDesdePareja, redondearPeso, sesionAReferencia, historialAReferencia } from './src/utils/equivalencias'
import type { Sesion } from './src/types/models'
import { calcularVolumenSemanal, lunesDe } from './src/utils/volumenSemanal'
import { analizarProgresion, evaluarDeload } from './src/utils/progresion'
import { calcularIntensidadDias, nivelDeScore, tonoDeScore, CORTES_TONO, crearPesoCorporal, MODELO_INTENSIDAD_VERSION } from './src/utils/intensidad'
import { decidirSesionActiva, prepararSesionParaCerrar, fusionarHistorial, sesionTieneDatos, sesionTerminada, claveContenidoSesion, HORAS_SESION_ABANDONADA } from './src/utils/cierreSesion'
import { ColaSync, type OpCola, type OpEjercicio, type OpSesion, type OpCompletar } from './src/services/colaSync'

let fallos = 0
function check(desc: string, cond: boolean) {
  console.log(`${cond ? 'OK ' : 'FAIL'}  ${desc}`)
  if (!cond) fallos++
}

// ── normalizarNombre ─────────────────────────────────────────────────────────
check("normalizar '  Bíceps  ' → 'biceps'", normalizarNombre('  Bíceps  ') === 'biceps')
check("normalizar 'Abdominales ' → 'abdominales'", normalizarNombre('Abdominales ') === 'abdominales')
check("normalizar 'Prensa 45º' conserva º", normalizarNombre('Prensa 45º') === 'prensa 45º')

// ── nombreCanonico (alias) ───────────────────────────────────────────────────
check("canon 'Hip thrust' → 'hiptrust'", nombreCanonico('Hip thrust') === 'hiptrust')
check("canon 'Hip Thrust' → 'hiptrust'", nombreCanonico('Hip Thrust') === 'hiptrust')
check("canon 'HipTrust' → 'hiptrust'", nombreCanonico('HipTrust') === 'hiptrust')
check("canon 'Biceps' → 'biceps con barra fija'", nombreCanonico('Biceps') === 'biceps con barra fija')
check("canon 'Prensa 45º' → 'prensa 45'", nombreCanonico('Prensa 45º') === 'prensa 45')
check("canon 'Prensa 45°' → 'prensa 45'", nombreCanonico('Prensa 45°') === 'prensa 45')
check("canon 'Presa de pierna' → 'press de pierna'", nombreCanonico('Presa de pierna') === 'press de pierna')

// ── matchesEjercicio ─────────────────────────────────────────────────────────
const ej = (nombreSnapshot: string) => ({ ejercicioId: 'hist-sintetico', nombreSnapshot })
check('match por ID exacto', matchesEjercicio({ ejercicioId: 'cfg1', nombreSnapshot: 'X' }, 'cfg1', 'Y'))
check("match normalizado 'Triceps con soga' ~ 'Tríceps con soga'", matchesEjercicio(ej('Triceps con soga'), 'cfg1', 'Tríceps con soga'))
check("match alias 'Hip thrust' ~ 'HipTrust'", matchesEjercicio(ej('Hip thrust'), 'cfg1', 'HipTrust'))
check("match alias 'Hiptrust' ~ 'Hip Thrust' (config default)", matchesEjercicio(ej('Hiptrust'), 'cfg1', 'Hip Thrust'))
check("match alias 'Biceps' ~ 'Bíceps con barra fija'", matchesEjercicio(ej('Biceps'), 'cfg1', 'Bíceps con barra fija'))
check("match alias 'Pecho inclinado' ~ 'Pecho inclinado mancuernas'", matchesEjercicio(ej('Pecho inclinado'), 'cfg1', 'Pecho inclinado mancuernas'))
check("match alias 'Prensa 45º' ~ 'Prensa 45'", matchesEjercicio(ej('Prensa 45º'), 'cfg1', 'Prensa 45'))
check("match alias 'Abdominales ' ~ 'Abdominales'", matchesEjercicio(ej('Abdominales '), 'cfg1', 'Abdominales'))
check("NO match 'Remo' ~ 'Press militar'", !matchesEjercicio(ej('Remo'), 'cfg1', 'Press militar'))
check("NO match 'Oblicuos polea' ~ 'Oblicuos en polea' (sin alias definido)", !matchesEjercicio(ej('Oblicuos polea'), 'cfg1', 'Oblicuos en polea'))
check('NO match con snapshot vacío', !matchesEjercicio(ej(''), 'cfg1', 'Remo'))

// ── serieConDatos ────────────────────────────────────────────────────────────
check('serie 7 reps × 0 kg (peso corporal) → válida', serieConDatos({ numero: 1, reps: 7, pesoKg: 0 }))
check('serie vacía → inválida', !serieConDatos({ numero: 1, reps: '', pesoKg: '' }))
check('serie 0 reps × 0 kg → inválida', !serieConDatos({ numero: 1, reps: 0, pesoKg: 0 }))
check('serie sin reps pero 50 kg → válida', serieConDatos({ numero: 1, reps: '', pesoKg: 50 }))

// ── esConfigPorDefecto ───────────────────────────────────────────────────────
check('config semilla → true', esConfigPorDefecto(DEFAULT_EJERCICIOS))
check('config semilla clonada (otros ids) → true', esConfigPorDefecto(DEFAULT_EJERCICIOS.map((e) => ({ ...e, id: 'otro-' + e.orden + e.dia }))))
const renombrada = DEFAULT_EJERCICIOS.map((e, i) => (i === 3 ? { ...e, nombre: 'Bíceps con barra fija' } : e))
check('config con un rename → false', !esConfigPorDefecto(renombrada))
check('config con ejercicio extra → false', !esConfigPorDefecto([...DEFAULT_EJERCICIOS, { ...DEFAULT_EJERCICIOS[0], id: 'x', nombre: 'Prensa 45', orden: 99 }]))
check('config parcial → false', !esConfigPorDefecto(DEFAULT_EJERCICIOS.slice(0, 10)))

// ── Selección de último entreno (misma lógica que EjercicioCard) ────────────
type S = { fecha: string; ejercicios: { ejercicioId: string; nombreSnapshot: string; completado: boolean; saltado?: boolean; series: { numero: number; reps: number | ''; pesoKg: number | '' }[] }[] }
const historial: S[] = [
  { fecha: '2026-08-12', ejercicios: [{ ejercicioId: 's1-Oblicuos en polea', nombreSnapshot: 'Oblicuos en polea', completado: true, series: [{ numero: 1, reps: '', pesoKg: '' }, { numero: 2, reps: '', pesoKg: '' }] }] },
  { fecha: '2026-08-01', ejercicios: [{ ejercicioId: 's2-Oblicuos en polea', nombreSnapshot: 'Oblicuos en polea', completado: true, series: [{ numero: 1, reps: 12, pesoKg: 80 }] }] },
]
const ordenado = [...historial].sort((a, b) => b.fecha.localeCompare(a.fecha))
const encontrados: string[] = []
for (const sesion of ordenado) {
  const e = sesion.ejercicios.find((x) => matchesEjercicio(x, 'default-d2-4', 'Oblicuos en polea') && x.completado && !x.saltado)
  if (e && e.series.some(serieConDatos)) encontrados.push(sesion.fecha)
}
check('último entreno salta la sesión vacía del 12/08 y elige la del 01/08', encontrados[0] === '2026-08-01')


// ── grupoDeEjercicio (nombres reales del historial de Rubén) ─────────────────
const esperado: Record<string, string> = {
  'Jalón al pecho': 'espalda', 'Peso muerto': 'espalda', 'Peso muerto libre': 'espalda', 'Remo': 'espalda', 'Dominadas': 'espalda',
  'Bíceps': 'brazos', 'Biceps': 'brazos', 'Bíceps con barra fija': 'brazos', 'Biceps martillo': 'brazos', 'Biceps martillo mancuernas': 'brazos',
  'Polea Bíceps': 'brazos', 'Curo de bíceps con mancuerna en banca': 'brazos', 'Triceps francés': 'brazos', 'Triceps con soga': 'brazos',
  'Triceps tras nuca a 1 brazo': 'brazos',
  'Press de pecho': 'pecho', 'Pecho inclinado': 'pecho', 'Pecho inclinado mancuernas': 'pecho', 'Pecho inclinado Máquina': 'pecho',
  'Cruces en polea': 'pecho', 'Mariposa': 'pecho', 'Aperturas': 'pecho', 'Pull over polea alta': 'pecho',
  'Press militar': 'hombro', 'Vuelos laterales': 'hombro', 'Vuelo lateral polea a 1 brazo': 'hombro', 'Vuelo frontal en polea': 'hombro',
  'Posteriores mariposa': 'hombro',
  'Extensión de cuádriceps': 'piernas', 'Extensión de pierna': 'piernas', 'Cuadriceps sillón': 'piernas', 'Prensa 45': 'piernas',
  'Prensa 45º': 'piernas', 'Press de pierna': 'piernas', 'Presa de pierna': 'piernas', 'Jaca': 'piernas', 'Sentadilla Hack': 'piernas',
  'Curl femoral acostado': 'piernas', 'Abductores': 'piernas', 'Aductores': 'piernas', 'HipTrust': 'piernas', 'Hip thrust': 'piernas',
  'Hiptrust': 'piernas', 'Subida al cajón / sentadilla': 'piernas',
  'Abdominales': 'abdomen', 'Abdominales ': 'abdomen', 'Oblicuos': 'abdomen', 'Oblicuos polea': 'abdomen', 'Oblicuos en polea': 'abdomen',
  'Hiperextensiones': 'espalda', 'Elevación de piernas': 'abdomen', 'Ejercicio raro XYZ': 'otros',
}
for (const [nombre, grupo] of Object.entries(esperado)) {
  check(`grupo '${nombre}' → ${grupo} (obtenido: ${grupoDeEjercicio(nombre)})`, grupoDeEjercicio(nombre) === grupo)
}

// ── Equivalencias entre gimnasios ────────────────────────────────────────────
const eq = { 'jalon al pecho': 1.25 }  // 100 kg ET = 80 kg FP
check('factor ET siempre 1', factorEquivalencia(eq, 'Jalón al pecho', 'entrenat') === 1)
check('factor sin gimnasio = 1', factorEquivalencia(eq, 'Jalón al pecho', undefined) === 1)
check('factor FP con equivalencia = 1.25', factorEquivalencia(eq, 'Jalón al pecho', 'fitnesspark') === 1.25)
check('factor FP sin equivalencia = 1 (peso libre)', factorEquivalencia(eq, 'Press de pecho', 'fitnesspark') === 1)
check('factor FP casa por alias (Jalon al pecho sin tilde)', factorEquivalencia(eq, 'Jalon al pecho', 'fitnesspark') === 1.25)
check('tieneEquivalencia', tieneEquivalencia(eq, 'Jalón al pecho', 'fitnesspark') && !tieneEquivalencia(eq, 'Press de pecho', 'fitnesspark') && !tieneEquivalencia(eq, 'Jalón al pecho', 'entrenat'))
check('80 kg FP → 100 kg ET', aReferencia(80, 1.25) === 100)
check('110 kg ET → 88 kg FP', aGimnasio(110, 1.25) === 88)
check('90 kg FP → 112.5 kg ET', aReferencia(90, 1.25) === 112.5)
check('factorDesdePareja(100, 80) = 1.25', factorDesdePareja(100, 80) === 1.25)
check('factorDesdePareja inválido → null', factorDesdePareja(0, 80) === null && factorDesdePareja(100, NaN) === null)
check('redondearPeso a 0.5', redondearPeso(63.7) === 63.5 && redondearPeso(64.26) === 64.5)
const sET: Sesion = { id: 'et', fecha: '2026-08-20', dia: 1, tipo: 'normal', sincronizado: true, ejercicios: [{ ejercicioId: 'a', nombreSnapshot: 'Jalón al pecho', completado: true, notaSesion: '', series: [{ numero: 1, reps: 12, pesoKg: 80 }] }] }
const sFP: Sesion = { ...sET, id: 'fp', gimnasio: 'fitnesspark', ejercicios: [{ ejercicioId: 'b', nombreSnapshot: 'Jalón al pecho', completado: true, notaSesion: '', series: [{ numero: 1, reps: 12, pesoKg: 60 }, { numero: 2, reps: '', pesoKg: '' }] }, { ejercicioId: 'c', nombreSnapshot: 'Press de pecho', completado: true, notaSesion: '', series: [{ numero: 1, reps: 10, pesoKg: 50 }] }] }
check('sesión ET no se toca (misma instancia)', sesionAReferencia(sET, eq) === sET)
const sFPref = sesionAReferencia(sFP, eq)
check('sesión FP: Jalón 60 → 75 kg ET', sFPref.ejercicios[0].series[0].pesoKg === 75)
check('sesión FP: serie vacía sigue vacía', sFPref.ejercicios[0].series[1].pesoKg === '')
check('sesión FP: Press de pecho sin equivalencia queda en 50', sFPref.ejercicios[1].series[0].pesoKg === 50)
check('sesión FP: el gimnasio se conserva', sFPref.gimnasio === 'fitnesspark')
check('historial sin nada que convertir → misma instancia', historialAReferencia([sET], eq) === [sET][0] ? true : historialAReferencia([sET], {})[0] === sET)
check('historial FP sin equivalencias → misma instancia', (() => { const h = [sFP]; return historialAReferencia(h, {}) === h })())
check('historial con FP convertido', historialAReferencia([sET, sFP], eq)[1].ejercicios[0].series[0].pesoKg === 75)

// ── Volumen semanal por grupo ────────────────────────────────────────────────
check('lunesDe domingo 2026-08-23 → 2026-08-17', lunesDe('2026-08-23') === '2026-08-17')
check('lunesDe lunes 2026-08-17 → sí mismo', lunesDe('2026-08-17') === '2026-08-17')
const mkSes = (id: string, fecha: string, ejercicios: [string, number, number, number][]): Sesion => ({ id, fecha, dia: 1, tipo: 'normal', sincronizado: true, ejercicios: ejercicios.map(([nombre, series, reps, kg], i) => ({ ejercicioId: id + '-' + i, nombreSnapshot: nombre, completado: true, notaSesion: '', series: Array.from({ length: series }, (_, n) => ({ numero: n + 1, reps, pesoKg: kg })) })) })
const histVol = [ mkSes('v1', '2026-08-18', [['Press de pecho', 4, 10, 60], ['Jalón al pecho', 3, 12, 80]]), mkSes('v2', '2026-08-20', [['Press militar', 3, 10, 20], ['Dominadas', 3, 7, 0]]), mkSes('v3', '2026-08-11', [['Press de pecho', 5, 10, 55]]) ]
const semanas = calcularVolumenSemanal(histVol, 2, '2026-08-23')
check('2 semanas, la última es la actual', semanas.length === 2 && semanas[1].esActual && semanas[1].inicio === '2026-08-17')
check('semana actual: pecho 4 series', semanas[1].porGrupo.pecho?.series === 4)
check('semana actual: espalda 3 (jalón) + 3 (dominadas) = 6', semanas[1].porGrupo.espalda?.series === 6)
check('semana actual: hombro 3 series', semanas[1].porGrupo.hombro?.series === 3)
check('semana actual: total 13', semanas[1].totalSeries === 13)
check('semana anterior: pecho 5', semanas[0].porGrupo.pecho?.series === 5 && semanas[0].totalSeries === 5)
check('tonelaje pecho actual = 4×10×60', semanas[1].porGrupo.pecho?.tonelaje === 2400)
check('label semana', semanas[1].label === '17–23 ago')

// ── Progresión / estancamiento ───────────────────────────────────────────────
const sesionesDe = (nombre: string, datos: [string, number, number][]): Sesion[] => datos.map(([fecha, reps, kg], i) => mkSes(nombre + i, fecha, [[nombre, 3, reps, kg]]))
const histProg = [ ...sesionesDe('Press banca', [['2026-07-01', 10, 60], ['2026-07-08', 10, 62.5], ['2026-07-15', 10, 65], ['2026-08-20', 10, 67.5]]), ...sesionesDe('Remo', [['2026-07-01', 10, 60], ['2026-07-22', 10, 60], ['2026-08-05', 10, 60], ['2026-08-12', 10, 60], ['2026-08-19', 10, 60]]), ...sesionesDe('Curl', [['2026-07-01', 10, 30], ['2026-07-08', 10, 30], ['2026-08-05', 10, 26], ['2026-08-12', 10, 26], ['2026-08-19', 10, 26]]), ...sesionesDe('Dominadas', [['2026-07-01', 6, 0], ['2026-07-08', 7, 0], ['2026-08-12', 8, 0], ['2026-08-19', 9, 0]]), ...sesionesDe('Prensa', [['2026-07-01', 10, 100], ['2026-08-19', 10, 105]]) ]
const analisis = analizarProgresion(histProg, '2026-08-23')
const por = (n: string) => analisis.find((a) => a.nombre === n)
check('Press banca progresando (último = mejor)', por('Press banca')?.estado === 'progresando')
check('Remo estancado (4 sesiones sin mejorar)', por('Remo')?.estado === 'estancado' && por('Remo')?.sesionesSinMejora === 4)
check('Curl en regresión (media3 < 93% del mejor)', por('Curl')?.estado === 'regresion')
check('Dominadas usa métrica reps y progresa', por('Dominadas')?.metrica === 'reps' && por('Dominadas')?.estado === 'progresando')
check('Prensa fuera (solo 2 sesiones)', por('Prensa') === undefined)
check('orden: regresión antes que estancado', analisis[0].estado === 'regresion' && analisis[1].estado === 'estancado')
const deload1 = evaluarDeload(analisis, '2026-08-23')
check('deload NO con 2 afectados', deload1.sugerir === false && deload1.afectados.length === 2)
const histProg2 = [...histProg, ...sesionesDe('Militar', [['2026-07-01', 10, 40], ['2026-07-22', 10, 40], ['2026-08-05', 10, 40], ['2026-08-12', 10, 40], ['2026-08-19', 10, 40]])]
const deload2 = evaluarDeload(analizarProgresion(histProg2, '2026-08-23'), '2026-08-23')
check('deload SÍ con 3 afectados recientes', deload2.sugerir === true && deload2.afectados.length === 3)
const deload3 = evaluarDeload(analizarProgresion(histProg2, '2026-10-01'), '2026-10-01')
check('deload NO si hace >21 días que no se entrenan', deload3.sugerir === false)

// ── Intensidad del día (heatmap del historial) ───────────────────────────────
{
  type SerieSpec = [reps: number | '', kg: number | '', etiqueta?: 'fallo' | 'rir0' | 'rir1']
  let seq = 0
  const ejI = (nombre: string, series: SerieSpec[], extra: Record<string, unknown> = {}) => ({
    ejercicioId: `i-${nombre}`, nombreSnapshot: nombre, notaSesion: '', completado: true,
    series: series.map(([reps, pesoKg, etiqueta], i) => ({ numero: i + 1, reps, pesoKg, ...(etiqueta ? { etiqueta } : {}) })),
    ...extra,
  })
  const sesI = (fecha: string, dia: Sesion['dia'], ejercicios: ReturnType<typeof ejI>[], extra: Partial<Sesion> = {}): Sesion =>
    ({ id: `int${String(++seq).padStart(4, '0')}`, fecha, dia, ejercicios, sincronizado: true, ...extra }) as Sesion
  const masDias = (iso: string, n: number) => {
    const [y, m, d] = iso.split('-').map(Number)
    const dt = new Date(y, m - 1, d + n)
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
  }
  const escalarKg = (h: Sesion[], k: number): Sesion[] => h.map((s) => ({ ...s, ejercicios: s.ejercicios.map((e) => ({ ...e, series: e.series.map((x) => ({ ...x, pesoKg: x.pesoKg === '' ? '' : Number(x.pesoKg) * k })) })) }))
  const calc = (h: Sesion[]) => calcularIntensidadDias(h)
  // Rutina: [nombre, kg base, reps]. Dominadas = ASISTIDAS (más kg = más fácil)
  const RUT: Record<1 | 2 | 3, [string, number, number][]> = {
    1: [['Jalón al pecho', 60, 10], ['Peso muerto', 90, 8], ['Remo', 55, 10], ['Bíceps', 25, 10], ['Polea Bíceps', 20, 12]],
    2: [['Press de pecho', 70, 8], ['Press militar', 40, 8], ['Tríceps francés', 25, 10], ['Cruces en polea', 15, 12], ['Hip Thrust', 100, 10]],
    3: [['Dominadas', 30, 8], ['Pecho inclinado', 22, 10], ['Bíceps martillo', 14, 10], ['Tríceps con soga', 25, 12], ['Vuelos laterales', 8, 12]],
  }
  type Opts = { f?: number; series?: number; et?: (i: number, s: number) => SerieSpec[2]; dReps?: number; caida?: number }
  // Sesión de un día: 3 series (reps, reps, reps−caida) al mismo kg; f = factor de carga (asistidas: ayuda / f)
  const tipo = (fecha: string, dia: 1 | 2 | 3, o: Opts = {}) => sesI(fecha, dia, RUT[dia].map(([nombre, kg, reps], i) => {
    const hoy = nombre === 'Dominadas' ? kg / (o.f ?? 1) : kg * (o.f ?? 1)
    const n = o.series ?? 3
    return ejI(nombre, Array.from({ length: n }, (_, s): SerieSpec => [
      Math.max(1, reps + (o.dReps ?? 0) - (s === n - 1 ? (o.caida ?? 1) : 0)), Math.round(hoy * 2) / 2, o.et?.(i, s),
    ]))
  }))
  // Historial PLANO: 6 semanas L-X-V repitiendo las mismas marcas, sin etiquetas
  const LUNES0 = '2026-03-02'
  const base: Sesion[] = []
  for (let w = 0; w < 6; w++) ([1, 2, 3] as const).forEach((d, k) => base.push(tipo(masDias(LUNES0, 7 * w + 2 * k), d)))
  const F = masDias(LUNES0, 7 * 6) // lunes de la semana 7
  const dia = (h: Sesion[], fecha = F) => calc(h).get(fecha)!

  // Anclas
  const normal = dia([...base, tipo(F, 1)])
  const flojo = dia([...base, tipo(F, 1, { f: 0.9 })])
  const mejora = dia([...base, tipo(F, 1, { dReps: 1 })])
  const descarga = dia([...base, tipo(F, 1, { f: 0.6, series: 2 })])
  const tecnica = dia([...base, tipo(F, 1, { f: 0.3 })])
  const conEt = (i: number, s: number): SerieSpec[2] => (s === 2 && i < 2 ? 'fallo' : undefined)
  const recordConEt = dia([...base, tipo(F, 1, { dReps: 1, et: conEt })])
  console.log(`   [intensidad] igual ${normal.score} · −10 % ${flojo.score} · +1 rep ${mejora.score} · +1 rep con 2 fallos ${recordConEt.score} · descarga ${descarga.score} · técnica 30 % ${tecnica.score}`)
  check('intensidad: repetir tus marcas → Intenso', normal.nivel === 3)
  const rir2 = dia([...base, tipo(F, 1, { dReps: -2 })])
  console.log(`   [intensidad] 2 reps en reserva en todo: ${rir2.score}`)
  check('intensidad: dejar 2 reps en reserva en todo → Moderado', rir2.nivel === 2)
  check('intensidad: un 10 % por debajo de tus marcas → Moderado', flojo.nivel === 2)
  check('intensidad: +1 rep en todo (récords) → Muy intenso', mejora.nivel === 4)
  check('intensidad: récords con series al fallo → Muy intenso y MÁS que sin etiquetas', recordConEt.nivel === 4 && recordConEt.score > mejora.score)
  check('intensidad: descarga (−40 % kg, 2 series) → Suave', descarga.nivel === 1)
  check('intensidad: día de técnica al 30 % → Suave (no "errata" neutra)', tecnica.nivel === 1)
  const trasTecnica = dia([...base, tipo(F, 1, { f: 0.3 }), tipo(masDias(F, 7), 1)], masDias(F, 7))
  check('intensidad: tras el día de técnica, repetir marcas sigue siendo Intenso', trasTecnica.score === dia([...base, tipo(masDias(F, 7), 1)], masDias(F, 7)).score)
  check('intensidad: orden descarga < flojo < normal < récord', descarga.score < flojo.score && flojo.score < normal.score && normal.score < mejora.score)

  // Causalidad: con todo el historial o solo hasta ese día, mismo resultado
  const largo = [...base, tipo(F, 1), tipo(masDias(F, 2), 2, { f: 1.2 }), tipo(masDias(F, 4), 3, { f: 0.7 })]
  const mLargo = calc(largo)
  check('intensidad: causal (prefijo = historial completo en cada día)', [...mLargo.keys()].every((f) => calc(largo.filter((s) => s.fecha <= f)).get(f)?.score === mLargo.get(f)?.score))
  // Autocalibrado: multiplicar todos los kg (p. ej. lb↔kg) no cambia nada
  check('intensidad: invariante a escala de kg (×2,2046 y ×0,5)', [2.2046, 0.5].every((k) => { const m = calc(escalarKg(largo, k)); return [...mLargo].every(([f, v]) => m.get(f)?.score === v.score) }))
  // Orden de llegada de las sesiones irrelevante
  const mRev = calc([...largo].reverse())
  check('intensidad: el orden de las sesiones no importa', [...mLargo].every(([f, v]) => mRev.get(f)?.score === v.score))

  // Etiquetas: quitarlas nunca sube y baja como mucho 10
  const conEtiquetas = [...base.slice(0, 9), ...base.slice(9).map((s) => ({ ...s, ejercicios: s.ejercicios.map((e, i) => ({ ...e, ayudaFede: i === 0, series: e.series.map((x, j) => (j === 2 ? { ...x, etiqueta: 'fallo' as const } : j === 1 ? { ...x, etiqueta: 'rir1' as const } : x)) })) }))]
  const sinEtiquetas = conEtiquetas.map((s) => ({ ...s, ejercicios: s.ejercicios.map((e) => ({ ...e, ayudaFede: false, series: e.series.map(({ etiqueta: _e, ...x }) => x) })) }))
  const mCon = calc(conEtiquetas), mSin = calc(sinEtiquetas)
  const deltas = [...mCon].map(([f, v]) => v.score - mSin.get(f)!.score)
  check(`intensidad: etiquetas suman entre 0 y 10 puntos y alguna suma (máx ${Math.max(...deltas)})`, deltas.every((d) => d >= 0 && d <= 10) && Math.max(...deltas) > 0)

  // Descarga −40 % en una rejilla de reps/series → siempre Suave
  let descargasOk = true
  for (const reps of [5, 8, 12, 15, 20]) for (const n of [3, 4]) {
    const rut = (fk: number, d: number) => [ejI('A', Array.from({ length: n }, (_, i): SerieSpec => [reps + d - i, 100 * fk])), ejI('B', Array.from({ length: n }, (_, i): SerieSpec => [reps + d - i, 30 * fk]))]
    const h: Sesion[] = []
    for (let w = 0; w < 6; w++) h.push(sesI(masDias(LUNES0, 3 * w), 1, rut(1, w % 2 ? -1 : 0)))
    const fx = masDias(LUNES0, 20)
    for (const d of [-1, Math.round(reps * 0.5)]) if (dia([...h, sesI(fx, 1, rut(0.6, d))], fx).nivel !== 1) descargasOk = false
  }
  check('intensidad: descarga −40 % (5-20 reps, 3-4 series, también con +50 % reps) → Suave', descargasOk)

  // Pierna vs brazos con el MISMO esfuerzo relativo (−5 % de sus marcas) → mismo score
  const usuario = (ejs: [string, number, number][], fk: number, fecha: string) => sesI(fecha, 1, ejs.map(([n, kg, r]) => ejI(n, [[r, kg * fk], [r, kg * fk], [r - 1, kg * fk]])))
  const piernas: [string, number, number][] = [['Prensa', 200, 10], ['Sentadilla hack', 120, 8], ['Curl femoral', 50, 12]]
  const brazos: [string, number, number][] = [['Bíceps martillo', 14, 10], ['Tríceps con soga', 25, 12], ['Polea Bíceps', 20, 12]]
  const hDe = (ejs: [string, number, number][]) => Array.from({ length: 6 }, (_, w) => usuario(ejs, 1, masDias(LUNES0, 7 * w)))
  const pierna = dia([...hDe(piernas), usuario(piernas, 0.95, F)])
  const brazo = dia([...hDe(brazos), usuario(brazos, 0.95, F)])
  console.log(`   [intensidad] pierna −5 % ${pierna.score} · brazos −5 % ${brazo.score}`)
  check('intensidad: pierna y brazos con igual esfuerzo relativo → mismo score (sin saturar)', pierna.score === brazo.score && pierna.score > 5 && pierna.score < 95)

  // Sesión 'extra' de un solo ejercicio aunque sea dura → no sale intensa
  const extra = dia([...base, sesI(F, 'extra', [ejI('Bíceps', [[11, 25], [10, 25], [9, 25, 'fallo']])])])
  console.log(`   [intensidad] extra 1 ejercicio duro ${extra.score}`)
  check('intensidad: extra de 1 ejercicio → Suave o Moderado', extra.nivel === 1 || extra.nivel === 2)

  // Primer día de la historia y meseta → neutro, siempre el mismo nivel
  const meseta = calc(Array.from({ length: 6 }, (_, w) => tipo(masDias(LUNES0, 7 * w), 1)))
  const nivMeseta = new Set([...meseta.values()].map((v) => v.nivel))
  console.log(`   [intensidad] meseta desde cero: ${[...meseta.values()].map((v) => v.score).join('/')}`)
  check('intensidad: primer día y meseta → mismo nivel (Intenso), sin extremos', nivMeseta.size === 1 && nivMeseta.has(3))

  // Dos sesiones el mismo día: se agregan y una extra corta no baja el día
  const doble = dia([...base, tipo(F, 1), sesI(F, 'extra', [ejI('Abdominales', [[15, 0], [15, 0], [12, 0]])])])
  check('intensidad: dos sesiones el mismo día se cuentan', doble.sesiones === 2)
  check('intensidad: añadir una extra corta no baja el día', doble.score >= normal.score - 2)
  // Sesión duplicada (mismo id dos veces, p. ej. por el pull) → se cuenta una
  const sDup = tipo(F, 1)
  check('intensidad: sesión duplicada por id se cuenta una vez', dia([...base, sDup, sDup]).sesiones === 1)

  // Asistidas: MÁS ayuda = MENOS intensidad (día 3 completo)
  const asis = (ayuda: number) => dia([...base, sesI(F, 3, [ejI('Dominadas', [[8, ayuda], [8, ayuda], [7, ayuda]]), ...tipo(F, 3).ejercicios.slice(1)])]).score
  const [a35, a30, a25] = [35, 30, 25].map(asis)
  console.log(`   [intensidad] dominadas ayuda 35/30/25 kg → ${a35}/${a30}/${a25}`)
  check('intensidad: dominadas — más asistencia puntúa menos', a35 < a30 && a30 < a25)

  // Erratas: 600 en vez de 60 no altera el día siguiente; tampoco en asistidas (300 en vez de 30)
  const errata = (h: Sesion[], s: Sesion, f2: string) => dia([...h, s, tipo(f2, 1)], f2).score
  const sig = masDias(F, 7)
  const conTypo = sesI(F, 1, [ejI('Jalón al pecho', [[10, 600], [10, 60], [9, 60]]), ...tipo(F, 1).ejercicios.slice(1)])
  check('intensidad: errata 600 kg no contamina el día siguiente', errata(base, conTypo, sig) === errata(base, tipo(F, 1), sig))
  const d3 = (f: string, ay: number) => sesI(f, 3, [ejI('Dominadas', [[8, ay], [8, 30], [7, 30]]), ...tipo(f, 3).ejercicios.slice(1)])
  const vie = masDias(F, 4), vie2 = masDias(F, 11)
  check('intensidad: errata en asistidas (300 kg) no contamina', dia([...base, d3(vie, 300), d3(vie2, 30)], vie2).score === dia([...base, d3(vie, 30), d3(vie2, 30)], vie2).score)
  // Cambio de máquina (×2 kg): neutro mientras no se confirma; si se repite en la
  // sesión siguiente es la nueva referencia y el ejercicio VUELVE A MEDIRSE
  // (+5 % sube el día, −10 % lo baja), también con series de aproximación o una sola serie top
  const sinPM = (f: string) => tipo(f, 1).ejercicios.filter((e) => e.nombreSnapshot !== 'Peso muerto')
  const variantesMaq: [string, (kg: number) => SerieSpec[]][] = [
    ['series rectas', (kg) => [[8, kg], [8, kg], [7, kg]]],
    ['con aproximación', (kg) => [[10, 100], [8, kg], [7, kg]]],
    ['aproximaciones + 1 serie top', (kg) => [[10, 100], [6, 140], [8, kg]]],
  ]
  for (const [nombreVar, series] of variantesMaq) {
    const maq = (f: string, kg = 180) => sesI(f, 1, [ejI('Peso muerto', series(kg)), ...sinPM(f)])
    // 2 sesiones en la máquina nueva (la 2ª confirma) y la 3ª ya se mide
    const fs = [0, 7].map((d) => masDias(F, d))
    const hMaq = [...base, ...fs.map((f) => maq(f))]
    const tras = masDias(F, 14)
    const igual = dia([...hMaq, maq(tras)], tras).score
    const mas5 = dia([...hMaq, maq(tras, 189)], tras).score
    const menos10 = dia([...hMaq, maq(tras, 162)], tras).score
    const primero = dia(hMaq, F)
    console.log(`   [intensidad] cambio de máquina ×2 (${nombreVar}): 1er día ${primero.score} · luego igual ${igual} · +5 % ${mas5} · −10 % ${menos10}`)
    check(`intensidad: cambio de máquina (${nombreVar}) → 1er día no es récord y luego +5 % sube, −10 % baja`, primero.nivel !== 4 && mas5 > igual && menos10 < igual)
  }
  // El cambio se confirma aunque la 2ª sesión en la máquina nueva varíe (+6 %): luego se mide
  {
    const maqR = (f: string, kg: number) => sesI(f, 1, [ejI('Peso muerto', [[8, kg], [8, kg], [7, kg]]), ...sinPM(f)])
    const h = [...base, maqR(F, 180), maqR(masDias(F, 7), 190)]
    const t = masDias(F, 14)
    const igual = dia([...h, maqR(t, 190)], t), menos10 = dia([...h, maqR(t, 171)], t)
    check('intensidad: cambio de máquina confirmado aunque la 2ª sesión suba un 6 %', !igual.notas.some((t) => t.includes('muy por encima')) && menos10.score < igual.score)
  }
  // …pero una errata que no se repite no cambia la referencia (600 → 60)
  const typoUnaVez = calc([...base, conTypo, tipo(sig, 1), tipo(masDias(sig, 7), 1)])
  check('intensidad: una errata aislada no pasa a ser la referencia', typoUnaVez.get(masDias(sig, 7))!.score === normal.score)

  // Fitness Park: con la equivalencia aplicada, mismo resultado que en Entrena-T
  const sesET = tipo(F, 1)
  const sesFP: Sesion = { ...sesET, id: 'fp1', gimnasio: 'fitnesspark', ejercicios: sesET.ejercicios.map((e) => ({ ...e, series: e.series.map((s) => ({ ...s, pesoKg: Number(s.pesoKg) / 1.25 })) })) }
  const eqv = Object.fromEntries(RUT[1].map(([n]) => [nombreCanonico(n), 1.25]))
  const conFactor = calcularIntensidadDias(historialAReferencia([...base, sesFP], eqv), { tieneEquivalencia: () => true }).get(F)!
  check('intensidad: sesión en Fitness Park con equivalencia = misma intensidad', Math.abs(conFactor.score - normal.score) <= 1)
  // Fitness Park SIN factor y máquinas un 20 % "más pesadas": ni récord falso ni descargas falsas después
  const fpSinFactor: Sesion = { ...sesET, id: 'fp2', gimnasio: 'fitnesspark', ejercicios: sesET.ejercicios.map((e) => ({ ...e, series: e.series.map((s) => ({ ...s, pesoKg: Number(s.pesoKg) * 1.2 })) })) }
  const hFP = [...base, fpSinFactor, tipo(sig, 1), tipo(masDias(sig, 7), 1)]
  const mFP = calc(hFP)
  console.log(`   [intensidad] FP sin factor ×1,2: ${mFP.get(F)!.score} → ET después: ${mFP.get(sig)!.score}, ${mFP.get(masDias(sig, 7))!.score}`)
  check('intensidad: otro gimnasio sin factor no da récord falso', mFP.get(F)!.nivel !== 4)
  check('intensidad: …ni hunde las sesiones siguientes en Entrena-T', mFP.get(sig)!.score === normal.score && mFP.get(masDias(sig, 7))!.score === normal.score)
  // 'dia' corrupto desde Supabase (Number('x') = NaN) no rompe el cálculo
  let sinExcepcion = true
  try { calc([...base, { ...tipo(F, 1), dia: NaN as unknown as 1 }]) } catch { sinExcepcion = false }
  check('intensidad: un dia corrupto (NaN) no lanza excepción', sinExcepcion)

  // ── Hallazgos de la auditoría ──────────────────────────────────────────────
  // Dominadas: la ayuda baja 2,5 kg cada 2 semanas de 30 a 0 → repetir = Intenso,
  // bajar = Muy intenso, 0 kg (sin ayuda) = récord, y nunca "¿error al teclear?"
  {
    const ay = [30, 30, 27.5, 27.5, 25, 25, 22.5, 22.5, 20, 20, 17.5, 17.5, 15, 15, 12.5, 12.5, 10, 10, 7.5, 7.5, 5, 5, 2.5, 2.5, 0, 0]
    const domin = (f: string, a: number) => sesI(f, 3, [ejI('Dominadas', [[8, a], [8, a], [7, a]]), ...tipo(f, 3).ejercicios.slice(1)])
    const hA = ay.map((a, i) => domin(masDias(LUNES0, 7 * i), a))
    for (const bw of [null, 78]) {
      const mA = calcularIntensidadDias(hA, { pesoCorporal: () => bw })
      const sc = hA.map((s) => mA.get(s.fecha)!)
      console.log(`   [intensidad] dominadas 30→0 kg (peso ${bw ?? 'estimado'}): ${ay.map((a, i) => `${a}${i > 0 && ay[i - 1] === a ? '=' : ''}→${sc[i].score}`).join(' ')}`)
      const repiten = sc.filter((_, i) => i > 2 && ay[i - 1] === ay[i])
      const bajan = sc.filter((_, i) => i > 2 && ay[i - 1] > ay[i])
      // (un récord en 1 de 5 ejercicios queda en el umbral de Muy intenso: se exige que destaque, no el nivel)
      check(`intensidad: dominadas (peso ${bw ?? 'estimado'}) — repetir la ayuda → Intenso; bajarla (también a 0 kg) destaca ≥ 4 puntos`,
        repiten.every((v) => v.nivel === 3) && bajan.every((v) => v.score >= Math.max(...repiten.map((r) => r.score)) + 4))
      check(`intensidad: dominadas (peso ${bw ?? 'estimado'}) — ninguna semana marcada como errata`, sc.every((v) => !v.notas.some((t) => t.includes('muy por encima'))))
    }
    // Historial solo con 5 kg de ayuda: con el peso registrado, pasar a 0 kg es un récord
    const solo5 = Array.from({ length: 6 }, (_, w) => domin(masDias(LUNES0, 7 * w), 5))
    const hito = masDias(LUNES0, 42)
    const pc = { pesoCorporal: () => 78 }
    const a0 = calcularIntensidadDias([...solo5, domin(hito, 0)], pc).get(hito)!
    const a5 = calcularIntensidadDias([...solo5, domin(hito, 5)], pc).get(hito)!
    console.log(`   [intensidad] 5 kg → 0 kg con peso registrado: ${a0.score} (repetir 5 kg: ${a5.score})`)
    check('intensidad: primera dominada sin ayuda (con peso registrado) → Muy intenso', a0.nivel === 4 && a0.score > a5.score)
  }
  // Peso corporal: último registro ≤ fecha (orden del store: más reciente primero), nunca uno posterior
  {
    const pc = crearPesoCorporal([
      { fecha: '2026-05-01', pesoKg: 76 }, { fecha: '2026-04-01', pesoKg: NaN }, { fecha: '2026-03-01', pesoKg: 80 }, { fecha: '2026-02-01', pesoKg: 0 },
    ])
    check('intensidad: peso corporal = último registro ≤ fecha (ignora 0/NaN, nunca uno posterior)',
      pc('2026-02-15') === null && pc('2026-03-01') === 80 && pc('2026-04-15') === 80 && pc('2026-05-02') === 76)
    // Invariante a escala también con peso corporal (lb ↔ kg)
    const largoD = [...base, sesI(F, 3, [ejI('Dominadas', [[8, 25], [8, 25], [7, 25]]), ...tipo(F, 3).ejercicios.slice(1)])]
    const m1 = calcularIntensidadDias(largoD, { pesoCorporal: () => 78 })
    check('intensidad: invariante a escala con peso corporal registrado', [2.2046, 0.5].every((k) => {
      const m = calcularIntensidadDias(escalarKg(largoD, k), { pesoCorporal: () => 78 * k })
      return [...m1].every(([f, v]) => m.get(f)?.score === v.score)
    }))
  }
  // Rampa / pirámide (40×12, 50×10, 60×8) repetida: a la altura de tus marcas = Intenso,
  // igual que las series rectas; las de aproximación no cuentan para la cercanía al fallo
  {
    const rutR: [string, number][] = [['Jalón al pecho', 60], ['Peso muerto', 90], ['Remo', 55], ['Bíceps', 25], ['Polea Bíceps', 20]]
    // bajada: 4ª serie al 70 % de la carga y 12 reps (sin etiqueta o al fallo)
    const sesR = (f: string, modo: 'rampa' | 'recta', k = 1, bajada?: 'sin' | 'fallo') => sesI(f, 1, rutR.map(([n, kg]) => ejI(n,
      ([...(modo === 'rampa' ? [[12, kg * 0.67 * k], [10, kg * 0.83 * k], [8, kg * k]] : [[8, kg * k], [8, kg * k], [7, kg * k]]),
        ...(bajada ? [[12, kg * 0.7 * k, bajada === 'fallo' ? 'fallo' : undefined]] : [])] as [number, number, SerieSpec[2]?][])
        .map(([r, x, e]) => [r, Math.round(x * 2) / 2, e] as SerieSpec))))
    const hR = (modo: 'rampa' | 'recta') => Array.from({ length: 7 }, (_, w) => sesR(masDias(LUNES0, 7 * w), modo))
    const fR = masDias(LUNES0, 49)
    const rampa = dia([...hR('rampa'), sesR(fR, 'rampa')], fR), recta = dia([...hR('recta'), sesR(fR, 'recta')], fR)
    const rampaDescarga = dia([...hR('rampa'), sesR(fR, 'rampa', 0.6)], fR)
    const bajadaSin = dia([...hR('rampa'), sesR(fR, 'rampa', 1, 'sin')], fR)
    const bajadaFallo = dia([...hR('rampa'), sesR(fR, 'rampa', 1, 'fallo')], fR)
    console.log(`   [intensidad] rampa ${rampa.score} · rectas ${recta.score} · rampa al 60 % ${rampaDescarga.score} · + bajada al 70 % ${bajadaSin.score} · + bajada al fallo ${bajadaFallo.score}`)
    check('intensidad: rampa a la altura de tus marcas → Intenso (igual que series rectas)', rampa.nivel === 3 && Math.abs(rampa.score - recta.score) <= 2)
    check('intensidad: rampa al 60 % → Suave', rampaDescarga.nivel === 1)
    check('intensidad: una bajada fácil sin etiqueta baja el día (estimada lejos del fallo)', bajadaSin.score < rampa.score)
    check('intensidad: marcar "fallo" en una bajada nunca baja el día (cuenta por su etiqueta)', bajadaFallo.score >= rampa.score && bajadaFallo.score > bajadaSin.score)
    // Una etiqueta nunca baja el día, tampoco en una serie de aproximación
    const aproxEt = dia([...hR('rampa'), sesI(fR, 1, sesR(fR, 'rampa').ejercicios.map((e) => ({ ...e, series: e.series.map((x, j) => (j === 0 ? { ...x, etiqueta: 'rir1' as const } : x)) })))], fR)
    check('intensidad: etiquetar una serie de aproximación sube el día (cuenta por su etiqueta)', aproxEt.score > rampa.score)
    // Las de aproximación no fatigan: rampa con la serie top 2 reps por debajo → Moderado, como las rectas
    const rampaMenos2 = dia([...hR('rampa'), sesI(fR, 1, sesR(fR, 'rampa').ejercicios.map((e) => ({ ...e, series: e.series.map((x, j) => (j === 2 ? { ...x, reps: Number(x.reps) - 2 } : x)) })))], fR)
    console.log(`   [intensidad] rampa con la top −2 reps: ${rampaMenos2.score}`)
    check('intensidad: rampa con la top 2 reps por debajo → Moderado (la aproximación no cuenta como fatiga)', rampaMenos2.nivel === 2)
  }
  // Cercanía al fallo aislada: misma serie top, pero las demás muy lejos del fallo → baja
  const lejos = dia([...base, tipo(F, 1, { caida: 4 })])
  const otrasLejos = dia([...base, sesI(F, 1, tipo(F, 1).ejercicios.map((e) => ({ ...e, series: e.series.map((x, j) => (j === 0 ? x : { ...x, reps: Number(x.reps) - 4 })) })))])
  console.log(`   [intensidad] misma serie top, resto 4 reps más lejos del fallo: ${otrasLejos.score} (normal ${normal.score})`)
  check('intensidad: misma carga top pero series lejos del fallo → baja (la cercanía cuenta)', otrasLejos.score < normal.score - 5 && lejos.score < normal.score)
  // Fatiga: la caída natural de 1 rep en la última serie (8/8/7) no penaliza frente a 8/8/8
  check('intensidad: 8/8/7 (fatiga normal) puntúa igual que 8/8/8', dia([...base, tipo(F, 1, { caida: 0 })]).score === normal.score)
  // Ayuda de Fede en la última serie → sube (es una serie al límite)
  const conFede = dia([...base, sesI(F, 1, tipo(F, 1, { dReps: -2 }).ejercicios.map((e, i) => ({ ...e, ayudaFede: i < 3 })))])
  check('intensidad: ayuda de Fede en la última serie sube el día', conFede.score > rir2.score)
  // Referencia robusta: una sesión un 40 % por encima (sin llegar a "errata") no hunde las siguientes
  const pico = sesI(F, 1, tipo(F, 1).ejercicios.map((e, i) => (i === 0 ? { ...e, series: e.series.map((x) => ({ ...x, pesoKg: Number(x.pesoKg) * 1.4 })) } : e)))
  check('intensidad: un pico aislado del 40 % no hunde las sesiones siguientes', dia([...base, pico, tipo(sig, 1)], sig).score === dia([...base, tipo(F, 1), tipo(sig, 1)], sig).score)
  // Pocas sesiones previas: un récord en la 2ª sesión de la historia cuenta menos que con historial
  const temprano = calc([tipo(LUNES0, 1), tipo(masDias(LUNES0, 7), 1, { f: 1.1 })]).get(masDias(LUNES0, 7))!
  const conHist = dia([...base, tipo(F, 1, { f: 1.1 })])
  console.log(`   [intensidad] +10 % en la 2ª sesión de la historia ${temprano.score} · con historial ${conHist.score}`)
  check('intensidad: con < 3 sesiones previas se encoge hacia neutro', temprano.score < conHist.score - 5)
  // Ventana de 120 días: tras 5 meses parado no se compara con marcas antiguas; a los 3 meses sí
  {
    const ultimo = base[base.length - 1].fecha
    const vuelta = (dias: number) => { const f = masDias(ultimo, dias); return dia([...base, tipo(f, 1, { f: 0.8 })], f) }
    const v150 = vuelta(150), v90 = vuelta(90)
    console.log(`   [intensidad] vuelta al 80 %: a los 90 días ${v90.score} (${v90.componentes[0].texto}) · a los 150 días ${v150.score} (${v150.componentes[0].texto})`)
    check('intensidad: ventana de 120 días (a los 150 sin referencia; a los 90 compara y baja)',
      v150.componentes[0].texto === 'sin referencias previas' && v90.componentes[0].texto !== 'sin referencias previas' && v90.score < v150.score)
  }
  // Etiquetas con tope: marcar "fallo" en TODO un día un 10 % por debajo sube, pero ≤ 10 puntos
  // (las etiquetas no pueden contradecir del todo a los kg y reps registrados)
  const flojoFallo = dia([...base, tipo(F, 1, { f: 0.9, et: () => 'fallo' })])
  console.log(`   [intensidad] −10 % todo "fallo": ${flojoFallo.score} (sin etiquetas ${flojo.score})`)
  check('intensidad: etiquetar "fallo" en un día flojo sube, pero como mucho 10 puntos', flojoFallo.score > flojo.score && flojoFallo.score - flojo.score <= 10)
  // Volumen de referencia = mediana: una sesión muy larga no hace "corta" a la siguiente normal
  const trasLarga = dia([...base, tipo(F, 1, { series: 5 }), tipo(sig, 1)], sig)
  check('intensidad: una sesión larga aislada no rebaja el volumen de las siguientes', trasLarga.score === normal.score)
  // Back-off tras la serie top: SÍ cuentan (solo se excluyen las de aproximación ANTES de la top)
  {
    const tb = (f: string, rb: number) => sesI(f, 1, [ejI('Sentadilla', [[5, 100], [rb, 80], [rb, 80], [rb, 80]]), ...sinPM(f).slice(0, 3)])
    const hB = Array.from({ length: 6 }, (_, w) => tb(masDias(LUNES0, 7 * w), 8))
    const duro = dia([...hB, tb(F, 11)]), facil = dia([...hB, tb(F, 5)])
    console.log(`   [intensidad] top 100×5 + back-off 3×11 @80 % ${duro.score} · 3×5 @80 % ${facil.score}`)
    check('intensidad: back-off cerca del fallo puntúa más que back-off fácil', duro.score > facil.score + 3)
  }
  // Erratas que NO deben convertirse en referencia (las sesiones normales siguen a tu nivel, sin notas)
  {
    const jal = (f: string, series: SerieSpec[]) => sesI(f, 1, [ejI('Jalón al pecho', series), ...tipo(f, 1).ejercicios.slice(1)])
    const dias4 = [0, 7, 14, 21].map((d) => masDias(F, d))
    const casos: [string, SerieSpec[][]][] = [
      ['errata, normal, errata, normal (no seguidas)', [[[10, 600], [10, 600], [9, 600]], [[10, 60], [10, 60], [9, 60]], [[10, 600], [10, 600], [9, 600]], [[10, 60], [10, 60], [9, 60]]]],
      ['una serie errónea en dos sesiones seguidas', [[[10, 600], [10, 60], [9, 60]], [[10, 60], [10, 600], [9, 60]], [[10, 60], [10, 60], [9, 60]], [[10, 60], [10, 60], [9, 60]]]],
      ['dos erratas seguidas a distinto nivel (600 y 900)', [[[10, 600], [10, 600], [9, 600]], [[10, 900], [10, 900], [9, 900]], [[10, 60], [10, 60], [9, 60]], [[10, 60], [10, 60], [9, 60]]]],
    ]
    for (const [lbl, ss] of casos) {
      const m = calc([...base, ...ss.map((x, i) => jal(dias4[i], x))])
      const normales = ss.map((x, i) => [x, dias4[i]] as const).filter(([x]) => x.every(([, kg]) => kg === 60)).map(([, f]) => m.get(f)!)
      check(`intensidad: no adopta erratas — ${lbl}`, normales.every((v) => v.score === normal.score && v.notas.length === 0 && v.componentes[0].texto === '100 % de tu mejor reciente'))
    }
  }
  // Dominadas: una errata en la PRIMERA sesión (300 en vez de 30, autorrellenada) no deja mal
  // el peso estimado: los cambios de ayuda posteriores puntúan igual que sin la errata
  {
    const ayudas = [30, 30, 30, 30, 25, 25, 35, 30, 20]
    const dom1 = (f: string, a: number) => sesI(f, 3, [ejI('Dominadas', [[8, a], [8, a], [7, a]]), ...tipo(f, 3).ejercicios.slice(1)])
    const fechas = ayudas.map((_, i) => masDias(LUNES0, 7 * i))
    const limpio = calc(ayudas.map((a, i) => dom1(fechas[i], a)))
    const conErrata = calc(ayudas.map((a, i) => dom1(fechas[i], i === 0 ? 300 : a)))
    console.log(`   [intensidad] ayuda ${ayudas.join('/')}: limpio ${fechas.map((f) => limpio.get(f)!.score).join(' ')} · 1ª sesión 300 ${fechas.map((f) => conErrata.get(f)!.score).join(' ')}`)
    check('intensidad: errata en la 1ª sesión de dominadas no envenena el peso estimado', fechas.slice(1).every((f) => conErrata.get(f)!.score === limpio.get(f)!.score))
    // Un peso registrado MENOR que la ayuda (errata en el peso) se ignora: se usa la estimación
    const h = ayudas.map((a, i) => dom1(fechas[i], a))
    const mBajo = calcularIntensidadDias(h, { pesoCorporal: () => 20 })
    check('intensidad: peso registrado menor que la ayuda se ignora', fechas.every((f) => mBajo.get(f)!.score === limpio.get(f)!.score))
  }
  // Más de 50 "reps" = segundos (plancha): no evaluable
  check('intensidad: más de 50 "reps" (segundos) → serie no evaluable', dia([...base, sesI(F, 1, [...tipo(F, 1).ejercicios, ejI('Plancha', [[60, 0], [45, 0]])])]).notas.some((t) => t.includes('sin kg o reps válidos')))

  // GOLDEN: valores exactos del modelo v${MODELO_INTENSIDAD_VERSION}. Si cambian, el mapa de TODO el
  // historial cambia de color: si es intencionado, actualizar aquí y subir MODELO_INTENSIDAD_VERSION.
  const golden = (v: { score: number; componentes: { valor: number }[] }) => [v.score, ...v.componentes.map((c) => c.valor)].join('/')
  const goldenV2 = { normal: '69/70/68/100', rir2: '57/56/57/100', flojo: '39/42/38/100', mejora: '93/100/89/100', descarga: '0/0/0/67', extra: '42/100/89/20' }
  const actual = { normal: golden(normal), rir2: golden(rir2), flojo: golden(flojo), mejora: golden(mejora), descarga: golden(descarga), extra: golden(extra) }
  const distintos = Object.entries(goldenV2).filter(([k, v]) => actual[k as keyof typeof actual] !== v)
  if (distintos.length > 0) console.log(`   [intensidad] golden cambiados (score/carga/cercanía/volumen): ${distintos.map(([k, v]) => `${k} ${v} → ${actual[k as keyof typeof actual]}`).join(' · ')}`)
  check(`intensidad: golden del modelo v${MODELO_INTENSIDAD_VERSION} (score y componentes exactos)`, MODELO_INTENSIDAD_VERSION === 2 && distintos.length === 0)

  // Sin datos: sesión sin series válidas → nivel null; día sin entreno no aparece
  check('intensidad: sesión sin series con datos → nivel null', dia([...base, sesI(F, 1, [ejI('Remo', [['', ''], ['', '']])])]).nivel === null)
  check('intensidad: día sin entreno no aparece en el mapa', !calc(base).has(F))
  check('intensidad: umbrales fijos 30/60/75', nivelDeScore(29) === 1 && nivelDeScore(30) === 2 && nivelDeScore(59) === 2 && nivelDeScore(60) === 3 && nivelDeScore(74) === 3 && nivelDeScore(75) === 4)

  // Tonos del mapa: 8, de claro (0) a oscuro (7), 2 por nivel y siempre dentro de su nivel
  const scores = Array.from({ length: 101 }, (_, i) => i)
  const tonos = scores.map(tonoDeScore)
  check('tono: de 0 a 7 y no baja nunca al subir el score', tonos[0] === 0 && tonos[100] === 7 && tonos.every((t, i) => i === 0 || t >= tonos[i - 1]))
  check('tono: los 8 tonos se usan', new Set(tonos).size === 8)
  check('tono: cae dentro de su nivel (nivel = tono/2 + 1)', scores.every((x) => Math.floor(tonoDeScore(x) / 2) + 1 === nivelDeScore(x)))
  check('tono: cortes 15/30/45/60/68/75/88', CORTES_TONO.join('/') === '15/30/45/60/68/75/88' && tonoDeScore(14) === 0 && tonoDeScore(15) === 1 && tonoDeScore(67) === 4 && tonoDeScore(68) === 5 && tonoDeScore(87) === 6 && tonoDeScore(88) === 7)
}

// ── Cierre de sesión (v2.7.2): sesión colgada tras cerrar la app en el resumen ──
const H = 3_600_000
const serieOk = (n: number) => ({ numero: n, reps: 10 as number | '', pesoKg: 50 as number | '' })
const serieVacia = (n: number) => ({ numero: n, reps: '' as number | '', pesoKg: '' as number | '' })
const ejS = (id: string, completado: boolean, series: ReturnType<typeof serieOk>[], saltado = false) =>
  ({ ejercicioId: id, nombreSnapshot: 'Ej ' + id, completado, saltado, notaSesion: '', series })
const sesionDe = (id: string, fecha: string, ejercicios: ReturnType<typeof ejS>[]): Sesion =>
  ({ id, fecha, dia: 1, tipo: 'normal', sincronizado: false, ejercicios })

const terminada = sesionDe('t1', '2026-12-18', [ejS('a', true, [serieOk(1), serieOk(2)]), ejS('b', true, [serieOk(1)])])
const aMedias   = sesionDe('m1', '2026-12-18', [ejS('a', true, [serieOk(1)]), ejS('b', false, [serieOk(1), serieVacia(2)]), ejS('c', false, [serieVacia(1)])])
const vacia     = sesionDe('v1', '2026-12-18', [ejS('a', false, [serieVacia(1)]), ejS('b', false, [serieVacia(1)])])
const ahora = Date.UTC(2026, 11, 19, 9, 0)
check('terminada = todos completados', sesionTerminada(terminada) && !sesionTerminada(aMedias))
check('sesión vacía no tiene datos', !sesionTieneDatos(vacia) && sesionTieneDatos(aMedias))
check('arranque + sesión terminada (app cerrada en el resumen) → cerrar', decidirSesionActiva(terminada, { momento: 'arranque', ahora, ultimaActividad: ahora - 10 * 60_000, hoy: '2026-12-19' }) === 'cerrar')
check('regreso + terminada hace 10 min (volvió de WhatsApp) → mantener (sigue el resumen)', decidirSesionActiva(terminada, { momento: 'regreso', ahora, ultimaActividad: ahora - 10 * 60_000, hoy: '2026-12-19' }) === 'mantener')
check(`regreso + terminada hace ${HORAS_SESION_ABANDONADA} h → cerrar`, decidirSesionActiva(terminada, { momento: 'regreso', ahora, ultimaActividad: ahora - HORAS_SESION_ABANDONADA * H, hoy: '2026-12-19' }) === 'cerrar')
check('a medias, activa hace 20 min → mantener (entrenando)', decidirSesionActiva(aMedias, { momento: 'arranque', ahora, ultimaActividad: ahora - 20 * 60_000, hoy: '2026-12-19' }) === 'mantener')
check('a medias, abandonada 13 h → cerrar (guardar lo hecho)', decidirSesionActiva(aMedias, { momento: 'arranque', ahora, ultimaActividad: ahora - 13 * H, hoy: '2026-12-19' }) === 'cerrar')
check('vacía y abandonada → descartar', decidirSesionActiva(vacia, { momento: 'arranque', ahora, ultimaActividad: ahora - 13 * H, hoy: '2026-12-19' }) === 'descartar')
check('sin registro de actividad (versión anterior): de ayer → cerrar', decidirSesionActiva(aMedias, { momento: 'regreso', ahora, ultimaActividad: null, hoy: '2026-12-19' }) === 'cerrar')
check('sin registro de actividad: de hoy → mantener', decidirSesionActiva({ ...aMedias, fecha: '2026-12-19' }, { momento: 'regreso', ahora, ultimaActividad: null, hoy: '2026-12-19' }) === 'mantener')
check('pasada medianoche entrenando (actividad hace 5 min) → mantener', decidirSesionActiva(aMedias, { momento: 'arranque', ahora, ultimaActividad: ahora - 5 * 60_000, hoy: '2026-12-19' }) === 'mantener')

const preparada = prepararSesionParaCerrar(aMedias)
check('preparar: ejercicio a medias con datos → completado (no se pierde)', preparada.ejercicios[1].completado === true && !preparada.ejercicios[1].saltado)
check('preparar: ejercicio sin tocar → saltado', preparada.ejercicios[2].completado === true && preparada.ejercicios[2].saltado === true)
check('preparar: ya completados intactos', preparada.ejercicios[0] === aMedias.ejercicios[0])
check('preparar: queda pendiente de subir', preparada.sincronizado === false)

const remotaParcial: Sesion = { ...terminada, sincronizado: true, ejercicios: [terminada.ejercicios[0]] }
const otraRemota: Sesion = { ...terminada, id: 'r2', sincronizado: true }
const localSync: Sesion = { ...terminada, id: 'ls', sincronizado: true }
const fus = fusionarHistorial([terminada, localSync], [remotaParcial, otraRemota])
check('fusión: local pendiente gana a su copia remota a medias', fus.filter((s) => s.id === 't1').length === 1 && fus.find((s) => s.id === 't1')!.ejercicios.length === 2)
check('fusión: remotas nuevas entran', fus.some((s) => s.id === 'r2'))
check('fusión: local ya subida que Supabase no tiene → fuera (Supabase manda)', !fus.some((s) => s.id === 'ls'))
check('fusión: local sincronizada se sustituye por la remota', fusionarHistorial([{ ...terminada, sincronizado: true }], [remotaParcial]).find((s) => s.id === 't1')!.ejercicios.length === 1)
check('clave de contenido cambia si cambia una serie', claveContenidoSesion(terminada) !== claveContenidoSesion({ ...terminada, ejercicios: [ejS('a', true, [serieOk(1), { numero: 2, reps: 11, pesoKg: 50 }]), terminada.ejercicios[1]] }))

// ── Cola de sincronización (v2.7.2) ──────────────────────────────────────────
const warnOriginal = console.warn
console.warn = () => {}
function crearCola(opts: { falla?: (op: OpCola) => boolean; demoraMs?: number; online?: () => boolean } = {}) {
  let almacen: unknown[] = []
  const ejecutadas: string[] = []
  const subidas: string[] = []
  let enVuelo = 0
  let maxEnVuelo = 0
  const ejecutar = async (op: OpCola) => {
    enVuelo++; maxEnVuelo = Math.max(maxEnVuelo, enVuelo)
    await new Promise((r) => setTimeout(r, opts.demoraMs ?? 1))
    enVuelo--
    if (opts.falla?.(op)) throw new Error('sin cobertura')
    ejecutadas.push(op.type + ':' + op.id)
  }
  let n = 0
  const cola = new ColaSync(
    { leer: () => JSON.parse(JSON.stringify(almacen)), guardar: (ops) => { almacen = JSON.parse(JSON.stringify(ops)) } },
    { ejercicio: (op: OpEjercicio) => ejecutar(op), sesion: (op: OpSesion) => ejecutar(op), completar: (op: OpCompletar) => ejecutar(op) },
    { alSubirSesion: (id) => subidas.push(id), online: opts.online, nuevaVersion: () => 'v' + (++n) },
  )
  return { cola, ejecutadas, subidas, maxEnVuelo: () => maxEnVuelo, setAlmacen: (a: unknown[]) => { almacen = a } }
}
const info = (id: string) => ({ id, fecha: '2026-12-18', dia: 1 as const, gimnasio: undefined })
const ejDe = (id: string) => ejS(id, true, [serieOk(1)])

{ // Bug viejo: lo encolado mientras se vaciaba la cola se borraba al terminar
  const t = crearCola({ demoraMs: 20 })
  t.cola.encolarEjercicio('u1', info('S'), ejDe('a'))
  const vaciado = t.cola.vaciar()
  await new Promise((r) => setTimeout(r, 5))
  t.cola.encolarEjercicio('u1', info('S'), ejDe('b'))   // se guarda otro ejercicio mientras sube el primero
  await vaciado
  check('cola: ejercicio guardado durante otra subida NO se pierde', t.ejecutadas.includes('ejercicio:S-b') && t.cola.ops().length === 0)
  check('cola: nunca dos subidas a la vez', t.maxEnVuelo() === 1)
}
{ // Bug viejo: tras 3 fallos la op se descartaba
  let caido = true
  const t = crearCola({ falla: () => caido })
  t.cola.encolarEjercicio('u1', info('S'), ejDe('a'))
  for (let i = 0; i < 6; i++) await t.cola.vaciar()
  check('cola: 6 fallos seguidos y la op sigue en la cola', t.cola.ops().length === 1 && t.cola.ops()[0].retries === 6)
  caido = false
  await t.cola.vaciar()
  check('cola: al volver la cobertura se sube', t.ejecutadas.includes('ejercicio:S-a') && t.cola.ops().length === 0)
}
{ // Orden por sesión: si falla una op de S, las siguientes de S esperan; las de T no
  const t = crearCola({ falla: (op) => op.id === 'S-a' })
  t.cola.encolarEjercicio('u1', info('S'), ejDe('a'))
  t.cola.encolarEjercicio('u1', info('S'), ejDe('b'))
  t.cola.encolarEjercicio('u1', info('T'), ejDe('c'))
  await t.cola.vaciar()
  check('cola: tras fallar S-a, S-b espera (no se adelanta)', !t.ejecutadas.includes('ejercicio:S-b'))
  check('cola: otra sesión sigue subiendo', t.ejecutadas.includes('ejercicio:T-c'))
}
{ // Subida completa: sustituye lo pendiente de la sesión y marca sincronizada al acabar
  const t = crearCola()
  t.cola.encolarEjercicio('u1', info('t1'), ejDe('a'))   // ejercicio de la misma sesión, aún sin subir
  const r1 = t.cola.encolarSesion('u1', terminada, 'k1')
  check('cola: subida completa encolada', r1 === 'encolada' && t.cola.ops().length === 1 && t.cola.ops()[0].type === 'sesion')
  check('cola: misma subida otra vez → ya-en-cola', t.cola.encolarSesion('u1', terminada, 'k1') === 'ya-en-cola')
  check('cola: completar con subida completa pendiente → cubierta', t.cola.encolarCompletar('u1', terminada) === 'cubierta')
  await t.cola.vaciar()
  check('cola: al subirla avisa para marcarla sincronizada', t.subidas.includes('t1'))
  check('cola: Cerrar sin cambios tras subir en el resumen → ya-subida (no resube)', t.cola.encolarSesion('u1', terminada, 'k1') === 'ya-subida')
  check('cola: con cambios → se vuelve a subir', t.cola.encolarSesion('u1', terminada, 'k2') === 'encolada')
}
{ // Sustituida mientras subía: no se marca sincronizada con datos viejos
  const t = crearCola({ demoraMs: 20 })
  t.cola.encolarSesion('u1', terminada, 'k1')
  const vaciado = t.cola.vaciar()
  await new Promise((r) => setTimeout(r, 5))
  t.cola.encolarSesion('u1', terminada, 'k2')
  await vaciado
  check('cola: la versión nueva también se sube', t.ejecutadas.filter((e) => e === 'sesion:sesion-t1').length === 2 && t.cola.ops().length === 0)
  check('cola: solo se marca sincronizada tras la versión final', t.subidas.length === 1)
}
{ // Sin conexión: no gasta intentos
  const t = crearCola({ online: () => false })
  t.cola.encolarEjercicio('u1', info('S'), ejDe('a'))
  await t.cola.vaciar()
  check('cola: offline no intenta ni descarta', t.ejecutadas.length === 0 && t.cola.ops()[0].retries === 0)
}
{ // Formato de la cola anterior (sin v ni sesionId) sigue funcionando
  const t = crearCola()
  t.setAlmacen([{ id: 'S-a', type: 'ejercicio', usuarioId: 'u1', sesion: { ...terminada, id: 'S' }, ejercicio: ejDe('a'), retries: 2 }, { basura: true }])
  check('cola: op antigua leída (y basura ignorada)', t.cola.ops().length === 1 && t.cola.ops()[0].sesionId === 'S')
  await t.cola.vaciar()
  check('cola: op antigua subida', t.ejecutadas.includes('ejercicio:S-a') && t.cola.ops().length === 0)
}
console.warn = warnOriginal

console.log(fallos === 0 ? '\nTODOS LOS TESTS PASAN' : `\n${fallos} TESTS FALLAN`)
process.exit(fallos === 0 ? 0 : 1)
