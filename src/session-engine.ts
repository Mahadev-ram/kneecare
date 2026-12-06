export type Plan = { min: number; max: number; reps: number; hold: number; rest: number }
export type RepConfig = { start: number; peak: number; ceiling: number; returned: number; holdMs: number; debounceMs: number; refractoryMs: number; filter: number }
export type RepState = { phase: 'seek-start' | 'seek-peak' | 'hold' | 'return'; since: number | null; last: number; filtered: number | null; count: number; holdMs: number; countedAt: number }
export const emptyRep: RepState = { phase: 'seek-start', since: null, last: -Infinity, filtered: null, count: 0, holdMs: 0, countedAt: -Infinity }

export function validPlan({ min, max, reps, hold, rest }: Plan) {
  return [min, max, reps, hold, rest].every(Number.isFinite) && min >= 0 && max <= 180 &&
    max - min >= 2 && Number.isInteger(reps) && reps >= 1 && reps <= 250 &&
    hold >= 0 && hold <= 120 && rest >= 0 && rest <= 600
}

export function repConfig(plan: Plan): RepConfig {
  return { start: Math.max(0, plan.min - 12), peak: plan.min, ceiling: plan.max,
    returned: Math.max(0, plan.min - 8), holdMs: plan.hold * 1000,
    debounceMs: 200, refractoryMs: Math.max(500, plan.rest * 1000), filter: 0.55 }
}

export function resetMovement(state: RepState): RepState {
  return { ...emptyRep, count: state.count, countedAt: state.countedAt }
}

export function measure(previous: RepState, angle: number | null, time: number, config: RepConfig): RepState {
  if (time <= previous.last) return previous
  const state = time - previous.last > 1800 ? resetMovement(previous) : previous
  if (angle == null || !Number.isFinite(angle)) return { ...resetMovement(state), last: time }
  const estimate = state.filtered == null ? angle : state.filtered + config.filter * (angle - state.filtered)
  const filtered = Math.abs(estimate - angle) < 0.05 ? angle : estimate
  let next = { ...state, filtered, last: time }
  if (time - state.countedAt < config.refractoryMs) return next
  if (filtered > config.ceiling && state.phase !== 'seek-start') return { ...resetMovement(state), filtered, last: time }
  if (state.phase === 'seek-start') {
    const since = filtered <= config.start ? state.since ?? time : null
    return { ...next, since, phase: since != null && time - since >= config.debounceMs ? 'seek-peak' : 'seek-start' }
  }
  if (state.phase === 'seek-peak' || state.phase === 'hold') {
    if (filtered < config.peak) return { ...next, phase: 'seek-peak', since: null, holdMs: 0 }
    const since = state.phase === 'hold' ? state.since ?? time : time
    const holdMs = time - since
    return { ...next, since: holdMs >= Math.max(config.holdMs, config.debounceMs) ? null : since,
      phase: holdMs >= Math.max(config.holdMs, config.debounceMs) ? 'return' : 'hold', holdMs }
  }
  const since = filtered <= config.returned ? state.since ?? time : null
  next = { ...next, since }
  return since != null && time - since >= config.debounceMs
    ? { ...resetMovement(next), last: time, count: state.count + 1, countedAt: time }
    : next
}

export type Clock = { phase: 'ready' | 'running' | 'paused' | 'completed'; accumulated: number; since: number; outcome?: 'target met' | 'ended early' | 'cancelled' }
export const ready: Clock = { phase: 'ready', accumulated: 0, since: 0 }
export function elapsed(clock: Clock, now: number) {
  return clock.accumulated + (clock.phase === 'running' ? Math.max(0, now - clock.since) : 0)
}
export function transition(clock: Clock, action: 'start' | 'pause' | 'resume' | 'end' | 'cancel', now: number, targetMet = false): Clock {
  if (action === 'start' && (clock.phase === 'ready' || clock.phase === 'completed')) return { ...ready, phase: 'running', since: now }
  if (action === 'pause' && clock.phase === 'running') return { phase: 'paused', accumulated: elapsed(clock, now), since: now }
  if (action === 'resume' && clock.phase === 'paused') return { ...clock, phase: 'running', since: now }
  if ((action === 'end' || action === 'cancel') && (clock.phase === 'running' || clock.phase === 'paused')) {
    return { phase: 'completed', accumulated: elapsed(clock, now), since: now,
      outcome: action === 'cancel' ? 'cancelled' : targetMet ? 'target met' : 'ended early' }
  }
  return clock
}



export function automaticCounting(id: string) {
  return id === 'slide' || id === 'flexion'
}
