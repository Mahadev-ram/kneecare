import { useState } from 'react'
import { channelLoadIndex, regions, sensorKeys } from './hardware'
import type { Device } from './hardware'
import type { Assignment } from './model'
import { limitSummary, sessionSettings } from './expo-monitor'
import { useWorkspace } from './workspace-context'
import { Link } from 'react-router'

export function ThresholdFields({ item, device, update }: { item: Assignment; device: Device | null; update: (patch: Partial<Assignment>) => void }) {
  const [all, setAll] = useState('25000')
  const [error, setError] = useState('')
  const settings = sessionSettings(item)
  return <div className="limit-grid">
    <div className="limit-field"><label><input type="checkbox" checked={settings.angleEnabled} onChange={e => update({ angleEnabled: e.target.checked })} /> Enable upper angle alert</label>
    <label>Upper angle alert (degrees)<input type="number" min="1" max="180" step="any" inputMode="decimal" disabled={!settings.angleEnabled}
      value={Number.isFinite(settings.angleLimit) ? settings.angleLimit : ''} placeholder={String(item.max || '')} onChange={e => update({ angleLimit: e.target.valueAsNumber })} /></label>
    {settings.angleEnabled && (!Number.isFinite(settings.angleLimit) || settings.angleLimit < 1 || settings.angleLimit > 180) &&
      <small role="alert">Enter 1 to 180 degrees.</small>}</div>
    {sensorKeys.map((key, index) => {
      const limit = settings.loadLimits[key]
      const sample = device ? channelLoadIndex(device, key) : null
      const setLimit = (value: number | null) => update({ loadLimits: { ...settings.loadLimits, [key]: value } })
      const voltage = device?.state === 'connected' && device.packet?.fsr[key]?.status === 'ok' ? device.packet.fsr[key].voltage_v : null
      return <div key={key} className="limit-field">
        <label><input type="checkbox" checked={limit != null} onChange={e => setLimit(e.target.checked ? 25000 : null)} /> Enable {regions[index]} alert</label>
        <label>{regions[index]} (Load index units)<input type="number" min="1" max="32767" step="1" inputMode="numeric" disabled={limit == null}
          value={Number.isFinite(limit) ? limit ?? '' : ''} onChange={e => setLimit(e.target.valueAsNumber)} /></label>
        {device && <small>Live index {sample?.toLocaleString() ?? 'unavailable'} · {voltage == null ? 'voltage unavailable' : voltage.toFixed(3) + ' V'}</small>}
        {limit != null && (!Number.isInteger(limit) || limit <= 0 || limit > 32767) && <small role="alert">Enter a whole number from 1 to 32,767.</small>}
      </div>
    })}
    <div className="limit-field"><label>One limit for all channels (Load index units)<input type="number" min="1" max="32767" step="1" inputMode="numeric" value={all} onChange={e => setAll(e.target.value)} /></label>
    <button type="button" className="secondary" onClick={() => {
      const limit = Number(all)
      if (!Number.isInteger(limit) || limit < 1 || limit > 32767) { setError('Enter 1 to 32,767.'); return }
      setError('')
      update({ loadLimits: { heel: limit, medial_forefoot: limit, lateral_forefoot: limit, toe: limit } })
    }}>Apply one limit to all four</button>
    {error && <small role="alert">{error}</small>}
    </div><p className="muted limit-wide">Load index is relative. The pressure bar displays up to 25,000 and the firmware contact thresholds are separate.</p>
  </div>
}

export function SessionLimits({ item }: { item: Assignment }) {
  const { mode, device, plan, updateSessionDraft } = useWorkspace()
  const update = (patch: Partial<Assignment>) => updateSessionDraft(item, patch)
  const rangeError = !Number.isFinite(item.min) || !Number.isFinite(item.max) || item.min < 0 || item.max > 180 || item.max - item.min < 2
  return <section className="session-limits" id="session-limits">
    <h2>Session limits</h2>
    <p className="muted">{plan.some(row => row.id === item.id) ? 'Starts from the saved plan.' : 'Editable engineering-demo defaults.'} These edits apply to the next session. <Link className="text-link" to="/plan">Edit saved plan</Link>{mode === 'HARDWARE' ? ' (administrator token required).' : '.'}</p>
    <div className="limit-grid">{([['min', 'Target minimum'], ['max', 'Target maximum']] as const).map(([key, label]) =>
      <label key={key}>{label} (degrees)<input type="number" min="0" max="180" step="any" inputMode="decimal" aria-invalid={rangeError}
        value={Number.isFinite(item[key]) ? item[key] : ''} onChange={e => update({ [key]: e.target.valueAsNumber })} /></label>)}</div>
    {rangeError && <p role="alert">Enter a target range at least 2° wide within 0–180°.</p>}
    <ThresholdFields key={item.id} item={item} device={mode === 'HARDWARE' ? device : null} update={update} />
    <p className="limit-summary" aria-live="polite">{limitSummary(item)}</p>
  </section>
}
