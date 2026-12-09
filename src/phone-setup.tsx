import { useState } from 'react'
import { ApiError, request } from './hardware'
import { useWorkspace } from './workspace-context'

export function PhoneSetup() {
  const { expo, phoneKey, configurePhone } = useWorkspace()
  const [token, setToken] = useState('')
  const [cooldown, setCooldown] = useState(10)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  async function act(action: 'enable' | 'disable' | 'test') {
    setBusy(true)
    try {
      if (action === 'test') {
        const result = await request<{ state: string }>('/phone/test', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KneeCare-Plan-Token': token }, body: '{}',
        })
        setMessage('Test request: ' + result.state + '. Provider status updates below.')
      } else {
        await configurePhone(action === 'enable', cooldown, token)
        setMessage(action === 'enable' ? 'Enabled in this browser.' : 'Disabled.')
      }
      setToken('')
    } catch (error) {
      setMessage(error instanceof ApiError && error.status === 403
        ? 'Administrator authorization required.' : 'Phone request failed. Check the backend and its private provider configuration.')
    } finally { setBusy(false) }
  }
  return <section className="panel"><h2>Optional phone alerts</h2>
    <p>Telegram receives only threshold alerts while this dashboard monitors an active Hardware session. Browser sound and monitoring work offline.</p>
    <p>Configure the bot token and chat ID in the backend environment. Enter the administrator token here to enable or disable delivery or send a test.</p>
    <p role="status">{!expo ? 'Phone integration unavailable.' : !expo.configured ? 'Telegram destination not configured.' : phoneKey && expo.enabled ? 'Enabled in this browser.' : 'Off in this browser.'} Latest provider result: {expo?.last ?? 'none'}.</p>
    <label>Administrator token<input type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} /></label>
    <label>Per-channel cooldown (seconds)<input type="number" min="0" max="600" step="1" value={cooldown} onChange={e => setCooldown(e.target.valueAsNumber)} /></label>
    <div className="actions">
      <button className="secondary" disabled={busy || !expo?.configured || !token || !Number.isInteger(cooldown) || cooldown < 0 || cooldown > 600} onClick={() => void act('enable')}>Enable phone alerts</button>
      <button className="secondary" disabled={busy || !expo?.enabled || !token} onClick={() => void act('disable')}>Disable phone alerts</button>
      <button className="secondary" disabled={busy || !phoneKey || !expo?.enabled || !token} onClick={() => void act('test')}>Send test notification</button>
    </div>{message && <p role="status">{message}</p>}
  </section>
}
