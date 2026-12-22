/**
 * Archivar ejercicios de la rutina.
 *
 * Un ejercicio archivado SIGUE en la configuración (con `archivado: true`): no
 * sale en ningún día ni se puede meter en una sesión, pero su historial se
 * sigue viendo en Tendencias y se puede restaurar. Los entrenos no se tocan.
 */
import type { DiaId, Ejercicio } from '../types/models'
import { nombreCanonico } from './normalizar'

// ── Listas ────────────────────────────────────────────────────────────────────

/** Los ejercicios que están en la rutina (no archivados) */
export function ejerciciosActivos(ejercicios: Ejercicio[]): Ejercicio[] {
  return ejercicios.filter((e) => !e.archivado)
}

/** Los ejercicios de la rutina de un día, en su orden */
export function ejerciciosDelDia(ejercicios: Ejercicio[], dia: DiaId): Ejercicio[] {
  return ejercicios
    .filter((e) => e.dia === dia && !e.archivado)
    .sort((a, b) => a.orden - b.orden)
}

/** Los archivados, por día y nombre */
export function ejerciciosArchivados(ejercicios: Ejercicio[]): Ejercicio[] {
  return ejercicios
    .filter((e) => e.archivado)
    .sort((a, b) => a.dia - b.dia || a.nombre.localeCompare(b.nombre, 'es'))
}

/**
 * Nombres canónicos que SOLO están archivados. Si el mismo ejercicio sigue
 * activo en otro día no cuenta: comparten historial (se casa por nombre).
 */
export function nombresSoloArchivados(ejercicios: Ejercicio[]): Set<string> {
  const activos = new Set(ejerciciosActivos(ejercicios).map((e) => nombreCanonico(e.nombre)))
  return new Set(
    ejercicios
      .filter((e) => e.archivado)
      .map((e) => nombreCanonico(e.nombre))
      .filter((n) => !activos.has(n)),
  )
}

// ── Acciones ──────────────────────────────────────────────────────────────────

export function archivar(ejercicios: Ejercicio[], id: string): Ejercicio[] {
  return ejercicios.map((e) => (e.id === id ? { ...e, archivado: true } : e))
}

/**
 * Vuelve a su día: al mismo sitio si sigue libre (deshacer) y, si entretanto se
 * reordenó el día y su sitio lo ocupa otro, al final.
 */
export function restaurar(ejercicios: Ejercicio[], id: string): Ejercicio[] {
  const ej = ejercicios.find((e) => e.id === id)
  if (!ej?.archivado) return ejercicios
  const ordenes = ejercicios.filter((e) => e.dia === ej.dia && e.id !== id).map((e) => e.orden)
  const activos = ejerciciosDelDia(ejercicios, ej.dia).map((e) => e.orden)
  const orden = activos.includes(ej.orden) ? Math.max(-1, ...ordenes) + 1 : ej.orden
  return ejercicios.map((e) => {
    if (e.id !== id) return e
    const activo = { ...e, orden }
    delete activo.archivado
    return activo
  })
}

// ── Supabase ──────────────────────────────────────────────────────────────────

/**
 * La tabla ejercicios_usuario no tiene columna "archivado": se guarda como un
 * `orden` negativo (0 → −1, 1 → −2…), que ningún ejercicio activo usa. Así
 * funciona sin migrar la base de datos y sobrevive al volver a iniciar sesión.
 */
export function ordenARemoto(e: Pick<Ejercicio, 'orden' | 'archivado'>): number {
  return e.archivado ? -(e.orden + 1) : e.orden
}

export function ordenDesdeRemoto(orden: number): Pick<Ejercicio, 'orden' | 'archivado'> {
  return orden < 0 ? { orden: -orden - 1, archivado: true } : { orden }
}
