import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateLimits, newAlertState, sessionSettings } from '../src/expo-monitor.ts'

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
