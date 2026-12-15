import { useState } from 'react'
import { request } from './hardware'
import { useWorkspace } from './workspace-context'
import { sessionsCsv, type HistoryScope } from './records'

type Counts = { sessions: number; samples: number; events: number; rom: number }

export function HistoryReset({ onCleared }: { onCleared: () => void }) {
  const { mode, sessionActive, historyBusy, clearHistory, recordsFor } = useWorkspace()
  const [scope, setScope] = useState<HistoryScope>(mode)
  const [preview, setPreview] = useState<Counts | null>(null)
  const [confirmation, setConfirmation] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const phrase = 'CLEAR ' + scope
  const locked = sessionActive || historyBusy || busy
  const records = scope === 'ALL' ? [...recordsFor('DEMO'), ...recordsFor('HARDWARE')] : recordsFor(scope)
  function exportScope() {
    const url = URL.createObjectURL(new Blob([sessionsCsv(records)], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'kneecare-' + scope.toLowerCase() + '-sessions.csv'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function previewHistory() {
    setBusy(true)
    try {
      setPreview(await request<Counts>('/history/preview?source=' + scope))
      setMessage('')
    } catch { setMessage('Could not preview history. Check the updated backend.') }
    finally { setBusy(false) }
  }
  async function clear() {
    setBusy(true)
    try {
      await clearHistory(scope, confirmation, token)
      setMessage(scope === 'ALL' ? 'Demo and Hardware history cleared.' : scope + ' recorded history cleared.')
      setPreview(null)
      setToken('')
      setConfirmation('')
      onCleared()
    } catch { setMessage('History was not confirmed cleared. Check authorization and the backend.') }
    finally { setBusy(false) }
  }
  return <section className="panel"><h2>Clear recorded history</h2>
    <p>Clears recorded sessions, events and recorded ROM. To zero the physical angle, use calibration.</p>
    <label>History scope<select disabled={locked} value={scope} onChange={e => {
      setScope(e.target.value as HistoryScope); setPreview(null); setConfirmation(''); setToken(''); setMessage('')
    }}><option>DEMO</option><option>HARDWARE</option><option value="ALL">All history (Demo and Hardware)</option></select></label>
    <button className="secondary" disabled={locked} onClick={() => void previewHistory()}>Preview history removal</button>
    {sessionActive && <p>End the active session before clearing history.</p>}
    {preview && <div>
      <p>{scope}: {preview.sessions} saved sessions, {preview.samples} measurements, {preview.events} events and {preview.rom} recorded ROM peaks. Local queued records in this mode are also removed.</p>
      <button className="secondary" disabled={!records.length} onClick={exportScope}>Export {scope} history CSV</button>
      <label>Type {phrase}<input disabled={locked} value={confirmation} onChange={e => setConfirmation(e.target.value)} /></label>
      {scope !== 'DEMO' && <label>Administrator token<input type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} /></label>}
      <button className="secondary" disabled={locked || confirmation !== phrase || (scope !== 'DEMO' && !token)} onClick={() => void clear()}>Clear {scope === 'ALL' ? 'all' : scope} history</button>
      {' '}<button className="secondary" onClick={() => { setPreview(null); setConfirmation(''); setToken('') }}>Cancel</button>
    </div>}{message && <p role="status">{message}</p>}
  </section>
}
