// Tests de lógica pura — bundle con rolldown y ejecutar con node (ver memoria / changelog 2.2.7)
import { normalizarNombre, nombreCanonico, matchesEjercicio } from './src/utils/normalizar'
import { serieConDatos } from './src/types/models'
import { DEFAULT_EJERCICIOS, esConfigPorDefecto } from './src/store/defaultData'
import { grupoDeEjercicio } from './src/utils/gruposMusculares'
import { factorEquivalencia, tieneEquivalencia, aReferencia, aGimnasio, factorDesdePareja, redondearPeso, sesionAReferencia, historialAReferencia } from './src/utils/equivalencias'
import type { Sesion } from './src/types/models'
import { calcularVolumenSemanal, lunesDe } from './src/utils/volumenSemanal'
import { analizarProgresion, evaluarDeload } from './src/utils/progresion'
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
