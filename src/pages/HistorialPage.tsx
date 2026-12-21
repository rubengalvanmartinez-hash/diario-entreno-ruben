import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Flame, FileText } from 'lucide-react'
import { useShallow } from 'zustand/shallow'
import { useFitLogStore } from '../store/useFitLogStore'
import { useHistorialRef } from '../hooks/useHistorialRef'
import { GIMNASIO_REFERENCIA, type Sesion } from '../types/models'
import { ResumenSesion, DIA_NOMBRE } from './SesionPage'
import {
  calcularIntensidadDias,
  crearPesoCorporal,
  NIVELES_INTENSIDAD,
  nivelDeScore,
  tonoDeScore,
  type IntensidadDia,
  type NivelIntensidad,
  type TonoIntensidad,
} from '../utils/intensidad'
import { nombreCanonico } from '../utils/normalizar'
import { reclasificarDominadasAsistidas } from '../utils/asistencia'

// ── Utilidades de fecha (todo en fecha local, formato ISO YYYY-MM-DD) ─────────

function isoLocal(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function fmtCorta(iso: string): string {
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}

/** Índice absoluto de mes: año·12 + mes (0-11). Facilita la aritmética de rangos. */
type MesIdx = number
const mesIdxDe = (d: Date): MesIdx => d.getFullYear() * 12 + d.getMonth()
const mesIdxDeIso = (iso: string): MesIdx => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1
const anioDe = (i: MesIdx) => Math.floor(i / 12)
const mesDe = (i: MesIdx) => i % 12

const MESES       = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const MESES_LARGO = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const DIAS_SEMANA = ['L', 'M', 'X', 'J', 'V', 'S', 'D']
const DIAS_LARGO  = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

/** Celdas del mes (lunes primero): null = hueco antes del día 1 o tras el último. */
function celdasMes(i: MesIdx): (string | null)[] {
  const y = anioDe(i), m = mesDe(i)
  const primero = new Date(y, m, 1)
  const hueco = (primero.getDay() + 6) % 7 // 0 = lunes
  const nDias = new Date(y, m + 1, 0).getDate()
  const celdas: (string | null)[] = Array.from({ length: hueco }, () => null)
  for (let d = 1; d <= nDias; d++) celdas.push(isoLocal(new Date(y, m, d)))
  while (celdas.length % 7 !== 0) celdas.push(null)
  return celdas
}

// ── Rangos ────────────────────────────────────────────────────────────────────

type Rango = '1m' | '3m' | '6m' | '1a'
const RANGOS: { id: Rango; label: string; meses: number }[] = [
  { id: '1m', label: 'Mes',     meses: 1 },
  { id: '3m', label: '3 meses', meses: 3 },
  { id: '6m', label: '6 meses', meses: 6 },
  { id: '1a', label: '1 año',   meses: 12 },
]
const MESES_DE: Record<Rango, number> = { '1m': 1, '3m': 3, '6m': 6, '1a': 12 }

// ── Colores de intensidad ─────────────────────────────────────────────────────
// De CLARO (suave) a OSCURO (muy intenso), 8 tonos (2 por nivel, ver
// tonoDeScore). Rampa OKLCH de un solo tono que va de crema a rojo (39° de
// giro), con la luminosidad equiespaciada (ΔL ≈ 0,066 entre tonos vecinos,
// ≥ 0,06 para que se distingan en las celdas pequeñas de la vista anual). El
// más oscuro queda a 2,5:1 del fondo de la tarjeta (#18181b) y es muy
// saturado, para que "muy intenso" no se confunda con "sin entreno" (gris).
// Texto zinc-950 sobre los 4 claros y blanco sobre los 4 oscuros (por APCA).

const COLOR_TONO: Record<TonoIntensidad, { bg: string; text: string }> = {
  0: { bg: 'bg-[#fee7cc]', text: 'text-zinc-950' },
  1: { bg: 'bg-[#ffca96]', text: 'text-zinc-950' },
  2: { bg: 'bg-[#ffab60]', text: 'text-zinc-950' },
  3: { bg: 'bg-[#ff8710]', text: 'text-zinc-950' },
  4: { bg: 'bg-[#ea6f07]', text: 'text-white' },
  5: { bg: 'bg-[#d55704]', text: 'text-white' },
  6: { bg: 'bg-[#c03d01]', text: 'text-white' },
  7: { bg: 'bg-[#aa2202]', text: 'text-white' },
}
const TONOS: TonoIntensidad[] = [0, 1, 2, 3, 4, 5, 6, 7]
const NIVELES: NivelIntensidad[] = [1, 2, 3, 4]
/** Los 2 tonos de cada nivel (bajo, alto) */
const tonosDeNivel = (nv: NivelIntensidad): [TonoIntensidad, TonoIntensidad] =>
  [((nv - 1) * 2) as TonoIntensidad, ((nv - 1) * 2 + 1) as TonoIntensidad]
const CL_VACIO   = 'bg-zinc-800/60 text-zinc-500'
const CL_FUTURO  = 'bg-zinc-950/40 text-zinc-800'
/** Sesión registrada pero sin series con datos: no se puede evaluar */
const CL_SINDATO = 'bg-zinc-700 text-zinc-300'

function claseDia(info: IntensidadDia | undefined, futuro: boolean): string {
  if (!info) return futuro ? CL_FUTURO : CL_VACIO
  if (info.nivel === null) return CL_SINDATO
  const c = COLOR_TONO[tonoDeScore(info.score)]
  return `${c.bg} ${c.text}`
}

function textoNivel(info: IntensidadDia): string {
  return info.nivel === null ? 'sin datos para evaluar' : `${NIVELES_INTENSIDAD[info.nivel].nombre} (${info.score}/100)`
}

// ── Página ────────────────────────────────────────────────────────────────────

export default function HistorialPage() {
  const navigate = useNavigate()
  // Historial en kg de referencia (Entrena-T): récords, progresos e intensidad
  const historialRef = useHistorialRef()
  // Historial "crudo" (kg reales de cada gimnasio) para mostrar las series
  const historialCrudo = useFitLogStore(useShallow((s) => s.historialSesiones))
  const equivalencias = useFitLogStore(useShallow((s) => s.equivalencias))
  const registrosPeso = useFitLogStore(useShallow((s) => s.registrosPeso))

  const [rango, setRango] = useState<Rango>('1m')
  // Desplazamiento hacia atrás en bloques del tamaño del rango (0 = el actual)
  const [offset, setOffset] = useState(0)
  const [diaSel, setDiaSel] = useState<string | null>(null)
  const [sesionSel, setSesionSel] = useState<Sesion | null>(null)

  const hoyIso = isoLocal(new Date())
  const mesActual = mesIdxDe(new Date())

  // Intensidad de cada día: una pasada causal sobre TODO el historial (no
  // depende del rango visible, así un día no cambia de color al cambiar de vista)
  const intensidad = useMemo(() => calcularIntensidadDias(historialRef, {
    // Solo un factor válido (finito > 0) convierte a kg de Entrena-T, igual que
    // factorEquivalencia; sin él, cada gimnasio se compara solo consigo mismo
    tieneEquivalencia: (nombre, gimnasio) => {
      if (gimnasio === GIMNASIO_REFERENCIA) return false
      const f = equivalencias[nombreCanonico(nombre)]
      return typeof f === 'number' && Number.isFinite(f) && f > 0
    },
    // Peso corporal para las Dominadas asistidas (último registro ≤ fecha)
    pesoCorporal: crearPesoCorporal(registrosPeso),
  }), [historialRef, equivalencias, registrosPeso])

  // Sesiones agrupadas por fecha (sin duplicados por id, como la intensidad)
  const porFecha = useMemo(() => {
    const map = new Map<string, Sesion[]>()
    const vistos = new Set<string>()
    for (const s of historialCrudo) {
      if (vistos.has(s.id)) continue
      vistos.add(s.id)
      const lista = map.get(s.fecha) ?? []
      lista.push(s)
      map.set(s.fecha, lista)
    }
    return map
  }, [historialCrudo])

  const primerMes = useMemo(() => {
    let min: string | null = null
    for (const s of historialCrudo) if (!min || s.fecha < min) min = s.fecha
    return min ? mesIdxDeIso(min) : mesActual
  }, [historialCrudo, mesActual])

  // Meses visibles (del más antiguo al más reciente)
  const n = MESES_DE[rango]
  const ultimoMes = mesActual - offset * n
  const meses = useMemo(
    () => Array.from({ length: n }, (_, k) => ultimoMes - (n - 1) + k),
    [n, ultimoMes],
  )
  const hayAnterior = meses[0] > primerMes

  const rangoTexto = rango === '1m'
    ? `${MESES_LARGO[mesDe(ultimoMes)]} ${anioDe(ultimoMes)}`
    : `${MESES[mesDe(meses[0])]} ${anioDe(meses[0])} – ${MESES[mesDe(ultimoMes)]} ${anioDe(ultimoMes)}`

  // Estadísticas del rango visible: días, sesiones, reparto por nivel y media
  const stats = useMemo(() => {
    const desde = `${anioDe(meses[0])}-${String(mesDe(meses[0]) + 1).padStart(2, '0')}-01`
    const hastaIdx = meses[meses.length - 1] + 1
    const hasta = `${anioDe(hastaIdx)}-${String(mesDe(hastaIdx) + 1).padStart(2, '0')}-01`
    const porNivel: Record<NivelIntensidad, number> = { 1: 0, 2: 0, 3: 0, 4: 0 }
    const porTono: Record<TonoIntensidad, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 }
    let dias = 0, sesiones = 0, sinDatos = 0, suma = 0, evaluados = 0
    for (const [fecha, info] of intensidad) {
      if (fecha < desde || fecha >= hasta) continue
      dias++
      sesiones += info.sesiones
      if (info.nivel === null) { sinDatos++; continue }
      porNivel[info.nivel]++
      porTono[tonoDeScore(info.score)]++
      suma += info.score
      evaluados++
    }
    const media = evaluados > 0 ? Math.round(suma / evaluados) : null
    return { dias, sesiones, sinDatos, porNivel, porTono, evaluados, media }
  }, [intensidad, meses])

  const sesionesDia = diaSel ? (porFecha.get(diaSel) ?? []) : []

  const limpiarSeleccion = () => { setDiaSel(null); setSesionSel(null) }

  const cambiarRango = (r: Rango) => {
    if (r === rango) return
    // Mantener visible el último mes que se estaba mirando
    const atras = mesActual - ultimoMes
    setRango(r)
    setOffset(Math.floor(atras / MESES_DE[r]))
    limpiarSeleccion()
  }

  // En las vistas de varios meses, tocar un mes lo amplía
  const ampliarMes = (i: MesIdx) => {
    setRango('1m')
    setOffset(mesActual - i)
    limpiarSeleccion()
  }

  const mover = (delta: number) => {
    setOffset((o) => Math.max(0, o + delta))
    limpiarSeleccion()
  }

  // Al elegir un día se muestra primero su intensidad (el informe es una capa a
  // pantalla completa y la taparía); desde ahí se abre el informe
  const elegirDia = (iso: string) => {
    if ((porFecha.get(iso) ?? []).length === 0) return
    setDiaSel(iso)
    setSesionSel(null)
  }
  const detalleRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (diaSel) detalleRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [diaSel])

  // Historial previo para el informe: SOLO sesiones anteriores a la fecha consultada
  const historialPrevio = useMemo(() => {
    if (!sesionSel) return []
    return historialRef.filter((s) => s.fecha < sesionSel.fecha && s.id !== sesionSel.id)
  }, [historialRef, sesionSel])
  // La sesión del informe, con sus Dominadas antiguas con asistencia leídas como
  // "Dominadas asistidas" (igual que historialPrevio) y sus kg tal cual se apuntaron
  const sesionInforme = useMemo(
    () => (sesionSel ? reclasificarDominadasAsistidas(historialCrudo).find((s) => s.id === sesionSel.id) ?? sesionSel : null),
    [historialCrudo, sesionSel],
  )

  const cerrarInforme = () => setSesionSel(null)

  const infoSel = diaSel ? intensidad.get(diaSel) : undefined

  return (
    <div className="px-4 pt-6 pb-36 max-w-lg mx-auto flex flex-col gap-4">
      {/* Cabecera */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => navigate(-1)}
          className="size-9 flex items-center justify-center rounded-xl bg-zinc-900 text-zinc-300 active:bg-zinc-800"
          aria-label="Volver"
        >
          <ChevronLeft size={20} />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-black text-white leading-tight">Historial de entrenos</h1>
          <p className="text-xs text-zinc-500">
            {rango === '1m' ? 'Color = intensidad del día · toca un día para ver el detalle' : 'Color = intensidad del día · toca un mes para ampliarlo'}
          </p>
        </div>
        <span className="size-9 rounded-xl bg-orange-500/10 text-orange-400 flex items-center justify-center">
          <Flame size={18} />
        </span>
      </div>

      {/* Filtro de rango */}
      <div className="grid grid-cols-4 gap-1 bg-zinc-900 border border-zinc-800 rounded-2xl p-1" role="group" aria-label="Rango del mapa">
        {RANGOS.map((r) => (
          <button
            key={r.id}
            aria-pressed={r.id === rango}
            onClick={() => cambiarRango(r.id)}
            className={[
              'py-2 rounded-xl text-xs font-bold transition-colors',
              r.id === rango ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 active:bg-zinc-800',
            ].join(' ')}
          >
            {r.label}
          </button>
        ))}
      </div>

      {/* Navegación del rango */}
      <div className="flex items-center justify-between bg-zinc-900 border border-zinc-800 rounded-2xl px-2 py-2">
        <button
          onClick={() => mover(1)}
          disabled={!hayAnterior}
          className="size-9 flex items-center justify-center rounded-xl text-zinc-300 active:bg-zinc-800 disabled:opacity-20"
          aria-label="Periodo anterior"
        >
          <ChevronLeft size={18} />
        </button>
        <div className="text-center min-w-0">
          <p className="text-sm font-bold text-white tabular-nums capitalize">{rangoTexto}</p>
          <p className="text-[11px] text-zinc-500">
            {stats.dias} día{stats.dias !== 1 ? 's' : ''} entrenado{stats.dias !== 1 ? 's' : ''}
            {stats.sesiones !== stats.dias ? ` · ${stats.sesiones} sesiones` : ''}
            {stats.media !== null ? ` · media ${NIVELES_INTENSIDAD[nivelDeScore(stats.media)].nombre.toLowerCase()} (${stats.media})` : ''}
          </p>
        </div>
        <button
          onClick={() => mover(-1)}
          disabled={offset === 0}
          className="size-9 flex items-center justify-center rounded-xl text-zinc-300 active:bg-zinc-800 disabled:opacity-20"
          aria-label="Periodo siguiente"
        >
          <ChevronRight size={18} />
        </button>
      </div>

      {/* Mapa de intensidad */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-3">
        {rango === '1m' ? (
          <MesGrande
            mes={meses[0]}
            intensidad={intensidad}
            hoyIso={hoyIso}
            diaSel={diaSel}
            onDia={elegirDia}
          />
        ) : (
          <div className={['grid gap-x-3 gap-y-4', rango === '1a' ? 'grid-cols-3' : 'grid-cols-2'].join(' ')}>
            {meses.map((i) => (
              <MesMini
                key={i}
                mes={i}
                intensidad={intensidad}
                hoyIso={hoyIso}
                compacto={rango === '1a'}
                onClick={() => ampliarMes(i)}
              />
            ))}
          </div>
        )}

        <Reparto stats={stats} />
      </div>

      {/* Intensidad del día elegido (+ acceso al informe) */}
      {diaSel && infoSel && (
        <div ref={detalleRef} className="flex flex-col gap-2 scroll-mb-28">
          <DetalleIntensidad fecha={diaSel} info={infoSel} />
          {sesionesDia.length === 1 && (
            <button
              onClick={() => setSesionSel(sesionesDia[0])}
              className="flex items-center justify-center gap-2 rounded-2xl bg-zinc-100 text-zinc-950 py-3 text-sm font-bold active:scale-[0.98] transition-transform"
            >
              <FileText size={16} /> Ver informe del entreno
            </button>
          )}
        </div>
      )}

      {/* Selector cuando un día tiene varias sesiones */}
      {diaSel && sesionesDia.length > 1 && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800">
            <p className="text-sm font-bold text-white">{fmtCorta(diaSel)} · {sesionesDia.length} sesiones</p>
            <p className="text-[11px] text-zinc-500">Elige cuál quieres ver</p>
          </div>
          <ul className="divide-y divide-zinc-800/60">
            {sesionesDia.map((s) => {
              const completados = s.ejercicios.filter((e) => e.completado && !e.saltado)
              return (
                <li key={s.id}>
                  <button
                    onClick={() => setSesionSel(s)}
                    className="w-full flex items-center justify-between px-4 py-3 text-left active:bg-zinc-800"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-white">{DIA_NOMBRE[String(s.dia)] ?? 'Sesión'}</p>
                      <p className="text-[11px] text-zinc-500 truncate">
                        {completados.map((e) => e.nombreSustituido ?? e.nombreSnapshot).join(' · ') || 'Sin ejercicios'}
                      </p>
                    </div>
                    <ChevronRight size={16} className="text-zinc-600 shrink-0" />
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {/* Sin datos */}
      {historialCrudo.length === 0 && (
        <p className="text-center text-sm text-zinc-500 py-6">
          Todavía no hay entrenos guardados. Cuando completes una sesión aparecerá aquí.
        </p>
      )}

      {/* Informe del día (mismo componente que el resumen de fin de sesión) */}
      {sesionInforme && (
        <ResumenSesion
          key={sesionInforme.id}
          sesion={sesionInforme}
          historialPrevio={historialPrevio}
          diaNombre={DIA_NOMBRE[String(sesionInforme.dia)] ?? 'Sesión'}
          hayObjetivoSuperado={false}
          onFinalizar={cerrarInforme}
          onSeguir={cerrarInforme}
          modoHistorial
        />
      )}
    </div>
  )
}

// ── MesGrande (vista "Mes": días con número, se pueden tocar) ────────────────

function MesGrande({
  mes, intensidad, hoyIso, diaSel, onDia,
}: {
  mes: MesIdx
  intensidad: Map<string, IntensidadDia>
  hoyIso: string
  diaSel: string | null
  onDia: (iso: string) => void
}) {
  const celdas = celdasMes(mes)
  return (
    <div>
      <div className="grid grid-cols-7 gap-1.5 mb-1.5">
        {DIAS_SEMANA.map((d) => (
          <span key={d} className="text-center text-[10px] font-bold text-zinc-600 uppercase">{d}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1.5">
        {celdas.map((iso, k) => {
          if (!iso) return <span key={`h${k}`} aria-hidden className="aspect-square" />
          const info = intensidad.get(iso)
          const esHoy = iso === hoyIso
          const sel = iso === diaSel
          const nSes = info?.sesiones ?? 0
          return (
            <button
              key={iso}
              onClick={() => onDia(iso)}
              disabled={!info}
              className={[
                'relative aspect-square rounded-lg flex items-center justify-center',
                'text-[12px] font-bold tabular-nums transition-transform',
                info ? 'active:scale-95' : 'cursor-default',
                claseDia(info, iso > hoyIso),
                // Un solo anillo: la selección manda sobre "hoy"
                sel ? 'ring-2 ring-sky-300 ring-offset-2 ring-offset-zinc-900'
                  : esHoy ? 'ring-2 ring-white ring-offset-2 ring-offset-zinc-900' : '',
              ].join(' ')}
              aria-label={`${fmtCorta(iso)}${esHoy ? ' (hoy)' : ''}${info ? `, ${textoNivel(info)}${nSes > 1 ? `, ${nSes} sesiones` : ''}` : ''}`}
              title={info ? textoNivel(info) : undefined}
            >
              {Number(iso.slice(8, 10))}
              {nSes > 1 && (
                <span className="absolute bottom-0.5 right-1 text-[8px] font-black opacity-90">×{nSes}</span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ── MesMini (vistas 3/6/12 meses: tocar el mes lo amplía) ────────────────────

function MesMini({
  mes, intensidad, hoyIso, compacto, onClick,
}: {
  mes: MesIdx
  intensidad: Map<string, IntensidadDia>
  hoyIso: string
  compacto: boolean
  onClick: () => void
}) {
  const celdas = celdasMes(mes)
  let dias = 0
  const porNivel: Record<NivelIntensidad, number> = { 1: 0, 2: 0, 3: 0, 4: 0 }
  for (const iso of celdas) {
    const info = iso ? intensidad.get(iso) : undefined
    if (!info) continue
    dias++
    if (info.nivel !== null) porNivel[info.nivel]++
  }
  // Para lectores de pantalla: el reparto de intensidad, no solo el recuento
  const reparto = NIVELES.filter((n) => porNivel[n] > 0)
    .reverse()
    .map((n) => `${porNivel[n]} ${NIVELES_INTENSIDAD[n].nombre.toLowerCase()}`)
    .join(', ')
  return (
    <button
      onClick={onClick}
      className="flex flex-col gap-1 text-left rounded-xl active:bg-zinc-800/60 p-0.5"
      aria-label={`${MESES_LARGO[mesDe(mes)]} ${anioDe(mes)}: ${dias} día${dias !== 1 ? 's' : ''} entrenado${dias !== 1 ? 's' : ''}${reparto ? ` (${reparto})` : ''}. Ampliar`}
    >
      <span className="flex items-baseline justify-between gap-1 px-0.5">
        <span className={['font-bold text-zinc-300 capitalize', compacto ? 'text-[10px]' : 'text-xs'].join(' ')}>
          {MESES[mesDe(mes)]} <span className="text-zinc-600 font-semibold">{String(anioDe(mes)).slice(2)}</span>
        </span>
        <span className={['text-zinc-500 tabular-nums', compacto ? 'text-[9px]' : 'text-[10px]'].join(' ')}>{dias}d</span>
      </span>
      <span className={['grid grid-cols-7 w-full', compacto ? 'gap-[2px]' : 'gap-[3px]'].join(' ')} aria-hidden>
        {celdas.map((iso, k) => {
          if (!iso) return <span key={`h${k}`} className="aspect-square" />
          const info = intensidad.get(iso)
          return (
            <span
              key={iso}
              className={[
                'aspect-square',
                compacto ? 'rounded-[2px]' : 'rounded-[3px]',
                claseDia(info, iso > hoyIso),
                iso === hoyIso ? 'ring-1 ring-white' : '',
              ].join(' ')}
            />
          )
        })}
      </span>
    </button>
  )
}

// ── Reparto por nivel (hace también de leyenda) ──────────────────────────────

function Reparto({ stats }: {
  stats: { evaluados: number; sinDatos: number; porNivel: Record<NivelIntensidad, number>; porTono: Record<TonoIntensidad, number> }
}) {
  const total = stats.evaluados
  return (
    <div className="mt-4 flex flex-col gap-2">
      {total > 0 && (
        <div className="flex h-2.5 w-full gap-[2px] rounded-full overflow-hidden" aria-hidden>
          {TONOS.filter((t) => stats.porTono[t] > 0).map((t) => (
            <span
              key={t}
              className={COLOR_TONO[t].bg}
              style={{ width: `${(stats.porTono[t] / total) * 100}%` }}
            />
          ))}
        </div>
      )}
      <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-zinc-400">
        {NIVELES.map((nv) => (
          <li key={nv} className="flex items-center gap-1.5">
            <span className="flex shrink-0 gap-px" aria-hidden>
              {tonosDeNivel(nv).map((t) => <span key={t} className={['h-2.5 w-2 first:rounded-l-sm last:rounded-r-sm', COLOR_TONO[t].bg].join(' ')} />)}
            </span>
            <span className="truncate">{NIVELES_INTENSIDAD[nv].nombre}</span>
            <span className="ml-auto tabular-nums font-semibold text-zinc-300">{stats.porNivel[nv]}</span>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-1.5 text-[10px] text-zinc-500">
        <span>Menos intenso</span>
        <span className="flex gap-[2px]" aria-hidden>
          {TONOS.map((t) => <span key={t} className={['size-2.5 rounded-sm', COLOR_TONO[t].bg].join(' ')} />)}
        </span>
        <span>Más intenso</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-500">
        <span className="flex items-center gap-1"><span className="size-2.5 rounded-sm bg-zinc-800" /> sin entreno</span>
        {stats.sinDatos > 0 && (
          <span className="flex items-center gap-1"><span className="size-2.5 rounded-sm bg-zinc-700" /> sin datos ({stats.sinDatos})</span>
        )}
        <span className="flex items-center gap-2 ml-0.5"><span className="size-2.5 rounded-sm ring-2 ring-white ring-offset-1 ring-offset-zinc-900" />hoy</span>
      </div>
    </div>
  )
}

// ── Detalle de la intensidad de un día ───────────────────────────────────────

function DetalleIntensidad({ fecha, info }: { fecha: string; info: IntensidadDia }) {
  const [y, m, d] = fecha.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  const dow = DIAS_LARGO[dt.getDay()]
  const titulo = `${dow[0].toUpperCase()}${dow.slice(1)} ${d} de ${MESES_LARGO[m - 1]}`
  if (info.nivel === null) {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl px-4 py-3">
        <p className="text-sm font-bold text-white">{titulo}</p>
        <p className="text-xs text-zinc-500">Sesión registrada sin series con datos: no se puede valorar la intensidad.</p>
      </div>
    )
  }
  const nv = NIVELES_INTENSIDAD[info.nivel]
  const c = COLOR_TONO[tonoDeScore(info.score)]
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl px-4 py-3 flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className={['size-11 rounded-xl flex items-center justify-center text-base font-black tabular-nums shrink-0', c.bg, c.text].join(' ')}>
          {info.score}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-bold text-white">{titulo}</p>
          <p className="text-xs text-zinc-400"><span className="font-bold text-zinc-200">{nv.nombre}</span> · {nv.descripcion}</p>
        </div>
      </div>
      <ul className="flex flex-col gap-1.5">
        {info.componentes.map((comp) => (
          <li key={comp.id} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className="text-zinc-300 font-semibold">{comp.nombre}</span>
              <span className="text-zinc-400 tabular-nums font-semibold">{comp.valor}</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden" aria-hidden>
              <div className="h-full rounded-full bg-zinc-400" style={{ width: `${Math.max(2, Math.min(100, comp.valor))}%` }} />
            </div>
            <span className="text-[11px] text-zinc-500 leading-snug">{comp.texto}</span>
          </li>
        ))}
      </ul>
      {info.notas.length > 0 && (
        <ul className="text-[11px] text-zinc-500 list-disc pl-4">
          {info.notas.map((t, k) => <li key={k}>{t}</li>)}
        </ul>
      )}
    </div>
  )
}
