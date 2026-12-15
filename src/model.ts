import type { EventEntry, Mode } from './records'

export type Region = 'Heel' | 'Medial forefoot' | 'Lateral forefoot' | 'Toe'
export type Reading = { region: Region; raw: number | null; voltage: number | null; share: number | null; status?: string; calibration?: string }
export type Sample = { timestamp: string; deviceId?: string; angle: number | null; pressure: Reading[] }
export type DataSource = { mode: Mode; sample(elapsedSeconds: number, startedAt: number): Sample | null }
export type PressureKey = 'heel' | 'medial_forefoot' | 'lateral_forefoot' | 'toe'
export type Assignment = { id: string; name: string; min: number; max: number; reps: number; hold: number; rest: number; instructions: string; completed: number; angleLimit?: number; loadLimit?: number | null; angleEnabled?: boolean; loadLimits?: Partial<Record<PressureKey, number | null>> }
export type Session = {
  id: string; assignmentId: string; date: string; exercise: string; completed: number; prescribed: number; peak: number | null
  source: Mode; duration: number | null; outcome: string; measurements?: Sample[]; events?: EventEntry[]
}

