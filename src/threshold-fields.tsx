import { useState } from 'react'
import { channelLoadIndex, regions, sensorKeys } from './hardware'
import type { Device } from './hardware'
import type { Assignment } from './model'
import { sessionSettings } from './expo-monitor'

export function ThresholdFields({ item, device, update }: { item: Assignment; device: Device | null; update: (patch: Partial<Assignment>) => void }) {
  const [all, setAll] = useState('25000')
  const [error, setError] = useState('')
  const settings = sessionSettings(item)
  return <div className="plan-grid">
    <label><input type="checkbox" checked={item.angleEnabled !== false} onChange={e => update({ angleEnabled: e.target.checked })} /> Enable upper angle alert</label>
    <label>Upper angle alert (degrees)<input type="number" min="1" max="180" step="any"
      value={item.angleLimit ?? ''} placeholder={String(item.max || '')} onChange={e => update({ angleLimit: e.target.value === '' ? undefined : e.target.valueAsNumber })} /></label>
    {item.angleLimit != null && (!Number.isFinite(item.angleLimit) || item.angleLimit < 1 || item.angleLimit > 180) &&
      <small role="alert">Enter 1 to 180 degrees.</small>}
    {sensorKeys.map((key, index) => {
      const limit = settings.loadLimits[key]
      const sample = device ? channelLoadIndex(device, key) : null
      const setLimit = (value: number | null) => update({ loadLimits: { ...settings.loadLimits, [key]: value } })
      return <div key={key}>
        <label><input type="checkbox" checked={limit != null} onChange={e => setLimit(e.target.checked ? 25000 : null)} /> Enable {regions[index]} alert</label>
        <label>{regions[index]} (Load index units)<input type="number" min="1" max="32767" step="1" disabled={limit == null}
          value={Number.isFinite(limit) ? limit ?? '' : ''} onChange={e => setLimit(e.target.valueAsNumber)} /></label>
        <small>Live index: {sample?.toLocaleString() ?? 'Unavailable'}</small>
        {limit != null && (!Number.isInteger(limit) || limit <= 0 || limit > 32767) && <small role="alert">Enter a whole number from 1 to 32,767.</small>}
      </div>
    })}
    <label>One limit for all channels (Load index units)<input type="number" min="1" max="32767" step="1" value={all} onChange={e => setAll(e.target.value)} /></label>
    <button type="button" className="secondary" onClick={() => {
      const limit = Number(all)
      if (!Number.isInteger(limit) || limit < 1 || limit > 32767) { setError('Enter 1 to 32,767.'); return }
      setError('')
      update({ loadLimits: { heel: limit, medial_forefoot: limit, lateral_forefoot: limit, toe: limit } })
    }}>Apply one limit to all four</button>
    {error && <small role="alert">{error}</small>}
    <p className="muted">These alert limits do not change the 25,000 bar scale or the firmware contact thresholds.</p>
  </div>
}
