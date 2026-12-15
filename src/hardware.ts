import type { Reading, Sample } from './model.ts'
import type { Mode } from './records.ts'

export const sensorKeys = ['heel', 'medial_forefoot', 'lateral_forefoot', 'toe'] as const
export const regions = ['Heel', 'Medial forefoot', 'Lateral forefoot', 'Toe'] as const
type Fsr = { status: 'ok' | 'missing' | 'invalid'; raw: number | null; voltage_v: number | null; calibration: 'uncalibrated' | 'calibrated'; baseline_v?: number | null; adjusted_v?: number | null; contact?: boolean | null; error?: string | null }
type Imu = { connected: boolean | null; error?: string | null; accel_m_s2?: { x: number; y: number; z: number } | null }
export type Telemetry = {
  device_id: string; boot_id: string; firmware_version: string; sequence: number; timestamp: string
  angle: { degrees: number; algorithm: string; validation: string } | null
  imu_thigh: Imu; imu_shin: Imu
  calibration?: { imu: string; fsr: string; progress: number } | null
  diagnostic?: string | null; alert?: string | null; adc?: string | null; test?: boolean
  fsr: Record<typeof sensorKeys[number], Fsr>
}
export type Device = { state: 'connected' | 'stale' | 'disconnected'; packet: Telemetry | null; age_seconds: number | null; last_seen?: string | null; reason?: string | null }
export const disconnected: Device = { state: 'disconnected', packet: null, age_seconds: null }
const configuredDevice = import.meta.env?.VITE_KNEECARE_DEVICE_ID as string | undefined
export const statusPath = configuredDevice ? "/device/status?device_id=" + encodeURIComponent(configuredDevice) : "/device/status"
const apiBase = import.meta.env?.VITE_KNEECARE_API_URL ?? ''
export class ApiError extends Error {
  readonly status: number
  constructor(status: number) { super('API request failed (' + status + ')'); this.status = status }
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const timeout = AbortSignal.timeout(3000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const response = await fetch(apiBase + '/api' + path, { ...options, signal })
  if (!response.ok) throw new ApiError(response.status)
  return response.json() as Promise<T>
}
export function publish(path: string, data: unknown, method = 'POST') {
  return request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
}
export function pressureReadings(packet: Telemetry): Reading[] {
  return sensorKeys.map((key, index) => {
    const row = packet.fsr[key]
    return { region: regions[index], raw: row?.status === 'ok' ? row.raw : null,
      voltage: row?.status === 'ok' ? row.voltage_v : null, share: null, status: row?.status ?? 'missing', calibration: row?.calibration ?? 'uncalibrated' }
  })
}
export const loadIndexDisplayMax = 25000
const configuredHighLoad = Number(import.meta.env?.VITE_KNEECARE_HIGH_LOAD_INDEX)
export const highLoadIndex = Number.isFinite(configuredHighLoad) && configuredHighLoad > 0 ? configuredHighLoad : 25000

export function loadIndex(adjustedVolts: number | null | undefined) {
  return typeof adjustedVolts === 'number' && Number.isFinite(adjustedVolts)
    ? Math.round(Math.max(0, adjustedVolts) * 32767 / 4.096) : null
}

export function channelLoadIndex(device: Device, key: typeof sensorKeys[number]) {
  if (device.state !== 'connected' || device.packet?.test) return null
  const row = device.packet?.fsr[key]
  return row?.status === 'ok' ? loadIndex(row.adjusted_v) : null
}

export function imuStatus(device: Device, key: 'imu_thigh' | 'imu_shin') {
  if (device.state === 'stale') return 'Stale telemetry'
  if (device.state !== 'connected' || !device.packet || device.packet.test) return 'No live telemetry'
  const imu = device.packet[key]
  if (imu?.error === 'unexpected_identity') return 'Unexpected identity'
  if (imu?.error === 'acceleration_outside_estimator_window' || imu?.error === 'i2c_read_failed' || imu?.error === 'invalid_motion_frame')
    return 'Invalid sample (' + imu.error + ')'
  if (!imu?.connected) return 'IMU unavailable' + (imu?.error ? ' (' + imu.error + ')' : '')
  return 'Connected'
}

export function angleStatus(device: Device) {
  const angle = device.state === 'connected' ? hardwareAngle(device.packet) : null
  if (angle != null) return angle.toFixed(1) + '\u00b0 (unvalidated estimate)'
  if (device.state !== 'connected' || !device.packet || device.packet.test) return imuStatus(device, 'imu_thigh')
  const faults = (['imu_thigh', 'imu_shin'] as const).flatMap(key => {
    const status = imuStatus(device, key)
    return status === 'Connected' ? [] : [(key === 'imu_thigh' ? 'Thigh: ' : 'Shin: ') + status]
  })
  if (faults.length) return faults.join(' / ')
  if (device.packet.diagnostic?.startsWith('Hinge reference lost.')) return device.packet.diagnostic
  if (device.packet.calibration?.imu === 'failed') return 'Straight-leg zero calibration failed. Hold both sensors still with the leg straight, then send z.'
  if (device.packet.calibration?.imu !== 'calibrated') return 'Waiting for straight-leg zero calibration (send z)'
  return 'Invalid or unavailable angle sample'
}

export function hardwareAngle(packet: Telemetry | null) {
  return !packet?.test && packet?.imu_thigh?.connected && !packet.imu_thigh.error &&
    packet.imu_shin?.connected && !packet.imu_shin.error && (!packet.calibration || packet.calibration.imu === 'calibrated')
    ? packet.angle?.degrees ?? null : null
}

export function imuAccelerationX(device: Device, key: 'imu_thigh' | 'imu_shin') {
  if (device.state !== 'connected' || device.packet?.test) return null
  const imu = device.packet?.[key]
  const value = imu?.accel_m_s2?.x
  return imu?.connected && typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function hardwareSample(device: Device): Sample | null {
  if (device.state !== 'connected' || !device.packet || device.packet.test) return null
  const packet = device.packet
  return { timestamp: packet.timestamp, deviceId: packet.device_id, angle: hardwareAngle(packet), pressure: pressureReadings(packet) }
}

export function sourceStatus(mode: Mode, device: Device, online: boolean) {
  if (mode === 'DEMO') return 'DEMO · simulator'
  if (!online) return 'HARDWARE · backend unavailable'
  return 'HARDWARE · ' + device.state
}

