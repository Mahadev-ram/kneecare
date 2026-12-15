import type { Assignment, Session } from './model.ts'
export type Mode = 'DEMO' | 'HARDWARE'
export type HistoryScope = Mode | 'ALL'
export type EventEntry = { time: string; severity: 'Info' | 'Notice'; title: string; description: string; source: Mode }

export function dailyTotals(plan: Assignment[], records: Session[], day = new Date()) {
  const today = day.toDateString()
  return plan.map(item => {
    const completed = records.filter(row => row.assignmentId === item.id && row.outcome !== 'cancelled' && new Date(row.date).toDateString() === today)
      .reduce((sum, row) => sum + row.completed, 0)
    return { ...item, completed: Math.min(item.reps, Math.max(0, completed)) }
  })
}

export function sessionsCsv(records: Session[]) {
  const cell = (value: unknown) => {
    const text = String(value ?? '')
    return '"' + (/^[=+@\-\t\r\n]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"'
  }
  return ['timestamp,source,exercise,completed_reps,prescribed_reps,peak_estimate_deg,duration_s,outcome',
    ...records.map(row => [row.date, row.source, row.exercise, row.completed, row.prescribed, row.peak, row.duration, row.outcome].map(cell).join(','))].join('\r\n') + '\r\n'
}

export function readStored<T>(key: string, fallback: T): T {
  try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : fallback }
  catch { return fallback }
}
