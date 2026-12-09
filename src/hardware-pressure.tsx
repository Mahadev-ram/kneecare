import { channelLoadIndex, highLoadIndex, loadIndexDisplayMax, regions, sensorKeys } from './hardware'
import type { Device } from './hardware'

export function HardwarePressure({ device, marker = highLoadIndex }: { device: Device; marker?: number | null }) {
  const packet = device.state === 'connected' && !device.packet?.test ? device.packet : null
  return <div className="pressure-bars">{sensorKeys.map((key, index) => {
    const channel = packet?.fsr[key]
    const value = channelLoadIndex(device, key)
    return <div key={key}>
      <div className="reading-label"><strong>{regions[index]}</strong><span>{channel?.status === 'ok' && channel.voltage_v != null
        ? channel.voltage_v.toFixed(3) + ' V' + (channel.raw == null ? '' : ' / ' + channel.raw + ' ADC')
        : channel?.error === 'rail_or_range' ? 'Saturated or out of range' : 'Unavailable'}</span></div>
      {channel?.status === 'ok' && (value == null ? <small>Awaiting unloaded calibration</small> : <>
        <small>Relative Load index {value.toLocaleString()} / display max 25,000</small>
        {channel.baseline_v != null && <small>Baseline {channel.baseline_v.toFixed(3)} V | adjusted {channel.adjusted_v?.toFixed(3)} V | {channel.contact == null ? "Contact unavailable" : channel.contact ? "Contact on" : "Contact off"}</small>}
        <div className="load-index-bar">
          <progress aria-label={regions[index] + ' relative Load index'} max={loadIndexDisplayMax} value={Math.min(value, loadIndexDisplayMax)} />
          {marker != null && marker <= loadIndexDisplayMax && <span aria-hidden="true" style={{ left: (100 * marker / loadIndexDisplayMax) + '%' }} />}
        </div>
        {marker != null && <small>Load marker {marker.toLocaleString()}</small>}
      </>)}
    </div>
  })}</div>
}
