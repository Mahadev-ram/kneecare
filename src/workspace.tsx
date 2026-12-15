import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { updateSteady } from './steady'
import { Workspace } from './workspace-context'
import { assignments, events as demoEvents, latest, sessions as demoSessions } from './demo'
import { ApiError, disconnected, hardwareSample, publish, request, statusPath } from './hardware'
import type { Device } from './hardware'
import type { Assignment, Session } from './model'
import { readStored } from './records'
import type { EventEntry, HistoryScope, Mode } from './records'
import { library } from './demo'

const pollMs = 500

function persist(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true }
  catch { return false }
}

function useWorkspaceState() {
  const [now, setNow] = useState(Date.now)
  const [mode, setMode] = useState<Mode>(() => readStored<Mode>('kneecare-mode', 'DEMO') === 'HARDWARE' ? 'HARDWARE' : 'DEMO')
  const [device, setDevice] = useState<Device>(disconnected)
  const [steady, setSteady] = useState<ReturnType<typeof updateSteady>>(null)
  const [displayMode, setDisplayMode] = useState<'Normal' | 'Steady'>(() => readStored('kneecare-display', 'Normal') as 'Normal' | 'Steady')
  const [syncFailed, setSyncFailed] = useState(false)
  const [syncAttempt, retrySync] = useState(0)
  const [online, setOnline] = useState(false)
  const [plans, setPlans] = useState<Partial<Record<Mode, Assignment[]>>>(() => readStored('kneecare-plans', {}))
  const [local, setLocal] = useState<Session[]>(() => readStored('kneecare-records', []))
  const [remote, setRemote] = useState<Session[]>([])
  const [pending, setPending] = useState<string[]>(() => readStored('kneecare-pending', []))
  const [message, setMessage] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [sessionDrafts, setSessionDrafts] = useState<Partial<Record<Mode, Record<string, Assignment>>>>({})
  const [activeEvents, setActiveEvents] = useState<EventEntry[]>([])
  const [limits, setLimits] = useState<Partial<Record<Mode, Record<string, Pick<Assignment, 'angleLimit' | 'loadLimit' | 'angleEnabled' | 'loadLimits'>>>>>(() => readStored('kneecare-expo-limits', {}))
  const [expo, setExpo] = useState<{ configured: boolean; enabled: boolean; cooldown: number; last: string | null } | null>(null)
  const [phoneKey, setPhoneKey] = useState('')
  const [historyBusy, setHistoryBusy] = useState(false)
  const [cutoffs, setCutoffs] = useState<Partial<Record<Mode, number>>>(() => readStored('kneecare-history-cutoffs', {}))
  const [sessionActive, setSessionActive] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function poll() {
      setNow(Date.now())
      let nextPoll = pollMs
      try {
        const status = await request<Device>(statusPath, { signal: controller.signal })
        if (!controller.signal.aborted) { setOnline(true); setDevice(status); setSteady(previous => updateSteady(previous, status)) }
      } catch {
        nextPoll = 2500
        if (!controller.signal.aborted) { setOnline(false); setDevice(disconnected); setSteady(null) }
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(poll, nextPoll)
      }
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [])

  useEffect(() => {
    if (!online) return
    const controller = new AbortController()
    const refresh = () => request<NonNullable<typeof expo>>('/expo', { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setExpo(value) }).catch(() => {})
    void refresh()
    const timer = phoneKey ? window.setInterval(refresh, 2000) : undefined
    request<Partial<Record<Mode, number>>>('/history/cutoffs', { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) {
        setCutoffs(previous => ({ ...previous, ...value }))
        setLocal(previous => {
          const kept = previous.filter(row => Date.parse(row.date) > (value[row.source] ?? 0) * 1000)
          persist('kneecare-records', kept)
          return kept
        })
      }
    }).catch(() => {})
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [online, phoneKey])

  useEffect(() => {
    if (!online) return
    const controller = new AbortController()
    for (const source of ['DEMO', 'HARDWARE'] as const) {
      request<Session[]>('/sessions?source=' + source, { signal: controller.signal })
        .then(rows => { if (!controller.signal.aborted) setRemote(previous => [...previous.filter(row => row.source !== source), ...rows]) })
        .catch(() => {})
      request<{ assignments: Assignment[] }>('/plans?source=' + source, { signal: controller.signal })
        .then(data => {
          if (!controller.signal.aborted && (source === "HARDWARE" || data.assignments.length)) setPlans(previous => source === "DEMO" && previous[source] ? previous : { ...previous, [source]: data.assignments })
        }).catch(() => {})
    }
    return () => controller.abort()
  }, [online])

  useEffect(() => {
    if (!online || !pending.length || historyBusy) return
    let active = true
    async function sync() {
      for (const id of pending) {
        if (!active) break
        const row = local.find(record => record.id === id)
        if (!row) {
          if (active) setPending(previous => {
            const next = previous.filter(item => item !== id)
            persist('kneecare-pending', next)
            return next
          })
          continue
        }
        try {
          await publish('/sessions', row)
          if (active) { setSyncFailed(false); setPending(previous => {
            const next = previous.filter(item => item !== id)
            persist('kneecare-pending', next)
            return next
          }) }
        } catch (error) {
          if (active && error instanceof ApiError && error.status === 410) {
            setLocal(previous => {
              const kept = previous.filter(item => item.id !== id)
              persist('kneecare-records', kept)
              return kept
            })
            continue
          }
          if (active) setSyncFailed(true)
          break
        }
      }
    }
    void sync()
    return () => { active = false }
  }, [online, local, pending, syncAttempt, historyBusy])

  const plan = (plans[mode] ?? (mode === 'DEMO' ? assignments : [])).map(row => ({ ...row, ...limits[mode]?.[row.id] }))
  function sessionExercise(id: string): Assignment | undefined {
    const exercise = library.find(item => item.id === id)
    return sessionDrafts[mode]?.[id] ?? plan.find(item => item.id === id) ??
      (exercise && { ...exercise, min: 10, max: 45, reps: 3, hold: 0, rest: 0, completed: 0, angleLimit: 45, angleEnabled: false })
  }
  function updateSessionDraft(item: Assignment, patch: Partial<Assignment>) {
    setSessionDrafts(previous => ({ ...previous, [mode]: { ...previous[mode], [item.id]: { ...item, ...previous[mode]?.[item.id], ...patch } } }))
  }
  function recordsFor(source: Mode) {
    const rows = [...remote, ...local, ...(source === 'DEMO' && !cutoffs.DEMO ? demoSessions : [])]
    return [...new Map(rows.filter(row => row.source === source).map(row => [row.id, row])).values()]
      .filter(row => Date.parse(row.date) > (cutoffs[source] ?? 0) * 1000)
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  }
  const records = recordsFor(mode)
  const events = [...activeEvents, ...records.flatMap(row => row.events ?? []), ...(mode === 'DEMO' && !cutoffs.DEMO ? demoEvents : [])]
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))

  function changeMode(next: Mode) {
    if (sessionActive) return
    persist('kneecare-mode', next)
    setMode(next)
    setSelectedId('')
    setActiveEvents([])
  }

  async function savePlan(next: Assignment[], token: string) {
    const normalized = next.map(({ angleLimit: _angleLimit, loadLimit: _loadLimit, angleEnabled: _angleEnabled, loadLimits: _loadLimits, ...item }) => ({ ...item, completed: 0 }))
    const nextLimits = { ...limits, [mode]: Object.fromEntries(next.map(row => [row.id, { angleLimit: row.angleLimit, loadLimit: row.loadLimit, angleEnabled: row.angleEnabled, loadLimits: row.loadLimits }])) }
    if (mode === "HARDWARE") await request("/plans", {
      method: "PUT", headers: { "Content-Type": "application/json", "X-KneeCare-Plan-Token": token },
      body: JSON.stringify({ source: mode, assignments: expo ? next.map(item => ({ ...item, completed: 0 })) : normalized }),
    })
    setLimits(nextLimits)
    persist('kneecare-expo-limits', nextLimits)
    const updated = { ...plans, [mode]: expo ? next.map(item => ({ ...item, completed: 0 })) : normalized }
    const stored = persist('kneecare-plans', updated)
    setPlans(updated)
    if (!stored) setMessage('Browser storage is unavailable. Plan changes are held in memory.')
    if (online && mode === 'DEMO') void publish('/plans', { source: mode, assignments: expo ? next.map(item => ({ ...item, completed: 0 })) : normalized }, 'PUT')
      .catch(() => setMessage('Plan saved in this browser. Backend storage failed.'))
  }

  async function configurePhone(enabled: boolean, cooldown: number, token: string) {
    const response = await request<{ key: string }>('/phone/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-KneeCare-Plan-Token': token },
      body: JSON.stringify({ enabled, cooldown }),
    })
    setPhoneKey(response.key)
    setExpo(await request<NonNullable<typeof expo>>('/expo'))
  }

  async function clearHistory(source: HistoryScope, confirmation: string, token: string) {
    if (sessionActive || historyBusy) throw new Error('Finish the active session first.')
    setHistoryBusy(true)
    try {
      const result = await request<{ cleared_at: number }>('/history/clear', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KneeCare-Plan-Token': token },
        body: JSON.stringify({ source, confirmation }),
      })
      const kept = local.filter(row => source !== 'ALL' && row.source !== source)
      const retained = new Set(kept.map(row => row.id))
      const queue = pending.filter(id => retained.has(id))
      const next = source === 'ALL' ? { DEMO: result.cleared_at, HARDWARE: result.cleared_at }
        : { ...cutoffs, [source]: result.cleared_at }
      persist('kneecare-records', kept)
      persist('kneecare-pending', queue)
      persist('kneecare-history-cutoffs', next)
      setLocal(kept)
      setPending(queue)
      setCutoffs(next)
      setRemote(previous => previous.filter(row => source !== 'ALL' && row.source !== source))
    } finally { setHistoryBusy(false) }
  }

  function saveSession(record: Session) {
    const records = [record, ...local]
    const queue = [...pending, record.id]
    const storedRecord = persist('kneecare-records', records)
    const storedQueue = persist('kneecare-pending', queue)
    if (!storedRecord || !storedQueue) setMessage('Browser storage is unavailable. This session remains in memory.')
    setLocal(records)
    setPending(queue)
  }

  function changeDisplay(next: 'Normal' | 'Steady') {
    setDisplayMode(next)
    persist('kneecare-display', next)
  }

  const displayDevice = displayMode === 'Steady' && device.state === 'connected' && steady ? steady.device : device
  return { expo, phoneKey, configurePhone, clearHistory, historyBusy, displayMode, changeDisplay, displayDevice, syncFailed, retrySessions: () => { setSyncFailed(false); retrySync(value => value + 1) }, now, mode, changeMode, device, online, plan, savePlan, records, recordsFor, events, saveSession, pending, message, sessionActive, setSessionActive, selectedId, setSelectedId, setActiveEvents, sessionExercise, updateSessionDraft,
    sample: mode === 'DEMO' ? latest : hardwareSample(device) }
}

export type WorkspaceState = ReturnType<typeof useWorkspaceState>
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  return <Workspace.Provider value={useWorkspaceState()}>{children}</Workspace.Provider>
}
