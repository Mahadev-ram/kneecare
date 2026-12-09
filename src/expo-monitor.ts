import type { Assignment } from './model.ts'

export const resetMargin = { angle: 3, load: 1000 }
export type LimitSignal = { key: string; label: string; value: number | null; limit: number; margin: number; unit: string }
export type AlertState = { last: number; latched: Set<string> }
export const newAlertState = (after: number): AlertState => ({ last: after, latched: new Set() })

export function evaluateLimits(state: AlertState, timestamp: number, signals: LimitSignal[]) {
  if (!Number.isFinite(timestamp) || timestamp <= state.last) return []
  state.last = timestamp
  const raised: LimitSignal[] = []
  for (const signal of signals) {
    if (signal.value == null || !Number.isFinite(signal.value)) continue
    if (state.latched.has(signal.key)) {
      if (signal.value < signal.limit - Math.min(signal.margin, signal.limit / 2)) state.latched.delete(signal.key)
    } else if (signal.value >= signal.limit) {
      state.latched.add(signal.key)
      raised.push(signal)
    }
  }
  return raised
}

export function sessionSettings(assignment: Assignment) {
  const fallback = assignment.loadLimit ?? null
  return { ...assignment, angleLimit: assignment.angleLimit ?? assignment.max, angleEnabled: assignment.angleEnabled !== false,
    loadLimit: fallback, loadLimits: { heel: fallback, medial_forefoot: fallback, lateral_forefoot: fallback, toe: fallback, ...assignment.loadLimits } }

}
