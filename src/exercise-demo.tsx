import { useEffect, useRef, useState } from 'react'
import { automaticCounting } from './session-engine'

type Point = [number, number]
type Pose = [Point, Point, Point, Point]
type Motion = { start: Pose; end: Pose; support: 'mat' | 'chair' | 'rail'; setup: string; move: string; back: string; measure: string }

const motions: Record<string, Motion> = {
  slide: { start: [[96,130],[145,130],[198,130],[207,139]], end: [[96,130],[133,96],[165,134],[178,140]], support: 'mat',
    setup: 'Lie on the mat with the working leg extended.', move: 'Slide the working heel inward along the mat as the knee bends.', back: 'Slide the heel back to the starting position.', measure: 'The two IMUs can estimate knee flexion and count the bend-and-return cycle.' },
  extension: { start: [[97,90],[145,89],[146,135],[158,144]], end: [[97,90],[145,89],[191,97],[202,102]], support: 'chair',
    setup: 'Sit with the working thigh supported and the lower leg hanging.', move: 'Straighten the working knee and lift the foot in front of the chair.', back: 'Lower the foot under control.', measure: 'Observe the knee-angle estimate during the straightening motion.' },
  flexion: { start: [[97,90],[145,89],[167,132],[180,144]], end: [[97,90],[145,89],[123,132],[137,144]], support: 'chair',
    setup: 'Sit with the thigh supported and the working foot just ahead of the knee.', move: 'Slide the working foot underneath the chair.', back: 'Glide the foot forward again.', measure: 'The two IMUs can estimate knee flexion and count the bend-and-return cycle.' },
  raise: { start: [[96,130],[145,130],[198,130],[207,139]], end: [[96,130],[137,102],[181,72],[192,74]], support: 'mat',
    setup: 'Lie back with the working knee nearly straight and the other foot planted.', move: 'Lift the whole working leg from the hip.', back: 'Set it back onto the mat without bending the knee.', measure: 'Observe knee position. The dashboard does not measure lift height.' },
  curl: { start: [[133,70],[137,104],[137,141],[153,146]], end: [[133,70],[137,104],[102,112],[97,125]], support: 'rail',
    setup: 'Stand upright facing a stable support. Keep weight on the support leg.', move: 'Bend the working knee so the heel travels behind you.', back: 'Lower the working foot until it is beside the support foot.', measure: 'Observe the knee-angle estimate and relative foot loading.' },
  'heel-raise': { start: [[97,90],[145,89],[151,136],[170,145]], end: [[97,90],[146,87],[156,125],[170,145]], support: 'chair',
    setup: 'Sit with the working foot resting on the floor below the knee.', move: 'Lift the working heel and keep the forefoot in place.', back: 'Lower the heel without sliding the forefoot.', measure: 'Observe relative heel and forefoot loading. The dashboard does not measure heel height.' },
}

function MovementPose({ motion, amount, label }: { motion: Motion; amount: number; label: string }) {
  const points = motion.start.map(([x, y], index) => [x + (motion.end[index][0] - x) * amount, y + (motion.end[index][1] - y) * amount] as Point)
  const [hip, knee, ankle, toe] = points
  return <svg viewBox="0 0 240 162" role="img" aria-label={label}>
    <path d="M14 147H226" className="movement-floor" />
    {motion.support === 'mat' && <>
      <path d="M24 145H217" className="movement-support" /><path d="M39 130L63 128L96 130L129 115L146 139L157 142" className="movement-body" />
      <circle cx="29" cy="126" r="8" className="movement-head" />
    </>}
    {motion.support === 'chair' && <>
      <path d="M76 52V101H142M83 101V145M134 101V145" className="movement-support" />
      <path d="M98 46L94 64L97 90L132 96L130 136L143 146M96 62L109 82L126 87" className="movement-body" />
      <circle cx="99" cy="35" r="9" className="movement-head" />
    </>}
    {motion.support === 'rail' && <>
      <path d="M174 55H217M206 55V145" className="movement-support" />
      <path d="M140 32L133 70L145 104L150 142L167 146M139 40L161 56L191 55" className="movement-body" />
      <circle cx="143" cy="22" r="9" className="movement-head" />
    </>}
    <polyline points={points.map(point => point.join(',')).join(' ')} className="movement-leg" />
    <circle cx={knee[0]} cy={knee[1]} r="4" className="movement-joint" />
    <circle cx={ankle[0]} cy={ankle[1]} r="3" className="movement-joint" />
    <path d={`M${hip[0]} ${hip[1]}L${knee[0]} ${knee[1]}M${ankle[0]} ${ankle[1]}L${toe[0]} ${toe[1]}`} className="movement-highlight" />
  </svg>
}

export function ExerciseDemo({ id, name, preview = false }: { id: string; name: string; preview?: boolean }) {
  const motion = motions[id]
  const [playing, setPlaying] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [slow, setSlow] = useState(false)
  const [step, setStep] = useState(0)
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const position = useRef(0)
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => { setReduced(media.matches); if (media.matches) setPlaying(false) }
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    if (!playing) return
    const duration = slow ? 6800 : 3400
    const start = performance.now() - position.current * duration
    let frame = 0
    function update(now: number) {
      position.current = Math.min(1, (now - start) / duration)
      setElapsed(position.current)
      if (position.current < 1) frame = requestAnimationFrame(update)
      else setPlaying(false)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [playing, slow])
  if (!motion) return null
  const phase = ['Starting pose', 'Movement phase', 'Return phase']
  const current = playing ? (elapsed < .5 ? 1 : 2) : elapsed > 0 && elapsed < 1 ? (elapsed < .5 ? 1 : 2) : elapsed === 1 ? 2 : step
  function play(restart = false) {
    if (restart || position.current === 1 || position.current === 0) { position.current = 0; setElapsed(0) }
    setPlaying(true)
  }
  if (preview) return <figure className="exercise-thumbnail"><MovementPose motion={motion} amount={1} label={name + ' end pose'} /></figure>
  return <figure className="exercise-demo">
    <MovementPose motion={motion} amount={elapsed > 0 ? (1 - Math.cos(elapsed * Math.PI * 2)) / 2 : step === 1 ? 1 : 0} label={name + ' · ' + phase[current]} />
    <div className="movement-steps" aria-label="Static movement sequence">{phase.map((label, index) =>
      <button type="button" className="secondary" key={label} aria-pressed={current === index} onClick={() => {
        setPlaying(false); position.current = 0; setElapsed(0); setStep(index)
      }}>{['Start position', 'Movement', 'Return'][index]}</button>)}</div>
    <figcaption><strong>{phase[current]}</strong><p>{[motion.setup, motion.move, motion.back][current]}</p>
      <small>{automaticCounting(id) ? 'Automatic reps' : 'Observation only'} · {motion.measure}</small>
    </figcaption>
    {!reduced && <div className="actions"><button type="button" className="secondary" onClick={() => playing ? setPlaying(false) : play()}>
      {playing ? 'Pause demonstration' : elapsed === 1 ? 'Replay demonstration' : elapsed ? 'Resume demonstration' : 'Play demonstration'}</button>
      {elapsed > 0 && elapsed < 1 && <button type="button" className="secondary" onClick={() => play(true)}>Replay</button>}
      <label className="motion-speed"><input type="checkbox" checked={slow} onChange={event => setSlow(event.target.checked)} /> Slow playback</label></div>}
  </figure>
}
