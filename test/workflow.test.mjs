import assert from 'node:assert/strict'
import { test } from 'node:test'
import { automaticCounting, elapsed, emptyRep, measure, ready, transition, validPlan } from '../src/session-engine.ts'
import { dailyTotals, sessionsCsv } from '../src/records.ts'
import { angleStatus, channelLoadIndex, hardwareAngle, hardwareSample, imuAccelerationX, loadIndex, pressureReadings } from '../src/hardware.ts'

const plan = { min: 55, max: 80, reps: 3, hold: 1, rest: 3 }
const config = { start: 30, peak: 55, ceiling: 80, returned: 35, holdMs: 500, debounceMs: 200, refractoryMs: 1000, filter: 1 }
const feed = (state, samples) => samples.reduce((value, [time, angle]) => measure(value, angle, time, config), state)

test('session transitions accumulate active time only and preserve early/cancel outcomes', () => {
  assert.equal(transition(ready, 'pause', 100), ready)
  const running = transition(ready, 'start', 100)
  assert.equal(transition(running, 'start', 300), running)
  assert.equal(elapsed(running, 900), 800)
  const paused = transition(running, 'pause', 1000)
  assert.equal(elapsed(paused, 9000), 900)
  const resumed = transition(paused, 'resume', 9000)
  const completed = transition(resumed, 'end', 9500)
  assert.equal(completed.outcome, 'ended early')
  assert.equal(elapsed(completed, 120000), 1400)
  assert.equal(transition(paused, 'cancel', 5000, true).outcome, 'cancelled')
  assert.equal(transition(resumed, 'end', 9500, true).outcome, 'target met')
})

test('a repetition requires debounced start, held peak and debounced return', () => {
  const armed = feed(emptyRep, [[0, 25], [200, 25]])
  assert.equal(armed.phase, 'seek-peak')
  const spike = feed(armed, [[300, 60], [400, 35], [650, 25]])
  assert.equal(spike.count, 0)
  const held = feed(spike, [[1000, 60], [1500, 61]])
  assert.equal(held.phase, 'return')
  assert.equal(held.holdMs, 500)
  const counted = feed(held, [[1700, 25], [1900, 25]])
  assert.equal(counted.count, 1)
  assert.equal(feed(counted, [[1900, 99], [2000, 25], [2300, 25], [2600, 62]]).phase, 'seek-start')
})

test('missing, above-range or stale samples cannot complete an interrupted cycle', () => {
  const held = feed(emptyRep, [[0, 25], [200, 25], [300, 60], [800, 60]])
  for (const interruption of [[900, null], [900, 90], [3000, 20]]) {
    assert.equal(feed(held, [interruption, [3100, 20], [3400, 20]]).count, 0)
  }
})

test('plan validation rejects invalid angles, counts, and durations', () => {
  assert.ok(validPlan(plan))
  for (const patch of [{ min: -1 }, { max: 181 }, { min: 79 }, { reps: -1 }, { reps: 1.5 }, { rest: NaN }, { hold: -1 }]) {
    assert.equal(validPlan({ ...plan, ...patch }), false)
  }
})

test('daily totals cap recorded repetitions and exclude cancelled and other-day sessions', () => {
  const date = new Date(2026, 1, 2, 12).toISOString()
  const a = { ...plan, id: 'a' }
  const record = { assignmentId: 'a', date, completed: 2, outcome: 'ended early' }
  const records = [record, record, { ...record, assignmentId: 'b' }, { ...record, outcome: 'cancelled' }]
  assert.equal(dailyTotals([a], records, new Date(date))[0].completed, 3)
  assert.equal(dailyTotals([a], records, new Date(2026, 1, 3))[0].completed, 0)
})

test('hardware reports missing values, rejects stale display and never normalizes raw FSR', () => {
  const packet = { timestamp: new Date().toISOString(), angle: null, fsr: {
    heel: { status: 'ok', raw: 101, voltage_v: 0.01, calibration: 'uncalibrated' },
    toe: { status: 'invalid', raw: 10, voltage_v: 2, calibration: 'uncalibrated' },
  } }
  assert.equal(hardwareSample({ state: 'stale', packet }), null)
  assert.equal(hardwareSample({ state: 'connected', packet: { ...packet, test: true } }), null)
  const pressure = pressureReadings(packet)
  assert.equal(pressure.length, 4)
  assert.deepEqual(pressure.map(row => [row.status, row.raw, row.share]), [
    ['ok', 101, null], ['missing', null, null], ['missing', null, null], ['invalid', null, null],
  ])
  assert.equal(hardwareSample({ state: 'connected', packet }).angle, null)
})

test('CSV includes source, units, escaped names, and blank missing measurements', () => {
  const csv = sessionsCsv([{ date: '2026-01-01T12:00:00Z', source: 'HARDWARE', exercise: 'Test, "one"', completed: 1, prescribed: 2, duration: 3, peak: null, outcome: 'ended early' }])
  assert.match(csv, /peak_estimate_deg,duration_s/)
  assert.ok(csv.includes('"2026-01-01T12:00:00Z","HARDWARE","Test, ""one""","1","2","","3","ended early"'))
  assert.ok(sessionsCsv([{ exercise: '=bad' }]).includes("'=bad"))
})

test('fresh single IMU provides X acceleration without a knee estimate', () => {
  const packet = {
    imu_thigh: { connected: true, accel_m_s2: { x: 0 } },
    imu_shin: { connected: false, accel_m_s2: { x: 3 } },
    angle: { degrees: 32 }, calibration: { imu: 'calibrated' },
  }
  assert.equal(imuAccelerationX({ state: 'connected', packet }, 'imu_thigh'), 0)
  assert.equal(imuAccelerationX({ state: 'connected', packet }, 'imu_shin'), null)
  assert.equal(imuAccelerationX({ state: 'stale', packet }, 'imu_thigh'), null)
  assert.equal(hardwareAngle(packet), null)
  packet.imu_shin.connected = true
  assert.equal(hardwareAngle(packet), 32)
  packet.calibration.imu = 'collecting'
  assert.equal(hardwareAngle(packet), null)
})

test('automatic counting only supports the increasing-flexion exercises', () => {
  assert.deepEqual(['extension', 'slide', 'flexion', 'raise', 'custom'].filter(automaticCounting), ['slide', 'flexion'])
})

test('relative load index preserves readings above the display maximum', () => {
  assert.equal(loadIndex(0), 0)
  assert.equal(loadIndex(1), 8000)
  assert.equal(loadIndex(3.125), 24999)
  assert.equal(loadIndex(4.096), 32767)
  assert.equal(loadIndex(undefined), null)
  const device = { state: 'connected', packet: { fsr: {
    heel: { status: 'ok', adjusted_v: 0 }, medial_forefoot: { status: 'ok', adjusted_v: 0.2 },
    lateral_forefoot: { status: 'missing' }, toe: { status: 'ok' },
  } } }
  const medial = channelLoadIndex(device, 'medial_forefoot')
  device.packet.fsr.heel.adjusted_v = 1
  assert.equal(channelLoadIndex(device, 'heel'), 8000)
  assert.equal(channelLoadIndex(device, 'medial_forefoot'), medial)
  assert.equal(channelLoadIndex(device, 'lateral_forefoot'), null)
  assert.equal(channelLoadIndex(device, 'toe'), null)
  assert.equal(channelLoadIndex({ ...device, state: 'stale' }, 'heel'), null)
})

test('explains angle availability using current IMU and calibration state', () => {
  const device = { state: 'connected', packet: {
    imu_thigh: { connected: false, error: 'unexpected_identity' },
    imu_shin: { connected: false, error: 'no_ack' },
  } }
  assert.match(angleStatus(device), /Thigh: Unexpected identity.*Shin: IMU unavailable/)
  assert.equal(angleStatus({ ...device, state: 'stale' }), 'Stale telemetry')
  device.packet.imu_thigh = { connected: true, error: 'acceleration_outside_estimator_window' }
  device.packet.imu_shin = { connected: true }
  assert.match(angleStatus(device), /Thigh: Invalid sample/)
  device.packet.imu_thigh = { connected: true }
  assert.match(angleStatus(device), /Waiting for straight-leg zero calibration/)
  device.packet.calibration = { imu: 'calibrated' }
  device.packet.angle = { degrees: 21.5 }
  assert.match(angleStatus(device), /^21.5/)
})
