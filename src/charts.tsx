import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Session } from './model'

type Point = { label: string; angle: number | null }

export function AngleChart({ points, unit = 'Peak angle', timeLabel = 'Session day', guides = [], suffix = '\u00b0' }: { points: Point[]; unit?: string; timeLabel?: string; guides?: number[]; suffix?: string }) {
  if (!points.some(point => point.angle != null)) return <p className="muted">No measurements available.</p>
  return <div className="chart" role="img" aria-label={unit + ' by ' + timeLabel.toLowerCase()}>
    <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 500, height: 230 }}><AreaChart data={points} margin={{ top: 12, right: 12, left: 0, bottom: 8 }}>
      <defs><linearGradient id="angle-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#38cdf1" stopOpacity={0.25} /><stop offset="100%" stopColor="#38cdf1" stopOpacity={0} /></linearGradient></defs>
      <CartesianGrid vertical={false} stroke="#25364c" strokeDasharray="4 4" />
      <XAxis dataKey="label" tick={{ fill: '#9cadc4', fontSize: 12 }} axisLine={false} tickLine={false} tickMargin={10} minTickGap={24} />
      <YAxis domain={[0, 'auto']} tickFormatter={value => value + suffix} tick={{ fill: '#9cadc4', fontSize: 12 }} axisLine={false} tickLine={false} width={44} />
      <Tooltip labelFormatter={value => timeLabel + ' · ' + value} formatter={value => [value + suffix, unit]} contentStyle={{ background: '#14243a', border: '1px solid #30465f', borderRadius: 8 }} />
      {[...new Set(guides)].map(value => <ReferenceLine key={value} y={value} ifOverflow="extendDomain" stroke="#f5ae54" strokeDasharray="4 4" />)}
      <Area isAnimationActive={false} type="monotone" dataKey="angle" stroke="#41d6fa" strokeWidth={2.5} fill="url(#angle-fill)" dot={{ r: 3, fill: '#41d6fa', stroke: '#102236', strokeWidth: 1 }} />
    </AreaChart></ResponsiveContainer>
  </div>
}

export function Trend({ sessions }: { sessions: Session[] }) {
  return <AngleChart points={sessions.map(session => ({ label: new Date(session.date).toLocaleDateString(), angle: session.peak }))} />
}

