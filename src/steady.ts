import { hardwareAngle, sensorKeys } from './hardware.ts'
import type { Device } from './hardware.ts'

type State = { key: string; timestamp: number; device: Device }
export function steadyStep(previous: number | null, value: number | null, elapsedMs: number) {
  if (value == null || !Number.isFinite(value)) return null
  if (previous == null || !Number.isFinite(previous)) return value
  return previous + (value - previous) * -Math.expm1(-elapsedMs / 1000)
}

export function updateSteady(previous: State | null, device: Device): State | null {
  const packet = device.packet
  if (device.state !== 'connected' || !packet || packet.test) return null
  const stamp = Date.parse(packet.timestamp)
  if (!Number.isFinite(stamp)) return null
  const key = JSON.stringify([packet.device_id, packet.boot_id, packet.calibration?.imu, packet.calibration?.fsr,
    ...sensorKeys.map(channel => [packet.fsr[channel]?.calibration, packet.fsr[channel]?.baseline_v])])
  if (previous?.key !== key || stamp - previous.timestamp > 5000) return { key, timestamp: stamp, device }
  if (stamp <= previous.timestamp) return previous
  const before = previous.device.packet!
  const dt = stamp - previous.timestamp
  const angle = hardwareAngle(packet)
  const fsr = { ...packet.fsr }
  for (const channel of sensorKeys) {
    const row = fsr[channel]
    if (row?.status !== 'ok') continue
    const prior = before.fsr[channel]
    fsr[channel] = { ...row,
      voltage_v: steadyStep(prior?.status === 'ok' ? prior.voltage_v : null, row.voltage_v, dt),
      adjusted_v: steadyStep(prior?.status === 'ok' ? prior.adjusted_v ?? null : null, row.adjusted_v ?? null, dt),
    }
  }
  return { key, timestamp: stamp, device: { ...device, packet: { ...packet, fsr,
    angle: angle == null ? null : { ...packet.angle!, degrees: steadyStep(hardwareAngle(before), angle, dt)! },
  } } }
}
