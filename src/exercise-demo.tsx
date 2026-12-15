import { useEffect, useRef, useState } from 'react'

const movements: Record<string, { start: [number, number]; end: [number, number]; description: string }> = {
  extension: { start: [0, 85], end: [0, 10], description: 'Keep the thigh supported while the shin straightens.' },
  slide: { start: [0, 0], end: [-32, 67], description: 'Slide the heel toward the hips as the knee bends.' },
  flexion: { start: [0, 62], end: [0, 112], description: 'Keep the thigh supported while the foot moves under the chair.' },
  raise: { start: [0, 0], end: [-35, 0], description: 'Lift and lower the leg with the knee nearly straight.' },
}

export function ExerciseDemo({ id, name }: { id: string; name: string }) {
  const motion = movements[id]
  const [playing, setPlaying] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const position = useRef(0)
  const phase = elapsed === 0 || elapsed === 1 ? 'Starting pose' : elapsed < .5 ? 'Movement phase' : 'Return phase'
  const progress = (1 - Math.cos(elapsed * Math.PI * 2)) / 2
  useEffect(() => {
    if (!playing) return
    const start = performance.now() - position.current * 2800
    let frame = 0
    function update(now: number) {
      const elapsed = Math.min(1, (now - start) / 2800)
      position.current = elapsed
      setElapsed(elapsed)
      if (elapsed < 1) frame = requestAnimationFrame(update)
      else setPlaying(false)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [playing])
  if (!motion) return null
  const hip = motion.start[0] + progress * (motion.end[0] - motion.start[0])
  const knee = motion.start[1] + progress * (motion.end[1] - motion.start[1])
  const hipY = id === 'slide' || id === 'raise' ? 80 : 42
  return <figure className="exercise-demo">
    <svg viewBox="0 0 200 112" role="img" aria-label={name + ' movement schematic'}>
      <path d="M10 98H190" stroke="currentColor" opacity=".35" />
      <path d={hipY === 80 ? 'M16 80H57' : 'M44 16V42H65M48 42V98'} stroke="currentColor" strokeWidth="5" fill="none" />
      <g transform={'translate(57 ' + hipY + ') rotate(' + hip + ')'} stroke="var(--color-accent)" strokeWidth="6" strokeLinecap="round">
        <path d="M0 0H52" />
        <g transform={'translate(52 0) rotate(' + knee + ')'}><path d="M0 0H48" /><circle r="4" fill="currentColor" strokeWidth="2" /></g>
      </g>
    </svg>
    <figcaption><strong>{phase}</strong><br />{motion.description}<br />
      {id === 'slide' || id === 'flexion' ? 'Two IMUs estimate knee angle for automatic counting.' :
        'Observe the movement and sensor readings. Automatic counting is unavailable.'}</figcaption>
    <button className="secondary" onClick={() => {
      if (!playing && position.current === 1) { position.current = 0; setElapsed(0) }
      setPlaying(!playing)
    }}>{playing ? 'Pause demonstration' : elapsed === 1 ? 'Replay demonstration' : elapsed ? 'Resume demonstration' : 'Play demonstration'}</button>
  </figure>
}
