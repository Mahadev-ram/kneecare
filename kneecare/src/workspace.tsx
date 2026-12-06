import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Workspace } from './workspace-context'
import { assignments, events as demoEvents, latest, sessions as demoSessions } from './demo'
import { disconnected, hardwareSample, publish, request, statusPath } from './hardware'
import type { Device } from './hardware'
import type { Assignment, Session } from './model'
import { readStored } from './records'
import type { Mode } from './records'

const pollMs = 500

function persist(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true }
  catch { return false }
}

function useWorkspaceState() {
  const [now, setNow] = useState(Date.now)
  const [mode, setMode] = useState<Mode>(() => readStored<Mode>('kneecare-mode', 'DEMO') === 'HARDWARE' ? 'HARDWARE' : 'DEMO')
  const [device, setDevice] = useState<Device>(disconnected)
  const [online, setOnline] = useState(false)
  const [plans, setPlans] = useState<Partial<Record<Mode, Assignment[]>>>(() => readStored('kneecare-plans', {}))
  const [local, setLocal] = useState<Session[]>(() => readStored('kneecare-records', []))
  const [remote, setRemote] = useState<Session[]>([])
  const [pending, setPending] = useState<string[]>(() => readStored('kneecare-pending', []))
  const [message, setMessage] = useState('')
  const [sessionActive, setSessionActive] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function poll() {
      setNow(Date.now())
      let nextPoll = pollMs
      try {
        const status = await request<Device>(statusPath, { signal: controller.signal })
        if (!controller.signal.aborted) { setOnline(true); setDevice(status) }
      } catch {
        nextPoll = 2500
        if (!controller.signal.aborted) { setOnline(false); setDevice(disconnected) }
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
    if (!online || !pending.length) return
    let active = true
    async function sync() {
      for (const id of pending) {
        if (!active) break
        const row = local.find(record => record.id === id)
        if (!row) continue
        try {
          await publish('/sessions', row)
          if (active) setPending(previous => {
            const next = previous.filter(item => item !== id)
            persist('kneecare-pending', next)
            return next
          })
        } catch {
          if (active) setMessage('Session upload failed. It remains in this workspace for retry.')
          break
        }
      }
    }
    void sync()
    return () => { active = false }
  }, [online, local, pending])

  const plan = plans[mode] ?? (mode === 'DEMO' ? assignments : [])
  const records = [...new Map([...remote.filter(row => row.source === mode), ...local.filter(row => row.source === mode), ...(mode === 'DEMO' ? demoSessions : [])].map(row => [row.id, row])).values()]
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  const events = [...records.flatMap(row => row.events ?? []), ...(mode === 'DEMO' ? demoEvents : [])]
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))

  function changeMode(next: Mode) {
    if (sessionActive) return
    persist('kneecare-mode', next)
    setMode(next)
  }

  async function savePlan(next: Assignment[], token: string) {
    const normalized = next.map(item => ({ ...item, completed: 0 }))
    if (mode === "HARDWARE") await request("/plans", {
      method: "PUT", headers: { "Content-Type": "application/json", "X-KneeCare-Plan-Token": token },
      body: JSON.stringify({ source: mode, assignments: normalized }),
    })
    const updated = { ...plans, [mode]: normalized }
    const stored = persist('kneecare-plans', updated)
    setPlans(updated)
    if (!stored) setMessage('Browser storage is unavailable. Plan changes are held in memory.')
    if (online && mode === 'DEMO') void publish('/plans', { source: mode, assignments: normalized }, 'PUT')
      .catch(() => setMessage('Plan saved in this browser. Backend storage failed.'))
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

  return { now, mode, changeMode, device, online, plan, savePlan, records, events, saveSession, pending, message, sessionActive, setSessionActive,
    sample: mode === 'DEMO' ? latest : hardwareSample(device) }
}

export type WorkspaceState = ReturnType<typeof useWorkspaceState>
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  return <Workspace.Provider value={useWorkspaceState()}>{children}</Workspace.Provider>
}
