import assert from 'node:assert/strict'
import { test } from 'node:test'
import { steadyStep, updateSteady } from '../src/steady.ts'
const imu = { connected: true }
const packet = (time, angle, extra = {}) => ({ state: 'connected', packet: {
  device_id: 'qa', boot_id: '1', timestamp: new Date(time).toISOString(),
  imu_thigh: imu, imu_shin: imu, calibration: { imu: 'calibrated' },
  angle: { degrees: angle }, fsr: {
    heel: { status: 'ok', voltage_v: 1, adjusted_v: 1 },
    toe: { status: 'ok', voltage_v: 2, adjusted_v: 2 },
  }, ...extra,
} })
test('one-second step response and stationary noise attenuation', () => {
  assert.ok(Math.abs(steadyStep(0, 45, 1000) - 28.4454) < .001)
  assert.ok(Math.abs(steadyStep(45, 0, 1000) - 16.5546) < .001)
  const noise = [1, -1, 1, -1].reduce((filtered, n) => steadyStep(filtered, 45 + n, 500), 45)
  assert.ok(Math.abs(noise - 45) < 0.3)
})
test('invalid, stale, duplicate, reboot and recalibration samples handle reset independently', () => {
  const starting = updateSteady(null, packet(0, 0))
  assert.equal(starting.device.packet.angle.degrees, 0)
  assert.equal(updateSteady(starting, packet(0, 45)), starting)
  const invalid = packet(500, 45, { imu_shin: { connected: false } })
  invalid.packet.fsr.heel = { status: 'invalid', error: 'rail_or_range' }
  const interrupted = updateSteady(starting, invalid)
  assert.equal(interrupted.device.packet.angle, null)
  assert.equal(interrupted.device.packet.fsr.heel.error, 'rail_or_range')
  assert.equal(interrupted.device.packet.fsr.toe.voltage_v, 2)
  assert.equal(updateSteady(interrupted, { ...invalid, state: 'stale' }), null)
  assert.equal(updateSteady(starting, packet(500, 45, {boot_id:'2'})).device.packet.angle.degrees, 45)
  assert.equal(updateSteady(starting, packet(500, 45, {calibration:{imu:'collecting'}})).key.includes('collecting'), true)
})
