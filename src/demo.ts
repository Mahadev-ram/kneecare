import type { Assignment, DataSource, Region, Session } from './model.ts'
import type { EventEntry } from './records.ts'

export const assignments: Assignment[] = [
  { id: 'extension', name: 'Seated knee extension', min: 60, max: 85, reps: 12, hold: 2, rest: 30, completed: 12, instructions: 'Sit with your thigh supported. Slowly extend the lower leg, then return to the starting position.' },
  { id: 'slide', name: 'Supine heel slide', min: 55, max: 80, reps: 12, hold: 2, rest: 30, completed: 6, instructions: 'Lie on your back and slide your heel toward you. Return slowly along the same path.' },
  { id: 'flexion', name: 'Seated knee flexion', min: 65, max: 90, reps: 12, hold: 2, rest: 30, completed: 0, instructions: 'Sit with your thigh supported. Slide your foot back beneath the chair and then return to the starting position.' },
]
export const library = [...assignments,
  { id: 'raise', name: 'Straight-leg raise', instructions: 'With your back supported, lift the straight leg and lower it with control.' },
  { id: 'curl', name: 'Supported standing knee curl', instructions: 'Hold a stable support. Bend the working knee to bring the heel behind you.' },
  { id: 'heel-raise', name: 'Seated heel raise', instructions: 'Sit with both feet on the floor. Lift the working heel while keeping the forefoot down.' },
]
export const regions: Region[] = ['Heel', 'Medial forefoot', 'Lateral forefoot', 'Toe']
export const demoSource: DataSource = {
  mode: 'DEMO',
  sample(elapsed, startedAt) {
    const cycle = (1 - Math.cos((elapsed % 8) * Math.PI / 4)) / 2
    const values = [4200 - 500 * cycle, 2700 + 300 * cycle, 1900 + 100 * cycle, 1200 + 100 * cycle]
    const total = values.reduce((sum, reading) => sum + Math.round(reading), 0)
    return {
      timestamp: new Date(startedAt + elapsed * 1000).toISOString(),
      angle: Math.round(22 + 58 * cycle),
      pressure: values.map((value, index) => {
        const raw = Math.round(value)
        return { region: regions[index], raw, voltage: raw * 0.000125, share: raw / total * 100 }
      }),
    }
  },
}

const today = new Date()
const peaks = [62, 67, 65, 74, 78, 82, 86]
export const sessions: Session[] = peaks.map((peak, index) => {
  const date = new Date(today)
  date.setDate(today.getDate() - (peaks.length - index) + 1)
  return {
    id: `demo-${index}`,
    assignmentId: assignments[index % assignments.length].id,
    date: date.toISOString(),
    exercise: assignments[index % assignments.length].name,
    completed: [8, 9, 8, 10, 11, 11, 12][index],
    prescribed: 12,
    peak,
    source: 'DEMO', duration: null, outcome: index === 6 ? 'target met' : 'ended early',
  }
})
export const latest = demoSource.sample(2.6, today.getTime() - 2600)!
export const events: EventEntry[] = [
  { source: 'DEMO', time: sessions[6].date, severity: 'Info', title: 'Simulated repetition target reached', description: 'Seated knee extension · 12 of 12 repetitions' },
  { source: 'DEMO', time: sessions[4].date, severity: 'Notice', title: 'Simulated session ended early', description: 'Supine heel slide · 11 of 12 repetitions' },
]

