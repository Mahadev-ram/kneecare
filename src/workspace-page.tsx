import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { AngleChart, Trend } from './charts'
import { library } from './demo'
import { ExerciseDemo } from './exercise-demo'
import { ApiError, angleStatus, hardwareAngle, imuAccelerationX, imuStatus, request } from './hardware'
import { SessionLimits, ThresholdFields } from './threshold-fields'
import { validSessionLimits } from './expo-monitor'
import { HistoryReset } from './history-reset'
import { PhoneSetup } from './phone-setup'
import { CalibrationGuide } from './calibration-guide'
import { HardwarePressure } from './hardware-pressure'
import { EventList, PressureBars } from './overview'
import type { Assignment, Session } from './model'
import { sessionsCsv } from './records'
import { automaticCounting, validPlan } from './session-engine'
import { useWorkspace } from './workspace-context'

function ExerciseLibrary() {
  const [query, setQuery] = useState('')
  const [params] = useSearchParams()
  const { mode, sessionActive, sessionExercise } = useWorkspace()
  const chosen = sessionExercise(params.get('exercise') ?? '')
  const results = library.filter(item => (item.name + ' ' + item.instructions).toLowerCase().includes(query.trim().toLowerCase()))
  if (chosen) return <><div className="actions library-back"><Link className="text-link" to="/exercises">Back to exercises</Link><a className="text-link" href="#session-limits">Edit limits</a></div>
    <div className="exercise-detail"><section className="panel"><p className="muted">{mode} · {automaticCounting(chosen.id) ? 'Automatic reps' : 'Observation only'}</p><h2>{chosen.name}</h2>
      <ExerciseDemo key={chosen.id} id={chosen.id} name={chosen.name} />
      {sessionActive ? <Link className="primary action-link" to="/session">Return to active session</Link>
        : <Link className="primary action-link" to={'/session?exercise=' + chosen.id}>Continue to session setup</Link>}
    </section><div className="panel">
      <SessionLimits key={chosen.id} item={chosen} />
      {!sessionActive && <div className="actions">{validSessionLimits(chosen) ? <Link className="primary action-link" to={'/session?exercise=' + chosen.id}>Use for this session</Link>
        : <small>Correct the limits above before starting.</small>}</div>}
    </div></div></>
  return <><label className="search-label">Search exercises<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by exercise name" /></label>
    {results.length ? <div className="exercise-cards">{results.map(item =>
      <section className="panel exercise-card" key={item.id}><ExerciseDemo id={item.id} name={item.name} preview />
        <span className="badge neutral">{automaticCounting(item.id) ? 'Automatic reps' : 'Observation only'}</span><h2>{item.name}</h2><p>{item.instructions}</p>
        <div className="actions"><Link className="secondary action-link" to={'/exercises?exercise=' + item.id}>View demo</Link>
        <Link className="primary action-link" to={sessionActive ? '/session' : '/session?exercise=' + item.id}>{sessionActive ? 'Return to session' : 'Start session'}</Link></div>
      </section>
    )}</div> : <p className="muted">No exercises match this search.</p>}</>
}

const fields = [
  ['min', 'Minimum angle (°)'], ['max', 'Maximum angle (°)'], ['reps', 'Repetitions'],
  ['hold', 'Hold (seconds)'], ['rest', 'Rest (seconds)'],
] as const

function PlanEditor() {
  const { plan, mode, savePlan, sessionActive, device } = useWorkspace()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Assignment[]>([])
  const [error, setError] = useState('')
  const [candidate, setCandidate] = useState('')
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  const available = library.filter(row => !draft.some(item => item.id === row.id))
  function add(bench = false) {
    const exercise = available.find(item => item.id === candidate) ?? available[0]
    if (exercise) setDraft([...draft, { ...exercise, min: bench ? 10 : NaN, max: bench ? 45 : NaN, reps: bench ? 3 : NaN, hold: bench ? 0 : NaN, rest: bench ? 0 : NaN, completed: 0, ...(bench ? { angleLimit: 45, loadLimit: 25000, instructions: exercise.instructions + ' (Engineering demonstration settings.)' } : {}) }])
    setCandidate('')
  }
  return <section className="panel"><h2>{mode === 'DEMO' ? 'Foundation mobility · DEMO' : 'Local hardware plan'}</h2>
    <p className="muted">{mode === 'DEMO' ? 'Illustrative targets and exercises require clinician approval for real use.' : 'Enter targets supplied by the treating clinician. Saving requires the local administrator token.'}</p>
    <p className="muted">Bench presets are engineering demonstration settings. Changes apply to the next session.</p>
    {editing ? <form onSubmit={async event => {
      event.preventDefault()
      if (!draft.every(row => validPlan({ min: row.min, max: row.max, reps: row.reps, hold: row.hold, rest: row.rest }))) {
        setError('Enter an angle range at least 2° wide within 0–180°, 1–250 whole repetitions, hold 0–120 s, and rest 0–600 s.')
        return
      }
      if (!draft.every(validSessionLimits)) {
        setError('Use an upper alert from 1 to 180 degrees and whole Load index limits from 1 to 32,767.')
        return
      }
      if (saving) return
      setSaving(true)
      try {
        await savePlan(draft, token)
        setToken('')
        setEditing(false)
      } catch (error) {
        setError(error instanceof ApiError
          ? error.status === 403 || error.status === 401 ? 'Authorization failed. Check the administrator token.'
            : error.status === 422 || error.status === 400 ? 'The backend rejected the assignment settings. Check the values and try again.'
              : [502, 503, 504].includes(error.status) ? 'Could not reach the backend through the dashboard proxy. Your unsaved edits are still in the form.'
                : 'The backend could not save the plan (HTTP ' + error.status + ').'
          : 'Could not reach the backend. Your unsaved edits are still in the form.')
      } finally { setSaving(false) }
    }}>
      {draft.map(item => <fieldset key={item.id} className="plan-fields"><legend>{item.name}</legend>
        <div className="plan-grid">{fields.map(([key, label]) => <label key={key}>{label}<input type="number" step={key === 'reps' ? '1' : 'any'}
          value={Number.isFinite(item[key]) ? item[key] : ''} onChange={event => {
            const value = event.currentTarget.valueAsNumber
            setDraft(previous => previous.map(row => row.id === item.id ? { ...row, [key]: value } : row))
          }} /></label>)}
          <ThresholdFields item={item} device={mode === 'HARDWARE' ? device : null}
            update={patch => setDraft(previous => previous.map(row => row.id === item.id ? { ...row, ...patch } : row))} />
        </div><button type="button" className="secondary" onClick={() => setDraft(draft.filter(row => row.id !== item.id))}>Remove {item.name}</button>
      </fieldset>)}
      {available.length > 0 && <div className="add-exercise"><label>Add an exercise<select value={candidate || available[0].id} onChange={event => setCandidate(event.target.value)}>{available.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <button type="button" className="secondary" onClick={() => add()}>Add exercise</button>{mode === "HARDWARE" && <button type="button" className="secondary" onClick={() => add(true)}>Use engineering bench preset</button>}</div>}
      {mode === "HARDWARE" && <label>Administrator token<input type="password" autoComplete="off" required value={token} onChange={event => setToken(event.target.value)} /></label>}
      {error && <p role="alert" className="muted">{error}</p>}
      <div className="actions"><button type="submit" className="primary" disabled={saving}>Save plan</button><button type="button" className="secondary" disabled={saving} onClick={() => { setEditing(false); setToken("") }}>Cancel editing</button></div>
    </form> : <>
      {!plan.length && <p className="muted">No exercises assigned.</p>}
      {plan.map(item => <div className="data-row" key={item.id}><div><strong>{item.name}</strong><small>{item.min}–{item.max}° target · {item.hold}s hold · {item.rest}s rest</small></div><span className="badge neutral">{item.reps} reps</span><Link className="text-link" to={'/session?start=1&exercise=' + encodeURIComponent(item.id)}>Start this exercise</Link></div>)}
      <div className="actions"><button className="secondary" disabled={sessionActive} onClick={() => { setDraft(plan); setError(''); setEditing(true) }}>Edit plan</button><Link className="text-link" to="/session">Open live session</Link></div>
      {sessionActive && <small>End or cancel the active session before editing targets.</small>}
    </>}
  </section>
}

function Progress() {
  const { records, mode, pending, now, retrySessions, syncFailed } = useWorkspace()
  const [days, setDays] = useState(0)
  const [detail, setDetail] = useState<Session | null>(null)
  const [error, setError] = useState('')
  const [cursor, setCursor] = useState(0)
  const [pressureChannel, setPressureChannel] = useState("Heel")
  const shown = records.filter(row => !days || Date.parse(row.date) >= now - days * 86400000)
  async function view(record: Session) {
    setError('')
    setCursor(0)
    setDetail(record)
    if (record.measurements || record.id.startsWith('demo-')) return
    try {
      const data = await request<Session>('/sessions/' + encodeURIComponent(record.id))
      setDetail(previous => previous?.id === record.id ? data : previous)
    } catch { setError('Could not load measurement history.') }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([sessionsCsv(shown)], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'kneecare-' + mode.toLowerCase() + '-sessions.csv'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const sample = detail?.measurements?.[cursor]
  return <><section className="panel"><h2>{mode} session history</h2>
    <div className="actions report-tools"><label>Date range<select value={days} onChange={event => { setDays(Number(event.target.value)); setDetail(null) }}>
      <option value="0">All history</option><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option>
    </select></label><button className="secondary" onClick={download} disabled={!shown.length}>Export CSV</button></div>
    {pending.length > 0 && <p className="muted">{pending.length} session(s) waiting for backend sync. {syncFailed && 'Last save failed. '}
      <button className="secondary" onClick={retrySessions}>Retry save</button></p>}
    {!shown.length && <p className="muted">{records.length ? 'No sessions in this date range.' : 'Complete your first session to see readings, thresholds, and alerts here.'}</p>}
    {shown.map(session => <div className="data-row" key={session.id}><div><strong>{session.exercise}</strong><small>{new Date(session.date).toLocaleString()} · {session.completed}/{session.prescribed} reps · {session.outcome}</small></div>
      <span>{pending.includes(session.id) ? 'Queued locally' : session.duration == null ? '' : session.duration.toFixed(1) + ' s'}</span>
      <button className="secondary" onClick={() => void view(session)}>View details</button></div>)}
  </section>
  {detail && <section className="panel spaced"><header className="panel-head"><div><h2>{detail.exercise}</h2><p>{detail.source} · {new Date(detail.date).toLocaleString()} · {detail.outcome}</p></div><button className="secondary" onClick={() => setDetail(null)}>Close details</button></header>
    <p>{detail.completed}/{detail.prescribed} reps · {detail.duration == null ? 'Duration unavailable' : detail.duration.toFixed(1) + ' s active'} · Peak estimate {detail.peak == null ? 'unavailable' : detail.peak.toFixed(1) + '°'}</p>
    {error && <p role="alert">{error}</p>}
    <AngleChart points={(detail.measurements ?? []).map(row => ({ label: new Date(row.timestamp).toLocaleTimeString(), angle: row.angle }))} unit="Estimated knee angle" timeLabel="Sample time" />
    {sample && detail.measurements && <><label>Replay sample<input type="range" min={0} max={detail.measurements.length - 1} value={cursor} onChange={event => setCursor(Number(event.target.value))} /></label>
      <p>{new Date(sample.timestamp).toLocaleString()} · {sample.angle == null ? 'Angle unavailable' : sample.angle.toFixed(1) + '° estimated'}</p><PressureBars readings={sample.pressure} /></>}
    {detail.source === 'HARDWARE' && !!detail.measurements?.length && <>
      <label>Measured FSR voltage trend<select value={pressureChannel} onChange={event => setPressureChannel(event.target.value)}>
        {['Heel', 'Medial forefoot', 'Lateral forefoot', 'Toe'].map(name => <option key={name}>{name}</option>)}
      </select></label>
      <AngleChart points={detail.measurements.map(row => ({ label: new Date(row.timestamp).toLocaleTimeString(),
        angle: row.pressure.find(channel => channel.region === pressureChannel)?.voltage ?? null }))}
        unit={pressureChannel + ' measured voltage'} suffix=" V" timeLabel="Sample time" />
    </>}
    <h2>Session limits</h2><p className="limit-summary">{detail.events?.find(event => event.title === 'Session thresholds')?.description ?? 'Limits were not recorded for this session.'}</p>
    <h2>Recorded events</h2><EventList events={detail.events ?? []} />
  </section>}<HistoryReset key={mode} onCleared={() => setDetail(null)} /></>
}

function Pressure() {
  const { sample, mode, displayDevice } = useWorkspace()
  if (mode === 'HARDWARE') return <section className="panel"><h2>Four FSR channels</h2>
    <p>Relative bench readings from calibrated baselines.</p><HardwarePressure device={displayDevice} /></section>
  const readings = sample?.pressure ?? []
  const available = readings.filter(row => row.raw != null && row.voltage != null).length
  return <section className="panel"><h2>Four FSR channels · {mode}</h2>
    <p className="muted">{available}/4 channels available. Relative shares use the sum of simulated ADC counts. Calibrated force is unavailable.</p>
    <PressureBars readings={readings} />
    <div className="rows">{readings.map(row => <div className="data-row" key={row.region}>
      <strong>{row.region}</strong><span>{row.raw == null || row.voltage == null ? 'Unavailable' : row.raw + ' ADC / ' + row.voltage.toFixed(3) + ' V'}</span>
    </div>)}</div>
  </section>
}

function DevicePage() {
  const { mode, changeMode, online, device, sessionActive, displayMode, changeDisplay } = useWorkspace()
  const packet = device.packet
  const fresh = online && device.state === "connected"
  const calibration = fresh ? packet?.calibration : null
  function acceleration(sensor: 'imu_thigh' | 'imu_shin') {
    const value = imuAccelerationX(device, sensor)
    return value == null ? 'Unavailable' : value.toFixed(2) + ' m/s\u00b2'
  }
  return <><section className="panel"><h2>Data source and connection</h2>
    <label>Display response<select value={displayMode} onChange={event => changeDisplay(event.target.value === 'Steady' ? 'Steady' : 'Normal')}>
      <option>Normal</option><option>Steady</option></select></label>
    <p className="muted">Steady adds a 1-second display filter to incoming hardware samples. Alerts and recordings use the original readings.</p>
    <label>Data source<select value={mode} disabled={sessionActive} onChange={event => changeMode(event.target.value === 'HARDWARE' ? 'HARDWARE' : 'DEMO')}><option value="DEMO">DEMO · simulator</option><option value="HARDWARE">HARDWARE · ESP32</option></select></label>
    {sessionActive && <p className="muted">End or cancel the session to switch sources.</p>}
    {[
      ['Backend', online ? 'Available' : 'Unavailable'], ['ESP32 telemetry', device.state],
      ['Connection details', online ? device.reason ?? 'Fresh telemetry received' : 'API unavailable or still connecting'],
      ['Last receipt', device.last_seen ? new Date(device.last_seen).toLocaleString() : 'Unavailable'],
      ['Sample age', device.age_seconds != null ? device.age_seconds.toFixed(1) + ' s' : 'Unavailable'],
      ['Sequence', packet?.sequence ?? 'Unavailable'],
      ['ADC', packet?.adc ?? 'Unspecified'],
      ['Calibration', calibration ? 'IMU ' + calibration.imu + ' · FSR ' + calibration.fsr + ' · ' + calibration.progress + '%' : 'Unavailable'],
      ['Prototype alert', fresh && packet?.alert ? 'Above configured demonstration angle' : fresh ? 'None reported' : 'Unavailable'],
      ['Sensor diagnostic', packet?.diagnostic ?? 'None reported'],
      ['Device ID', packet?.device_id ?? 'Unavailable'], ['Firmware', packet?.firmware_version ?? 'Unavailable'],
      ['Last hardware sample', packet ? new Date(packet.timestamp).toLocaleString() : 'Unavailable'],
      ['Thigh IMU', imuStatus(device, 'imu_thigh')], ['Shin IMU', imuStatus(device, 'imu_shin')],
      ['Thigh acceleration X', acceleration('imu_thigh')], ['Shin acceleration X', acceleration('imu_shin')],
      ['Angle pipeline', angleStatus(device)],
      ['Angle estimator', packet?.angle?.algorithm === 'relative_hinge_gyro_v1' ? 'Relative hinge gyro · unvalidated, may drift'
        : packet?.angle?.algorithm ?? 'Unavailable'],
    ].map(([label, value]) => <div className="data-row" key={label}><strong>{label}</strong><span className="muted">{value}</span></div>)}
    <p className="muted">At 115200 baud, send z with the mounted IMUs straight and still, or f with all FSR channels unloaded. Calibration progress appears here while telemetry is live.</p>
    <details><summary>Connection troubleshooting</summary><p>Check serial output for Wi-Fi, SNTP, and HTTP errors. Verify the LAN IPv4 address, port 8000, backend bind address, and private-network firewall rule.</p></details>
    <Link className="text-link" to="/pressure">Inspect FSR channels</Link>
  </section><PhoneSetup /><CalibrationGuide /></>
}

export function WorkspacePage({ title, path }: { title: string; path: string }) {
  const { mode, records, events, sample, device, displayDevice } = useWorkspace()
  let content
  switch (path) {
    case '/exercises': content = <ExerciseLibrary />; break
    case '/plan': content = <PlanEditor key={mode} />; break
    case '/pressure': content = <Pressure />; break
    case '/rom': content = <section className="panel"><h2>Range of motion · {mode}</h2><p>Current estimate {mode === 'HARDWARE' ? (displayDevice.state === 'connected' && hardwareAngle(displayDevice.packet) != null ? angleStatus(displayDevice) : angleStatus(device)) : sample?.angle == null ? 'unavailable' : sample.angle.toFixed(1) + '\u00b0'} · Goniometer validation pending</p>{mode === 'HARDWARE' && <p>Thigh: {imuStatus(device, 'imu_thigh')} | Shin: {imuStatus(device, 'imu_shin')}</p>}<Trend sessions={[...records].reverse()} /></section>; break
    case '/progress': content = <Progress key={mode} />; break
    case '/device': content = <DevicePage />; break
    default: content = <section className="panel"><h2>{mode} event log</h2><EventList events={events} /></section>
  }
  return <><section className="intro"><div><h1>{title}</h1></div></section>{content}</>
}


