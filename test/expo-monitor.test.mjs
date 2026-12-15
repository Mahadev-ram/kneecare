import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateLimits, limitSummary, newAlertState, sessionSettings, validSessionLimits } from '../src/expo-monitor.ts'

test('equality, duplicates, missing samples, and hysteresis produce two alerts', () => {
  const state = newAlertState(10)
  const check = (time, value) => evaluateLimits(state, time, [{ key: 'heel', label: 'Heel', value, limit: 25000, margin: 1000, unit: 'index units' }]).length
  assert.equal(check(10, 25000), 0)
  assert.equal(check(11, 25000), 1)
  assert.equal(check(11, 26000), 0)
  assert.equal(check(12, 26000), 0)
  assert.equal(check(13, null), 0)
  assert.equal(check(14, 24000), 0)
  assert.equal(check(15, 23999), 0)
  assert.equal(check(16, 25000), 1)
})

test('angle and FSR limits are independent, zero is real, and resume rejects old data', () => {
  const state = newAlertState(100)
  const signals = [
    { key: 'angle', label: 'Angle', value: null, limit: 45, margin: 3, unit: 'degrees' },
    { key: 'heel', label: 'Heel', value: 25000, limit: 25000, margin: 1000, unit: 'index units' },
  ]
  assert.deepEqual(evaluateLimits(state, 101, signals).map(row => row.key), ['heel'])
  assert.deepEqual(evaluateLimits(newAlertState(102), 101, signals), [])
  assert.deepEqual(evaluateLimits(state, 102, signals.map(row => ({ ...row, value: 0 }))), [])
  assert.equal(state.latched.size, 0)
  const assignment = { id: 'slide', min: 10, max: 45, angleLimit: 50, loadLimit: 25000 }
  const snapshot = sessionSettings(assignment)
  assignment.angleLimit = 60
  assert.equal(snapshot.angleLimit, 50)
  assert.equal(sessionSettings(assignment).angleLimit, 60)
})

test('heel and toe latch independently and edits cannot mutate the running settings', () => {
  const state = newAlertState(0)
  const assignment = { id: 'slide', min: 10, max: 45, loadLimits: { heel: 8000, toe: 12000 } }
  const snapshot = sessionSettings(assignment)
  assignment.loadLimits.heel = 9000
  const check = (time, heel, toe) => evaluateLimits(state, time, [
    { key: 'heel', label: 'Heel', value: heel, limit: snapshot.loadLimits.heel, margin: 1000, unit: 'index' },
    { key: 'toe', label: 'Toe', value: toe, limit: snapshot.loadLimits.toe, margin: 1000, unit: 'index' },
  ]).map(row => row.key)
  assert.deepEqual(check(1, 8000, null), ['heel'])
  assert.deepEqual(check(2, 8500, 12000), ['toe'])
  assert.deepEqual(check(3, 6999, 13000), [])
  assert.deepEqual(check(4, 8000, 13000), ['heel'])
})

test('session-only validation preserves disabled signals and rejects invalid load index drafts', () => {
  const plan = { id: 'slide', min: 10, max: 45, reps: 3, hold: 0, rest: 0, angleLimit: 45,
    loadLimits: { heel: 8000, medial_forefoot: 10000, lateral_forefoot: 12000, toe: null } }
  assert.equal(validSessionLimits(plan), true)
  assert.match(limitSummary(plan), /Angle alert ≥ 45°.*Heel ≥ 8,000.*Toe off/)
  assert.equal(validSessionLimits({ ...plan, min: 46 }), false)
  assert.equal(validSessionLimits({ ...plan, angleLimit: NaN }), false)
  assert.equal(validSessionLimits({ ...plan, angleLimit: NaN, angleEnabled: false }), true)
  assert.equal(validSessionLimits({ ...plan, loadLimits: { heel: 8000.5 } }), false)
})
