import type { Assignment } from './model.ts'
import { regions, sensorKeys } from './hardware.ts'
import { validPlan } from './session-engine.ts'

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

export function validSessionLimits(item: Assignment) {
  const settings = sessionSettings(item)
  return validPlan(item) && (!settings.angleEnabled || (Number.isFinite(settings.angleLimit) && settings.angleLimit >= 1 && settings.angleLimit <= 180)) &&
    Object.values(settings.loadLimits).every(value => value == null || (Number.isInteger(value) && value >= 1 && value <= 32767))
}

export function limitSummary(item: Assignment) {
  const settings = sessionSettings(item)
  const format = (value: number, unit = '') => Number.isFinite(value) ? '≥ ' + value.toLocaleString('en-IN', { maximumFractionDigits: 2 }) + unit : 'incomplete'
  return ['Angle alert ' + (settings.angleEnabled ? format(settings.angleLimit, '°') : 'off'),
    ...sensorKeys.map((key, index) => {
      const value = settings.loadLimits[key]
      return regions[index] + ' ' + (value == null ? 'off' : format(value))
    })].join(' · ')
}
