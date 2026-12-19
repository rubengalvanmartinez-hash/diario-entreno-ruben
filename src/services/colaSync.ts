/**
 * Núcleo de la cola de sincronización con Supabase (v2.7.2). Sin dependencias de
 * navegador ni de Supabase: el almacén y las subidas se inyectan (ver syncQueue.ts),
 * así se puede testear en Node.
 *
 * Garantías (antes fallaban):
 *  - Nunca se pierde una operación: antes, lo que se encolaba MIENTRAS se vaciaba la
 *    cola se borraba al terminar, y tras 3 fallos (≈1 min sin cobertura) se descartaba.
 *  - Una sola subida a la vez: nada de borrados e inserciones cruzados (filas duplicadas).
 *  - Orden por sesión: si una operación de una sesión falla, las posteriores de esa
 *    misma sesión esperan (no se sube un dato viejo encima de uno nuevo).
 */
import type { Sesion, SesionEjercicio } from '../types/models'

export type SyncStatus = 'syncing' | 'synced' | 'error' | 'offline'

export type SesionInfo = Pick<Sesion, 'id' | 'fecha' | 'dia' | 'gimnasio'>

interface OpBase {
  id: string
  /** Versión: cambia cada vez que la operación se sustituye por otra más nueva */
  v: string
  usuarioId: string
  sesionId: string
  retries: number
}
/** Reemplaza las filas de UN ejercicio de la sesión (al pulsar Guardar) */
export interface OpEjercicio extends OpBase { type: 'ejercicio'; sesion: SesionInfo; ejercicio: SesionEjercicio }
/** Reemplaza la sesión COMPLETA (al llegar al resumen y al pulsar Cerrar) */
export interface OpSesion extends OpBase { type: 'sesion'; sesion: Sesion; clave: string }
/** Sube solo los ejercicios que falten en Supabase, nunca borra (cierres automáticos) */
export interface OpCompletar extends OpBase { type: 'completar'; sesion: Sesion }
export type OpCola = OpEjercicio | OpSesion | OpCompletar

export interface AlmacenCola {
  leer(): unknown[]
  guardar(ops: OpCola[]): void
}

export interface EjecutorCola {
  ejercicio(op: OpEjercicio): Promise<void>
  sesion(op: OpSesion): Promise<void>
  completar(op: OpCompletar): Promise<void>
}

export interface OpcionesCola {
  /** La sesión ya está entera en Supabase: marcarla como sincronizada */
  alSubirSesion?: (sesionId: string) => void
  onEstado?: (s: SyncStatus) => void
  online?: () => boolean
  nuevaVersion?: () => string
}

export type ResultadoEncolar = 'encolada' | 'ya-en-cola' | 'ya-subida' | 'cubierta'

let contadorVersion = 0
function versionPorDefecto(): string {
  contadorVersion += 1
  return `${Date.now().toString(36)}-${contadorVersion}-${Math.random().toString(36).slice(2, 7)}`
}

/** Acepta también el formato de la cola anterior (sin v ni sesionId) */
function normalizarOp(raw: unknown): OpCola | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Partial<OpCola> & { sesion?: { id?: string } }
  if (!o.id || !o.type || !o.usuarioId || !o.sesion?.id) return null
  if (o.type !== 'ejercicio' && o.type !== 'sesion' && o.type !== 'completar') return null
  return {
    ...(o as OpCola),
    sesionId: o.sesionId ?? o.sesion.id,
    v: o.v ?? `legacy-${o.id}`,
    retries: typeof o.retries === 'number' ? o.retries : 0,
  }
}

const claveOp = (op: OpCola) => `${op.id}@${op.v}`

export class ColaSync {
  private vaciando = false
  /** Huella de la última subida completa que tuvo éxito, por sesión (solo esta ejecución) */
  private subidas = new Map<string, string>()
  private readonly almacen: AlmacenCola
  private readonly ejecutor: EjecutorCola
  private readonly opts: OpcionesCola

  constructor(almacen: AlmacenCola, ejecutor: EjecutorCola, opts: OpcionesCola = {}) {
    this.almacen = almacen
    this.ejecutor = ejecutor
    this.opts = opts
  }

  ops(): OpCola[] {
    let crudo: unknown[] = []
    try { crudo = this.almacen.leer() } catch { crudo = [] }
    if (!Array.isArray(crudo)) return []
    return crudo.map(normalizarOp).filter((o): o is OpCola => o !== null)
  }

  get ocupada(): boolean { return this.vaciando }

  hayPendientesDeSesion(sesionId: string): boolean {
    return this.ops().some((o) => o.sesionId === sesionId)
  }

  encolarEjercicio(usuarioId: string, sesion: SesionInfo, ejercicio: SesionEjercicio): ResultadoEncolar {
    const id = `${sesion.id}-${ejercicio.ejercicioId}`
    const info: SesionInfo = { id: sesion.id, fecha: sesion.fecha, dia: sesion.dia, gimnasio: sesion.gimnasio }
    const op: OpEjercicio = {
      id, v: this.version(), type: 'ejercicio', usuarioId, sesionId: sesion.id,
      sesion: info, ejercicio, retries: 0,
    }
    this.guardar([...this.ops().filter((o) => o.id !== id), op])
    this.subidas.delete(sesion.id)
    return 'encolada'
  }

  /** Subida completa: sustituye a cualquier otra operación pendiente de esa sesión */
  encolarSesion(usuarioId: string, sesion: Sesion, clave: string): ResultadoEncolar {
    const cola = this.ops()
    const deSesion = cola.filter((o) => o.sesionId === sesion.id)
    if (deSesion.length === 1 && deSesion[0].type === 'sesion' && deSesion[0].clave === clave) return 'ya-en-cola'
    if (deSesion.length === 0 && this.subidas.get(sesion.id) === clave) return 'ya-subida'
    const op: OpSesion = {
      id: `sesion-${sesion.id}`, v: this.version(), type: 'sesion', usuarioId, sesionId: sesion.id,
      sesion, clave, retries: 0,
    }
    this.guardar([...cola.filter((o) => o.sesionId !== sesion.id), op])
    return 'encolada'
  }

  /** Rellenar huecos: si ya hay una subida completa pendiente, esa la cubre */
  encolarCompletar(usuarioId: string, sesion: Sesion, clave?: string): ResultadoEncolar {
    const cola = this.ops()
    if (cola.some((o) => o.sesionId === sesion.id && o.type === 'sesion')) return 'cubierta'
    if (clave && this.subidas.get(sesion.id) === clave && !cola.some((o) => o.sesionId === sesion.id)) return 'ya-subida'
    const op: OpCompletar = {
      id: `completar-${sesion.id}`, v: this.version(), type: 'completar', usuarioId, sesionId: sesion.id,
      sesion, retries: 0,
    }
    this.guardar([...cola.filter((o) => !(o.type === 'completar' && o.sesionId === sesion.id)), op])
    return 'encolada'
  }

  /**
   * Procesa la cola de una en una, releyéndola en cada paso (recoge lo encolado
   * mientras tanto). Termina cuando todo lo que queda ya falló en esta pasada.
   */
  async vaciar(): Promise<void> {
    if (this.vaciando) return
    this.vaciando = true
    const intentadas = new Set<string>()
    try {
      for (;;) {
        if (this.opts.online && !this.opts.online()) break
        const siguiente = this.siguiente(intentadas)
        if (!siguiente) break
        // Cada versión de una op se intenta como mucho una vez por pasada
        intentadas.add(claveOp(siguiente))
        this.estado('syncing')
        try {
          await this.ejecutar(siguiente)
          if (this.quitar(siguiente)) this.alExito(siguiente)
        } catch (e) {
          console.warn('[Cola] fallo al subir', siguiente.type, siguiente.sesionId.slice(0, 6), e)
          this.sumarReintento(siguiente)
        }
      }
    } finally {
      this.vaciando = false
      const quedan = this.ops().length
      const online = this.opts.online ? this.opts.online() : true
      this.estado(quedan === 0 ? 'synced' : online ? 'error' : 'offline')
    }
  }

  // ── Internos ──────────────────────────────────────────────────────────────

  private siguiente(intentadas: Set<string>): OpCola | null {
    const bloqueadas = new Set<string>()
    for (const op of this.ops()) {
      if (bloqueadas.has(op.sesionId)) continue
      if (intentadas.has(claveOp(op))) { bloqueadas.add(op.sesionId); continue }
      return op
    }
    return null
  }

  private ejecutar(op: OpCola): Promise<void> {
    switch (op.type) {
      case 'ejercicio': return this.ejecutor.ejercicio(op)
      case 'sesion':    return this.ejecutor.sesion(op)
      case 'completar': return this.ejecutor.completar(op)
    }
  }

  /** Quita la op solo si sigue siendo la misma versión (si se sustituyó, la nueva se queda) */
  private quitar(op: OpCola): boolean {
    const cola = this.ops()
    const resto = cola.filter((o) => !(o.id === op.id && o.v === op.v))
    if (resto.length === cola.length) return false
    this.guardar(resto)
    return true
  }

  private sumarReintento(op: OpCola): void {
    try {
      this.guardar(this.ops().map((o) => (o.id === op.id && o.v === op.v ? { ...o, retries: o.retries + 1 } : o)))
    } catch { /* el contador es informativo: la op sigue en la cola */ }
  }

  private alExito(op: OpCola): void {
    if (op.type === 'ejercicio') return
    if (op.type === 'sesion') this.subidas.set(op.sesionId, op.clave)
    if (!this.hayPendientesDeSesion(op.sesionId)) this.opts.alSubirSesion?.(op.sesionId)
  }

  private guardar(ops: OpCola[]): void {
    this.almacen.guardar(ops)
  }

  private version(): string {
    return (this.opts.nuevaVersion ?? versionPorDefecto)()
  }

  private estado(s: SyncStatus): void {
    this.opts.onEstado?.(s)
  }
}
