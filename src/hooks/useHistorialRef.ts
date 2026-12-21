import { useMemo } from 'react'
import { useShallow } from 'zustand/shallow'
import { useFitLogStore } from '../store/useFitLogStore'
import { historialAReferencia } from '../utils/equivalencias'
import { reclasificarDominadasAsistidas } from '../utils/asistencia'
import type { Sesion } from '../types/models'

/**
 * Historial para ANALIZAR: pesos en kg Entrena-T equivalentes y las Dominadas
 * antiguas con asistencia pasadas a "Dominadas asistidas" (utils/asistencia).
 * Úsalo para tendencias, récords, último entreno y comparativas.
 * Solo lectura: para EDITAR, guardar o subir series usa el historial crudo del store.
 */
export function useHistorialRef(): Sesion[] {
  const historial     = useFitLogStore(useShallow((s) => s.historialSesiones))
  const equivalencias = useFitLogStore(useShallow((s) => s.equivalencias))
  return useMemo(
    () => reclasificarDominadasAsistidas(historialAReferencia(historial, equivalencias)),
    [historial, equivalencias],
  )
}
