import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { AngleChart } from './charts'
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
    angle: assignment.id === 'extension' ? 75 - 65 * fraction : assignment.id === 'raise' ? 0 : start + (peak - start) * fraction }
}

type Runtime = {
  clock: Clock; assignment?: Assignment; started: number; after: number; rep: RepState; measurements: Sample[]
  events: EventEntry[]; peak: number | null; lastHardware: number; lastCountMs: number; warning: boolean; lost: boolean; id: string; deviceId?: string
}
function initialRuntime(): Runtime {
  return { clock: ready, started: 0, after: 0, rep: emptyRep, measurements: [], events: [], peak: null,
    lastHardware: -Infinity, lastCountMs: -Infinity, warning: false, lost: false, id: '' }
}

function addEvent(run: Runtime, source: Mode, title: string, description: string, severity: EventEntry['severity'] = 'Info') {
  if (run.events.length === 500) run.events.shift()
  run.events.push({ time: new Date().toISOString(), title, description, severity, source })
}

const initialScreen = { clock: ready, count: 0, hold: 0, rest: 0, ms: 0, sample: null as Sample | null,
  events: [] as EventEntry[], trace: [] as Sample[], assignment: undefined as Assignment | undefined }

export function LiveSession({ visible }: { visible: boolean }) {
  const workspace = useWorkspace()
  const { mode, plan, sample, device, sessionActive, setSessionActive, saveSession } = workspace
  const [params, setParams] = useSearchParams()
  const selection = params.get('exercise') ?? ''
  const [screen, setScreen] = useState(initialScreen)
  const runtime = useRef<Runtime>(initialRuntime())
  const latestHardware = useRef<Sample | null>(null)
  const selected = plan.find(row => row.id === selection) ?? plan[1] ?? plan[0]

  useEffect(() => { latestHardware.current = mode === 'HARDWARE' ? sample : null }, [mode, sample])


  useEffect(() => {
    if (!sessionActive || screen.clock.phase !== "running") return
    const timer = window.setInterval(() => {
      const run = runtime.current
      const current = run.assignment
      if (run.clock.phase !== 'running' || !current) return
      const ms = elapsed(run.clock, performance.now())
      const hardware = latestHardware.current
      const input = mode === 'DEMO' ? simulatedSample(current, ms, run.started) : hardware?.deviceId === run.deviceId ? hardware : null
      const captured = input ? Date.parse(input.timestamp) : -Infinity
      if (mode === 'HARDWARE' && !input) {
        if (!run.lost) addEvent(run, mode, 'Telemetry unavailable', 'Waiting for a fresh hardware sample.', 'Notice')
        run.lost = true
        run.rep = resetMovement(run.rep)
      } else if (input && (mode === 'DEMO' || (captured > run.lastHardware && captured >= run.after))) {
        run.lost = false
        run.lastHardware = captured
        run.measurements.push(input)
        if (run.measurements.length > 3600) run.measurements.shift()
        if (input.angle != null) {
          run.peak = run.peak == null ? input.angle : Math.max(run.peak, input.angle)
          const above = automaticCounting(current.id) && input.angle > current.max
          if (above && !run.warning) addEvent(run, mode, 'Angle above configured range', 'Estimated angle exceeded the session target.', 'Notice')
          run.warning = above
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
      setScreen({ clock: run.clock, count: run.rep.count, hold: run.rep.holdMs, rest, ms,
        sample: mode === 'HARDWARE' && (!input || captured < run.after) ? null : input, events: [...run.events], trace: run.measurements.slice(-120), assignment: current })
    }, 100)
    return () => window.clearInterval(timer)
  }, [sessionActive, mode, screen.clock.phase])

  function act(action: 'start' | 'pause' | 'resume' | 'end' | 'cancel') {
    const now = performance.now()
    const current = plan.find(row => row.id === selection) ?? plan[1] ?? plan[0]
    if (action === 'start') {
      if (!current || (mode === 'HARDWARE' && device.state !== 'connected')) return
      const started = Date.now()
      runtime.current = { ...initialRuntime(), assignment: { ...current }, started, after: started,
        id: crypto.randomUUID(), deviceId: device.packet?.device_id, clock: transition(ready, action, now) }
      addEvent(runtime.current, mode, 'Session started', current.name)
      setSessionActive(true)
      setScreen({ ...initialScreen, clock: runtime.current.clock, events: [...runtime.current.events], assignment: current })
      return
    }
    const run = runtime.current
    if (!run.assignment) return
    const next = transition(run.clock, action, now, run.rep.count === run.assignment.reps)
    if (next === run.clock) return
    run.clock = next
    if (action === 'pause' || action === 'resume') {
      run.rep = resetMovement(run.rep)
      run.warning = false
      run.after = Date.now()
      addEvent(run, mode, action === 'pause' ? 'Session paused' : 'Session resumed', run.assignment.name)
    } else {
      addEvent(run, mode, 'Session ended', next.outcome ?? 'ended early')
      const result: Session = { id: run.id, assignmentId: run.assignment.id, date: new Date(run.started).toISOString(),
        exercise: run.assignment.name, completed: run.rep.count, prescribed: run.assignment.reps, peak: run.peak,
        duration: next.accumulated / 1000, source: mode, outcome: next.outcome!, measurements: run.measurements, events: run.events }
      saveSession(result)
      setSessionActive(false)
    }
    setScreen(value => ({ ...value, clock: next, hold: run.rep.holdMs, ms: elapsed(next, now), events: [...run.events] }))
  }

  const { clock } = screen
  const locked = clock.phase === 'running' || clock.phase === 'paused'
  const target = locked || clock.phase === 'completed' ? screen.assignment : selected
  const angle = screen.sample?.angle
  const points = visible ? screen.trace.map(row => ({
    label: new Date(row.timestamp).toLocaleTimeString(), angle: row.angle,
  })) : []
  const feedback = angle == null || !target ? 'Angle unavailable' : !automaticCounting(target.id) ? 'Angle observation only' : angle < target.min ? 'Below configured target' :
    angle > target.max ? 'Above configured target' : 'Within configured target'

  return <><section className="intro"><div><h1>Live Session</h1><p>{mode} · {mode === 'DEMO' ? 'Simulated exercise stream' : 'ESP32 telemetry and estimated angles'}</p></div></section>
    <div className="dashboard-grid"><section className="panel"><h2>Exercise controls</h2>
      {target ? <><label htmlFor="exercise">Assigned exercise</label>
        <select id="exercise" value={locked ? target.id : (plan.find(row => row.id === selection) ?? plan[1] ?? plan[0])?.id ?? ''} disabled={locked}
          onChange={event => { setParams({ exercise: event.target.value }, { replace: true }); runtime.current = initialRuntime(); setScreen(initialScreen) }}>
          {plan.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
        <p className="muted">{target.instructions}</p>
        <p>{target.min}–{target.max}° target · {target.reps} reps · {target.hold}s hold · {target.rest}s rest</p>
        <p role="status">{clock.outcome ?? clock.phase} · Active time {(screen.ms / 1000).toFixed(1)} s</p>
        {automaticCounting(target.id) ? <><p>Repetitions {screen.count}/{target.reps} · Remaining {Math.max(0, target.reps - screen.count)}</p>
        <p>Hold {(screen.hold / 1000).toFixed(1)} s · Rest left {(screen.rest / 1000).toFixed(1)} s</p></> : <p>Automatic counting unavailable for this movement. This session records observations only.</p>}
        {mode === 'HARDWARE' && device.state !== 'connected' && <p className="muted">Waiting for fresh telemetry.</p>}
        <div className="actions">
          {!locked && <button className="primary" disabled={!plan.length || (mode === 'HARDWARE' && device.state !== 'connected')} onClick={() => act('start')}>Start {mode === 'DEMO' ? 'simulated' : 'hardware'} session</button>}
          {clock.phase === 'running' && <button className="primary" onClick={() => act('pause')}>Pause</button>}
          {clock.phase === 'paused' && <button className="primary" onClick={() => act('resume')}>Resume</button>}
          {locked && <><button className="secondary" onClick={() => act('end')}>End session</button><button className="secondary" onClick={() => act('cancel')}>Cancel session</button></>}
          {clock.phase === 'completed' && <Link className="text-link" to="/progress">View session records</Link>}
        </div></> : <p>No exercises assigned for {mode}. <Link className="text-link" to="/plan">Open rehabilitation plan</Link></p>}
    </section><section className="panel"><h2>Estimated knee angle</h2>
      <p className="muted">{angle == null ? feedback : angle.toFixed(1) + '° · ' + feedback} · Unvalidated</p>
      {points.some(point => point.angle != null) && <AngleChart points={points} unit="Estimated knee angle" timeLabel="Sample time" />}</section>
    <section className="panel"><h2>Plantar loading · {mode}</h2><PressureBars readings={screen.sample?.pressure ?? []} /></section>
    <section className="panel"><h2>Session events</h2><EventList events={[...screen.events].reverse()} /></section></div></>
}






