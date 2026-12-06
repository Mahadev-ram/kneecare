import type { Reading, Sample } from './model.ts'
import type { Mode } from './records.ts'

export const sensorKeys = ['heel', 'medial_forefoot', 'lateral_forefoot', 'toe'] as const
export const regions = ['Heel', 'Medial forefoot', 'Lateral forefoot', 'Toe'] as const
type Fsr = { status: 'ok' | 'missing' | 'invalid'; raw: number | null; voltage_v: number | null; calibration: 'uncalibrated' | 'calibrated' }
export type Telemetry = {
  device_id: string; boot_id: string; firmware_version: string; sequence: number; timestamp: string
  angle: { degrees: number; algorithm: string; validation: string } | null
  imu_thigh: { connected: boolean | null }; imu_shin: { connected: boolean | null }
  fsr: Record<typeof sensorKeys[number], Fsr>
}
export type Device = { state: 'connected' | 'stale' | 'disconnected'; packet: Telemetry | null; age_seconds: number | null }
export const disconnected: Device = { state: 'disconnected', packet: null, age_seconds: null }
const configuredDevice = import.meta.env?.VITE_KNEECARE_DEVICE_ID as string | undefined
export const statusPath = configuredDevice ? "/device/status?device_id=" + encodeURIComponent(configuredDevice) : "/device/status"
const apiBase = import.meta.env?.VITE_KNEECARE_API_URL ?? ''
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const timeout = AbortSignal.timeout(3000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const response = await fetch(apiBase + '/api' + path, { ...options, signal })
  if (!response.ok) throw new Error('API request failed (' + response.status + ')')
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
export function hardwareSample(device: Device): Sample | null {
  if (device.state !== 'connected' || !device.packet) return null
  const packet = device.packet
  return { timestamp: packet.timestamp, deviceId: packet.device_id, angle: packet.angle?.degrees ?? null, pressure: pressureReadings(packet) }
}

export function sourceStatus(mode: Mode, device: Device, online: boolean) {
  if (mode === 'DEMO') return 'DEMO · simulator'
  if (!online) return 'HARDWARE · backend unavailable'
  return 'HARDWARE · ' + device.state
}

