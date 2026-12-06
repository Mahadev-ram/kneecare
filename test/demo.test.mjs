import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignments, demoSource, latest, sessions } from '../src/demo.ts'

test('demo angle follows a repeatable start, peak, and return cycle', () => {
  const start = Date.UTC(2026, 0, 1)
  assert.equal(demoSource.mode, 'DEMO')
  assert.equal(demoSource.sample(0, start).angle, 22)
  assert.equal(demoSource.sample(4, start).angle, 80)
  assert.equal(demoSource.sample(8, start).angle, 22)
  assert.equal(demoSource.sample(4, start).timestamp, '2026-01-01T00:00:04.000Z')
  assert.deepEqual(demoSource.sample(4, start), demoSource.sample(4, start))
})

test('simulated pressure uses four channels and shares of raw readings', () => {
  for (const seconds of [0, 2.6, 4]) {
    const readings = demoSource.sample(seconds, 0).pressure
    assert.equal(new Set(readings.map(reading => reading.region)).size, 4)
    assert.ok(Math.abs(readings.reduce((sum, reading) => sum + reading.share, 0) - 100) < 1e-8)
    for (const reading of readings) assert.equal(reading.voltage, reading.raw * 0.000125)
  }
})

test('dashboard snapshot sits within its displayed demo target', () => {
  const assignment = assignments[1]
  assert.ok(latest.angle >= assignment.min && latest.angle <= assignment.max)
  assert.ok(assignments.every(item => item.completed <= item.reps))
  assert.ok(sessions.every(item => item.id.startsWith('demo-') && item.completed <= item.prescribed))
})
