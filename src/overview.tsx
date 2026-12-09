import { Activity, ArrowUpRight, CalendarDays, Check, ChevronRight, ClipboardList, Gauge, Play, Radio, Target, TriangleAlert } from 'lucide-react'
import { Link } from 'react-router'
import { useWorkspace } from './workspace-context'
import { dailyTotals } from './records'
import type { EventEntry } from './records'
import { angleStatus, hardwareAngle, sourceStatus } from './hardware'
import { HardwarePressure } from './hardware-pressure'
import { Trend } from './charts'
import type { Reading } from './model'

export function PressureBars({ readings }: { readings: Reading[] }) {
  if (!readings.length) return <p className="muted">No pressure samples available.</p>
  return <div className="pressure-bars">{readings.map((reading, index) => <div key={reading.region}>
    <div className="reading-label"><span>{reading.region}</span><strong>{reading.share == null ? "Unavailable" : Math.round(reading.share) + "%"}</strong></div>
    {reading.share != null && <div className="track"><span style={{ width: reading.share + '%', background: ['#43d6fa', '#4897f7', '#7086f7', '#8e83ec'][index] }} /></div>}
  </div>)}</div>
}

export function EventList({ events }: { events: EventEntry[] }) {
  if (!events.length) return <p className="muted">No events recorded.</p>
  return <div className="event-list">{events.map((event, index) => <div className="event" key={event.time + event.title + index}>
    <span className={event.severity === 'Notice' ? 'tile amber' : 'tile'}>{event.severity === 'Notice' ? <TriangleAlert size={17} /> : <Check size={17} />}</span>
    <div><strong>{event.title}</strong><small>{event.source} · {event.severity} · {event.description}</small></div>
    <time dateTime={event.time}>{new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(event.time))}</time>
  </div>)}</div>
}

export function Overview() {
  const { now, mode, records, plan, sample, device, online, events, selectedId, displayDevice } = useWorkspace()
  const assignments = dailyTotals(plan, records, new Date(now))
  const assignment = mode === 'HARDWARE' ? assignments.find(item => item.id === selectedId) : assignments.find(item => item.completed < item.reps) ?? assignments[0]
  const weekly = [...records].reverse().filter(row => Date.parse(row.date) >= now - 7 * 86400000 && row.outcome !== "cancelled").slice(-7)
  const sessions = [...records].reverse()
  const done = assignments.reduce((sum, item) => sum + item.completed, 0)
  const prescribed = assignments.reduce((sum, item) => sum + item.reps, 0)
  const angle = mode === 'HARDWARE' ? (displayDevice.state === 'connected' ? hardwareAngle(displayDevice.packet) : null) : sample?.angle ?? null
  const inRange = assignment && angle != null ? angle >= assignment.min && angle <= assignment.max : null
  const progress = prescribed ? Math.round(100 * done / prescribed) : 0
  return <>
    <section className="intro"><div><h1>Rehabilitation Overview</h1><p>Track your assigned exercises, sensor readings, and session progress.</p></div><Link to={assignment ? "/session?exercise=" + encodeURIComponent(assignment.id) : "/session"} className="primary"><Play size={17} fill="currentColor" />Start Session</Link></section>
    <div className="notice"><span className="tile"><Radio size={19} /></span><div><strong>{sourceStatus(mode, device, online)}</strong><p>{mode === "DEMO" ? "Readings and sample history are simulated." : "Hardware readings require fresh telemetry."} Knee angle estimates are unvalidated.</p></div><Link to="/device" className="text-link"><span>Device settings</span><ChevronRight size={16} /></Link></div>
    <div className="metrics">
      <section className="panel metric"><div><span className="tile"><Gauge size={19} /></span><span className="badge neutral">{mode}</span></div><h2>Estimated knee angle</h2><p className="metric-value">{angle == null ? "Unavailable" : angle.toFixed(0) + "°"}</p><small>{mode === 'HARDWARE' && angle == null ? angleStatus(device) : 'Unvalidated estimate'}</small>{mode === 'HARDWARE' && angle == null && angleStatus(device).includes('zero calibration') && <small className="next-action">Hold both sensors straight and still, then send z in Serial Monitor.</small>}</section>
      <section className="panel metric"><div><span className="tile blue"><Target size={19} /></span><span className={inRange ? "badge green" : "badge neutral"}>{inRange == null ? "Unavailable" : inRange ? "Within range" : "Outside range"}</span></div><h2>Configured target angle</h2><p className={assignment ? 'metric-value' : 'metric-value metric-choice'}>{assignment ? assignment.min + "–" + assignment.max + "°" : "Choose an exercise"}</p><small>{assignment?.name ?? "No assignment selected"} · {mode}</small>{!assignment && <Link className="text-link" to={plan.length ? '/session' : '/plan'}>{plan.length ? 'Choose an exercise' : 'Set up a bench assignment'}</Link>}</section>
      <section className="panel metric"><div><span className="tile purple"><ClipboardList size={19} /></span></div><h2>Today’s repetitions</h2><p className="metric-value">{done}<span> / {prescribed}</span></p><small>{prescribed - done} reps remaining across {assignments.length} exercises</small></section>
      <section className="panel metric"><div><span className="tile green"><Activity size={19} /></span><span className="badge neutral">{mode}</span></div><h2>Daily plan progress</h2><p className="metric-value">{progress}%</p><div className="track"><span style={{ width: progress + '%' }} /></div><small>{done} of {prescribed} assigned repetitions</small></section>
    </div>
    <div className="dashboard-grid">
      <section className="panel trend"><header className="panel-head"><div><h2>Range of Motion</h2><p>Peak estimated knee angle per {mode} session</p></div><Link className="text-link" to="/rom">View analysis <ArrowUpRight size={15} /></Link></header>{sessions.some(row => row.peak != null) ? <Trend sessions={sessions} /> : <p>Complete a session to see its peak angle.</p>}<div className="legend"><i /> Peak angle (°)<span>{mode} · recorded sessions</span></div></section>
      <section className="panel"><header className="panel-head"><div><h2>Plantar Loading</h2><p>Channel readings · {mode}</p></div><Link aria-label="View plantar pressure" className="icon-button" to="/pressure"><ArrowUpRight size={17} /></Link></header>{mode === "HARDWARE" ? <HardwarePressure device={displayDevice} /> : <PressureBars readings={sample?.pressure ?? []} />}</section>
      <section className="panel"><header className="panel-head"><div><h2>Today’s Assigned Exercises</h2><p>{mode} assignments</p></div><Link className="text-link" to="/plan">View plan <ChevronRight size={15} /></Link></header>
        <div className="rows">{!assignments.length && <p className="muted">No exercises assigned.</p>}{assignments.map(item => <div className="data-row" key={item.id}><span className="tile"><ClipboardList size={17} /></span><div><strong>{item.name}</strong><small>{item.min}–{item.max}° target · {item.hold}s hold</small></div><span className={item.completed === item.reps ? 'badge green' : 'badge neutral'}>{item.completed}/{item.reps} reps</span></div>)}</div>
      </section>
      <section className="panel"><header className="panel-head"><div><h2>Weekly Activity</h2><p>Completed repetitions by {mode} session · Last 7 days</p></div><CalendarDays className="accent" size={19} /></header>
        {!weekly.length && <p className="muted">No sessions this week.</p>}<div className="week">{weekly.map(session => <div key={session.id}><strong>{session.completed}</strong><div className="week-track"><span style={{ height: 100 * session.completed / session.prescribed + '%' }} /></div><small>{new Date(session.date).toLocaleDateString('en', { weekday: 'short' })}</small></div>)}</div>
      </section>
      <section className="panel"><header className="panel-head"><div><h2>Recent Sessions</h2><p>{mode} session history</p></div><Link className="text-link" to="/progress">View reports <ChevronRight size={15} /></Link></header>
        <div className="rows">{!sessions.length && <p className="muted">No sessions recorded.</p>}{sessions.slice(-3).reverse().map(session => <div className="data-row" key={session.id}><span className="tile blue"><CalendarDays size={17} /></span><div><strong>{session.exercise}</strong><small>{new Date(session.date).toLocaleDateString()} · Peak {session.peak == null ? "unavailable" : session.peak.toFixed(1) + "°"}</small></div><span className="badge neutral">{session.completed}/{session.prescribed} reps</span></div>)}</div>
      </section>
      <section className="panel"><header className="panel-head"><div><h2>Alerts & Events</h2><p>{mode} session events and configured threshold notices</p></div><Link className="text-link" to="/events">View log <ChevronRight size={15} /></Link></header><EventList events={events.slice(0, 5)} /></section>
    </div>
  </>
}



