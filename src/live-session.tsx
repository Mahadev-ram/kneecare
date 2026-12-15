import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { AngleChart } from './charts'
import { angleStatus, channelLoadIndex, hardwareAngle, loadIndex, regions, request, sensorKeys } from './hardware'
import type { Device } from './hardware'
import { HardwarePressure } from './hardware-pressure'
import { ExerciseDemo } from './exercise-demo'
import { evaluateLimits, limitSummary, newAlertState, resetMargin, sessionSettings, validSessionLimits } from './expo-monitor'
import { SessionLimits } from './threshold-fields'
import type { AlertState, LimitSignal } from './expo-monitor'
import { demoSource } from './demo'
import { EventList, PressureBars } from './overview'
import type { Assignment, Sample, Session } from './model'
import type { EventEntry, Mode } from './records'
import { automaticCounting, elapsed, emptyRep, measure, ready, repConfig, resetMovement, transition } from './session-engine'
import type { Clock, RepState } from './session-engine'
import { useWorkspace } from './workspace-context'

function simulatedSample(assignment: Assignment, ms: number, epoch: number): Sample {
  const { start } = repConfig(assignment)
  const peak = (assignment.min + assignment.max) / 2
  const hold = assignment.hold * 1000 + 900
  const t = ms % (4500 + hold + assignment.rest * 1000)
  const fraction = Math.max(0, Math.min(1, (t - 1000) / 1000, (3000 + hold - t) / 1000))
  return { ...demoSource.sample(ms / 1000, epoch)!, timestamp: new Date(epoch + ms).toISOString(),
    angle: assignment.id === 'extension' ? 75 - 65 * fraction : assignment.id === 'raise' ? 0 :
      assignment.id === 'curl' ? 10 + 65 * fraction : assignment.id === 'heel-raise' ? 85 : start + (peak - start) * fraction }
}

type Runtime = {
  clock: Clock; assignment?: Assignment; started: number; after: number; rep: RepState; measurements: Sample[]
  events: EventEntry[]; peak: number | null; lastHardware: number; lastCountMs: number; limits: AlertState; alert: string; conditions: Set<string>; lastHeel?: number; lost: boolean; id: string; deviceId?: string; lastPacket?: string
}
function initialRuntime(): Runtime {
  return { clock: ready, started: 0, after: 0, rep: emptyRep, measurements: [], events: [], peak: null,
    lastHardware: -Infinity, lastCountMs: -Infinity, limits: newAlertState(-Infinity), alert: '', conditions: new Set(), lost: false, id: '' }
}

function addEvent(run: Runtime, source: Mode, title: string, description: string, severity: EventEntry['severity'] = 'Info') {
  if (run.events.length === 500) run.events.splice(2, 1)
  run.events.push({ time: new Date().toISOString(), title, description, severity, source })
}

function beep(context: AudioContext | null, delay = 0) {
  if (context?.state !== 'running') return
  const tone = context.createOscillator()
  const volume = context.createGain()
  tone.frequency.value = 660
  const start = context.currentTime + delay
  volume.gain.setValueAtTime(0.13, start)
  volume.gain.exponentialRampToValueAtTime(0.001, start + 0.21)
  tone.connect(volume).connect(context.destination)
  tone.start(start)
  tone.stop(start + 0.22)
}

function limitsFor(assignment: Assignment, input: Sample, device: Device | null, mode: Mode): LimitSignal[] {
  const { angleLimit, angleEnabled, loadLimits } = sessionSettings(assignment)
  return [
    ...(angleEnabled ? [{ key: 'angle', label: 'Knee angle', value: input.angle, limit: angleLimit, margin: resetMargin.angle, unit: 'degrees' }] : []),
    ...sensorKeys.flatMap((key, index) => {
      const limit = loadLimits[key]
      const value = mode === 'DEMO' ? loadIndex(input.pressure[index]?.voltage) : device ? channelLoadIndex(device, key) : null
      return limit == null ? [] : [{ key, label: regions[index] + ' load index', value,
        limit, margin: resetMargin.load, unit: 'index units' }]
    }),
  ]
}

const initialScreen = { recordId: '', sampleCount: 0, alert: '', clock: ready, count: 0, hold: 0, rest: 0, ms: 0, sample: null as Sample | null,
  events: [] as EventEntry[], trace: [] as Sample[], assignment: undefined as Assignment | undefined }

export function LiveSession({ visible }: { visible: boolean }) {
  const workspace = useWorkspace()
  const { mode, plan, sample, device, sessionActive, setSessionActive, saveSession, selectedId, setSelectedId, setActiveEvents, displayDevice, pending, syncFailed, retrySessions, phoneKey, expo, historyBusy, online, sessionExercise } = workspace
  const [params, setParams] = useSearchParams()
  const selection = params.get('exercise') ?? ''
  const lastIntent = useRef('')
  const phone = useRef('')
  const [watch, setWatch] = useState(false)
  const [showLimits, setShowLimits] = useState(false)
  const [sound, setSound] = useState('Muted')
  const audio = useRef<AudioContext | null>(null)
  const muted = useRef(true)
  const packet = useRef<Device | null>(null)
  const [screen, setScreen] = useState(initialScreen)
  const runtime = useRef<Runtime>(initialRuntime())
  const latestHardware = useRef<Sample | null>(null)
  const selected = sessionExercise(visible && selection ? selection : selectedId) ??
    (!selection && mode === 'DEMO' ? plan[1] ?? plan[0] : undefined)
  const activeSelection = selected?.id
  useEffect(() => {
    if (visible && activeSelection) setSelectedId(activeSelection)
  }, [visible, activeSelection, setSelectedId])
  useEffect(() => () => { if (audio.current) void audio.current.close() }, [])

  async function enableSound() {
    try {
      audio.current ??= new AudioContext()
      await audio.current.resume()
      muted.current = false
      setSound('Sound enabled')
      beep(audio.current)
    } catch { setSound('Sound unavailable') }
  }

  useEffect(() => { phone.current = expo?.enabled ? phoneKey : '' }, [phoneKey, expo?.enabled])
  useEffect(() => { latestHardware.current = mode === 'HARDWARE' ? sample : null; packet.current = mode === 'HARDWARE' ? device : null }, [mode, sample, device])


  useEffect(() => {
    if (!sessionActive || screen.clock.phase !== "running") return
    const timer = window.setInterval(() => {
      const run = runtime.current
      const current = run.assignment
      if (run.clock.phase !== 'running' || !current) return
      const lastEvent = run.events.at(-1)
      const ms = elapsed(run.clock, performance.now())
      const hardware = latestHardware.current
      const input = mode === 'DEMO' ? simulatedSample(current, ms, run.started) : hardware?.deviceId === run.deviceId ? hardware : null
      const captured = input ? Date.parse(input.timestamp) : -Infinity
      const deviceSample = mode === 'HARDWARE' ? packet.current : null
      const incoming = deviceSample?.packet
      const packetId = incoming ? JSON.stringify([incoming.boot_id, incoming.sequence]) : undefined
      if (mode === 'HARDWARE' && !input) {
        if (!run.lost) addEvent(run, mode, 'Telemetry unavailable', 'Waiting for a fresh hardware sample.', 'Notice')
        run.lost = true
        run.alert = ''
        run.rep = resetMovement(run.rep)
      } else if (input && (mode === 'DEMO' || (packetId && packetId !== run.lastPacket && captured > run.lastHardware && captured >= run.after))) {
        if (run.lost) addEvent(run, mode, 'Signal recovered', current.name + ' | Fresh telemetry at ' + input.timestamp)
        run.lost = false
        run.lastHardware = captured
        run.lastPacket = packetId
        run.measurements.push(input)
        if (run.measurements.length > 3600) run.measurements.shift()
        if (input.angle != null) {
          run.peak = run.peak == null ? input.angle : Math.max(run.peak, input.angle)
        }
        const signals = limitsFor(current, input, deviceSample, mode)
        const raised = evaluateLimits(run.limits, captured, signals)
        if (raised.length) {
          const descriptions = raised.map(signal => signal.label + ' ' + signal.value + ' reached limit ' + signal.limit + ' ' + signal.unit)
          raised.forEach((signal, index) => {
            addEvent(run, mode, signal.label + ' limit reached',
              current.name + ' | ' + descriptions[index] + ' | sample ' + input.timestamp + ' | session ' + run.id, 'Notice')
            if (!muted.current) beep(audio.current, index * .24)
            const currentPacket = deviceSample?.packet
            if (phone.current && currentPacket) void request('/phone/crossing', {
              method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KneeCare-Phone-Key': phone.current },
              body: JSON.stringify({ session: run.id, boot: currentPacket.boot_id, sequence: currentPacket.sequence,
                channel: signal.key, value: signal.value, limit: signal.limit }),
            }).catch(() => { /* Local alert already recorded. Delivery status is available in Device settings. */ })
          })
          run.alert = descriptions.join(' / ') + ' | ' + new Date(captured).toLocaleTimeString()
        } else {
          run.alert = signals.filter(signal => signal.value != null && run.limits.latched.has(signal.key))
            .map(signal => signal.label + ' ' + signal.value + ' | limit ' + signal.limit + ' ' + signal.unit).join(' / ')
        }
        if (deviceSample?.packet) {
          const notes = sensorKeys.flatMap((key, index) => deviceSample.packet?.fsr[key]?.error === 'rail_or_range'
            ? [regions[index] + ' channel saturated or out of range'] : [])
          if (input.angle == null) notes.push(angleStatus(deviceSample))
          const heel = deviceSample.packet.fsr.heel
          if (heel.status === 'ok' && heel.voltage_v != null) {
            if (run.lastHeel != null && Math.abs(heel.voltage_v - run.lastHeel) >= .02 && !run.conditions.has('Heel channel responding')) {
              notes.push('Heel channel responding')
              addEvent(run, mode, 'Heel channel responding', current.name + ' | Heel ' + heel.voltage_v.toFixed(3) + ' V | sample ' + input.timestamp)
            } else if (run.conditions.has('Heel channel responding')) notes.push('Heel channel responding')
            run.lastHeel = heel.voltage_v
          }
          for (const note of notes) {
            if (note !== 'Heel channel responding' && !run.conditions.has(note)) addEvent(run, mode, note, current.name + ' | sample ' + input.timestamp)
          }
          run.conditions = new Set(notes)
        }
        if (automaticCounting(current.id) && run.rep.count < current.reps && ms - run.lastCountMs >= current.rest * 1000) {
          const before = run.rep.count
          run.rep = measure(run.rep, input.angle, mode === 'DEMO' ? ms : captured, repConfig(current))
          if (run.rep.count > before) {
            run.lastCountMs = ms
            addEvent(run, mode, run.rep.count === current.reps ? 'Repetition target reached' : 'Repetition counted', run.rep.count + ' of ' + current.reps + ' repetitions')
          }
        }
      }
      const rest = Math.max(0, current.rest * 1000 - (ms - run.lastCountMs))
      if (lastEvent !== run.events.at(-1)) setActiveEvents([...run.events])
      setScreen({ recordId: '', sampleCount: run.measurements.length, alert: run.alert, clock: run.clock, count: run.rep.count, hold: run.rep.holdMs, rest, ms,
        sample: mode === 'HARDWARE' && (!input || captured < run.after) ? null : input, events: [...run.events], trace: run.measurements.slice(-120), assignment: current })
    }, 100)
    return () => window.clearInterval(timer)
  }, [sessionActive, mode, screen.clock.phase, setActiveEvents])

  function act(action: 'start' | 'pause' | 'resume' | 'end' | 'cancel') {
    const now = performance.now()
    const current = selected
    if (action === 'start') {
      if (historyBusy || runtime.current.clock.phase === 'running' || runtime.current.clock.phase === 'paused' || !current || !validSessionLimits(current) || (mode === 'HARDWARE' && device.state !== 'connected')) return
      const started = Date.now()
      const settings = sessionSettings(current)
      runtime.current = { ...initialRuntime(), assignment: settings, started, after: Math.max(started, Date.parse(sample?.timestamp ?? '') || 0),
        limits: newAlertState(Math.max(started, Date.parse(sample?.timestamp ?? '') || 0)),
        id: crypto.randomUUID(), deviceId: device.packet?.device_id, clock: transition(ready, action, now) }
      addEvent(runtime.current, mode, 'Session started', current.name)
      addEvent(runtime.current, mode, 'Session thresholds', current.name + ' | Target ' + settings.min + '-' + settings.max +
        ' degrees | Upper alert ' + (settings.angleEnabled ? settings.angleLimit + ' degrees' : 'off') +
        ' | Load limits ' + sensorKeys.map((key, index) => regions[index] + ' ' + (settings.loadLimits[key] ?? 'off')).join(', ') +
        ' | Rest ' + settings.rest + ' s | Hold ' + settings.hold + ' s | Reps ' + settings.reps)
      setActiveEvents([...runtime.current.events])
      setSessionActive(true)
      setScreen({ ...initialScreen, clock: runtime.current.clock, events: [...runtime.current.events], assignment: settings })
      return
    }
    const run = runtime.current
    if (!run.assignment) return
    const next = transition(run.clock, action, now, run.rep.count === run.assignment.reps)
    if (next === run.clock) return
    run.clock = next
    run.alert = ''
    run.after = Math.max(Date.now(), Date.parse(sample?.timestamp ?? '') || 0)
    run.limits.last = Math.max(run.limits.last, run.after)
    run.conditions.clear()
    run.lost = false
    run.lastHeel = undefined
    if (action === 'pause' || action === 'resume') {
      run.rep = resetMovement(run.rep)
      addEvent(run, mode, action === 'pause' ? 'Session paused' : 'Session resumed', run.assignment.name)
    } else {
      addEvent(run, mode, 'Session ended', next.outcome ?? 'ended early')
      const result: Session = { id: run.id, assignmentId: run.assignment.id, date: new Date(run.started).toISOString(),
        exercise: run.assignment.name, completed: run.rep.count, prescribed: run.assignment.reps, peak: run.peak,
        duration: next.accumulated / 1000, source: mode, outcome: next.outcome!, measurements: run.measurements, events: run.events }
      saveSession(result)
      setSessionActive(false)
    }
    setActiveEvents(next.phase === 'completed' ? [] : [...run.events])
    setScreen(value => ({ ...value, alert: '', recordId: next.phase === 'completed' ? run.id : value.recordId, clock: next, hold: run.rep.holdMs, ms: elapsed(next, now), events: [...run.events] }))
  }

  const startFromLink = useEffectEvent(() => {
    if (!visible || params.get('start') !== '1' || !selected) return
    if (lastIntent.current === selection) return
    lastIntent.current = selection
    setParams({ exercise: selection }, { replace: true })
    act('start')
  })
  const intent = params.get('start')
  useEffect(() => {
    if (intent !== '1') lastIntent.current = ''
    else startFromLink()
  }, [intent, visible, selected?.id, selection])

  const { clock } = screen
  const locked = clock.phase === 'running' || clock.phase === 'paused'
  const target = locked ? screen.assignment : selected
  const canStart = !!target && validSessionLimits(target) && !historyBusy && (mode !== 'HARDWARE' || device.state === 'connected')
  const effective = target && sessionSettings(target)
  const angle = mode === 'HARDWARE' ? (displayDevice.state === 'connected' ? hardwareAngle(displayDevice.packet) : null) : (locked ? screen.sample?.angle : sample?.angle) ?? null
  const points = visible ? screen.trace.map(row => ({
    label: new Date(row.timestamp).toLocaleTimeString(), angle: row.angle,
  })) : []
  const feedback = angle == null ? (mode === 'HARDWARE' ? angleStatus(device) : 'Angle unavailable') : !target ? 'Choose an exercise for target feedback' : !automaticCounting(target.id) ? 'Angle observation only' : angle < target.min ? 'Below configured target' :
    angle > target.max ? 'Above configured target' : 'Within configured target'

  return <><section className="intro"><div><h1>Live Session</h1><p>{mode} · {mode === 'DEMO' ? 'Simulated exercise stream' : 'ESP32 telemetry and estimated angles'}</p></div></section>
    <div className="dashboard-grid"><section className="panel"><h2>Exercise controls</h2>
      {target && <><label htmlFor="exercise">Selected exercise</label>
        <select id="exercise" value={locked ? target?.id : selected?.id ?? ''} disabled={locked}
          onChange={event => { setSelectedId(event.target.value); setParams({ exercise: event.target.value }, { replace: true }); setWatch(false); runtime.current = initialRuntime(); setScreen(initialScreen) }}>
          <option value="" disabled>Choose an exercise</option>
          {plan.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
          {!plan.some(item => item.id === target.id) && <option value={target.id}>{target.name}</option>}
        </select>
        {target && <button className="secondary" onClick={() => setWatch(!watch)}>{watch ? 'Hide demo' : 'Watch demo'}</button>}</>}
      {target ? <>
        {locked && <p>{clock.phase === 'running' ? 'Recording' : 'Recording paused'} | {target.name} | {screen.sampleCount} samples</p>}
        {screen.recordId && <p>{pending.includes(screen.recordId) ? (syncFailed ? 'Save failed. Record queued locally.' : 'Waiting for backend confirmation.') : 'Saved to backend.'}
          {syncFailed && pending.includes(screen.recordId) && <button className="secondary" onClick={retrySessions}>Retry save</button>}</p>}
        {watch && <ExerciseDemo key={target.id} id={target.id} name={target.name} />}
        <p className="muted">{target.instructions}</p>
        <p>{target.min}–{target.max}° target · {target.reps} reps · {target.hold}s hold · {target.rest}s rest</p>
        <p className="limit-summary">{limitSummary(target)} <small>Foot thresholds in Load index units</small></p>
        {!locked && <button className="secondary" aria-expanded={showLimits} onClick={() => setShowLimits(!showLimits)}>{showLimits ? 'Hide session limits' : 'Edit session limits'}</button>}
        {!locked && showLimits && <SessionLimits key={target.id} item={target} />}
        <p role="status">{clock.outcome ?? clock.phase} · Active time {(screen.ms / 1000).toFixed(1)} s</p>
        {automaticCounting(target.id) ? <><p>Repetitions {screen.count}/{target.reps} · Remaining {Math.max(0, target.reps - screen.count)}</p>
        <p>Hold {(screen.hold / 1000).toFixed(1)} s · Rest left {(screen.rest / 1000).toFixed(1)} s</p></> : <p>Automatic counting unavailable for this movement. This session records observations only.</p>}
        {mode === 'HARDWARE' && device.state !== 'connected' && <p className="muted">Waiting for fresh telemetry.</p>}
        <div className="actions">
          {!locked && <button className="primary" disabled={!canStart} onClick={() => act('start')}>Start {mode === 'DEMO' ? 'simulated' : 'hardware'} session</button>}
          {!locked && !validSessionLimits(target) && <small role="status">Correct the session limits to start.</small>}
          {clock.phase === 'running' && <button className="primary" onClick={() => act('pause')}>Pause</button>}
          {clock.phase === 'paused' && <button className="primary" onClick={() => act('resume')}>Resume</button>}
          {locked && <><button className="secondary" onClick={() => act('end')}>End session</button><button className="secondary" onClick={() => act('cancel')}>Cancel session</button></>}
          {clock.phase === 'completed' && <Link className="text-link" to="/progress">View session records</Link>}
        </div></> : <p>Choose an exercise to start. <Link className="text-link" to="/exercises">Open Exercise Library</Link></p>}
        <div className="actions"><button className="secondary" onClick={() => void enableSound()}>Enable sound / Test beep</button>
        <button className="secondary" onClick={() => { muted.current = true; setSound('Muted') }}>Mute</button><span role="status">{sound}</span></div>
    </section><section className="panel"><h2>Estimated knee angle</h2>
      <p className="muted">{angle == null ? feedback : angle.toFixed(1) + '° · ' + feedback} · Unvalidated</p>
      {points.some(point => point.angle != null) && <AngleChart points={points} guides={effective ? [effective.min, effective.max, ...(effective.angleEnabled ? [effective.angleLimit] : [])] : []} unit="Estimated knee angle" timeLabel="Sample time" />}</section>
    <section className="panel"><h2>Plantar loading · {mode}</h2>{mode === 'HARDWARE' ? <HardwarePressure device={displayDevice} markers={effective?.loadLimits ?? {}} /> : <>
      <PressureBars readings={screen.sample?.pressure ?? []} />
      {screen.sample && <p className="limit-summary">Simulated Load index · {screen.sample.pressure.map(row =>
        row.region + ' ' + (loadIndex(row.voltage)?.toLocaleString() ?? 'unavailable')).join(' · ')}</p>}
    </>}</section>
    <section className="panel"><h2>Session Monitor</h2>
      <p>{target?.name ?? 'No exercise selected'} | {mode === 'DEMO' ? 'Simulated data' : device.state === 'connected' ? 'Fresh telemetry' : 'Waiting for fresh telemetry'}.
        {' '}{mode === 'HARDWARE' && angle == null ? angleStatus(device) : ''}</p>
      <p>Readiness: {online ? 'API available' : 'API unavailable'} | {sound} | Phone {phoneKey && expo?.enabled ? 'enabled' : 'off'}</p>
      {mode === 'HARDWARE' && <p>FSR baseline: {sensorKeys.map((key, index) => regions[index] + ' ' +
        (device.state === 'connected' ? device.packet?.fsr[key]?.calibration ?? 'unavailable' : 'unavailable')).join(' / ')}</p>}
      <p>Offline rules run while this dashboard is open. Rearm below the reset boundary. The margin is 3 degrees for angle and 1,000 index units for load, capped at half the limit.</p>
      {screen.alert && <p className="notice" role="alert">{screen.alert}</p>}<EventList events={[...screen.events].reverse()} /></section></div></>
}






