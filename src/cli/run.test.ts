import { describe, expect, it } from 'vitest'
import type { HevyWorkout, NewWorkout } from '../hevy/types'
import { importKey, markerLine } from '../pipeline/marker'
import { needsAttention, runImport, type RunOptions } from './run'

const HEADER =
  '"ï»¿""Date""",Workout Duration,Workout,Exercise,Exercise Base Weight (kg),Set Type,Weight (kg),Reps,RIR,Duration,Distance short (m),Distance long (km)'
const PUSH = '2026-01-05,3000,PPL (Push),Bench,,Standard Set,60,8,2,,,'
const LEGS = '2026-01-06,3600,PPL (Legs),45Â° Leg Press,53.5,Standard Set,100,10,1,,,'

const csv = (...rows: string[]) => [HEADER, ...rows].join('\r\n')

const TEMPLATES = [
  { id: 'BENCH', title: 'Bench Press (Barbell)', type: 'weight_reps', is_custom: false },
  { id: 'PRESS', title: 'Leg Press (Machine)', type: 'weight_reps', is_custom: false },
]
const MAPPING = {
  Bench: { id: 'BENCH', title: 'Bench Press (Barbell)' },
  '45° Leg Press': { id: 'PRESS', title: 'Leg Press (Machine)' },
}

function inHevy(date: string, description: string | null, templateId = 'BENCH'): HevyWorkout {
  return {
    id: `${date}-${templateId}`,
    title: 'Logged',
    description,
    start_time: `${date}T15:00:00+00:00`,
    end_time: `${date}T16:00:00+00:00`,
    created_at: `${date}T16:00:00Z`,
    exercises: [{ title: '', exercise_template_id: templateId }],
  }
}

/** A Hevy account that keeps what is posted to it. `beforeReload` runs before the second load. */
function fakeHevy(workouts: HevyWorkout[] = [], beforeReload?: (workouts: HevyWorkout[]) => void) {
  const posted: NewWorkout[] = []
  let requests = 0
  let loads = 0
  const fetchFn: typeof fetch = async (input, init) => {
    requests++
    const path = String(input).replace('https://api.hevyapp.com', '')
    if (init?.method === 'POST') {
      const { workout } = JSON.parse(String(init.body)) as { workout: NewWorkout }
      posted.push(workout)
      const saved = { ...inHevy(workout.start_time.slice(0, 10), workout.description), title: workout.title }
      workouts.unshift(saved)
      return Response.json({ workout: [saved] })
    }
    if (path === '/v1/user/info') return Response.json({ data: { username: 'someone' } })
    if (path.startsWith('/v1/exercise_templates')) return Response.json({ page: 1, page_count: 1, exercise_templates: TEMPLATES })
    if (++loads === 2) beforeReload?.(workouts)
    return Response.json({ page: 1, page_count: 1, workouts })
  }
  return { fetchFn, posted, requests: () => requests }
}

function run(text: string, hevy: ReturnType<typeof fakeHevy>, overrides: Partial<RunOptions> = {}) {
  return runImport(text, {
    apiKey: '00000000-0000-0000-0000-000000000000',
    timeZone: 'UTC',
    time: '12:00',
    isPrivate: false,
    write: true,
    fetchFn: hevy.fetchFn,
    mapping: MAPPING,
    ...overrides,
  })
}

const statuses = (report: Awaited<ReturnType<typeof run>>) => report.workouts.map((w) => [w.title, w.status])

describe('runImport', () => {
  it('writes nothing unless asked to', async () => {
    const hevy = fakeHevy()

    const report = await run(csv(PUSH, LEGS), hevy, { write: false })

    expect(statuses(report)).toEqual([['Push', 'would-import'], ['Legs', 'would-import']])
    expect(hevy.posted).toEqual([])
  })

  it('imports only what is new, and nothing the second time', async () => {
    const marker = markerLine(importKey({ date: '2026-01-05', name: 'PPL (Push)', ordinal: 1 }))
    const hevy = fakeHevy([inHevy('2026-01-05', marker)])

    const first = await run(csv(PUSH, LEGS), hevy, { isPrivate: true })
    const second = await run(csv(PUSH, LEGS), hevy)

    expect(statuses(first)).toEqual([['Push', 'already-in-hevy'], ['Legs', 'imported']])
    expect(statuses(second)).toEqual([['Push', 'already-in-hevy'], ['Legs', 'already-in-hevy']])
    expect(hevy.posted).toHaveLength(1)
    expect(hevy.posted[0]).toMatchObject({ title: 'Legs', is_private: true })
    expect(needsAttention(first)).toBe(false)
  })

  it('holds a workout with an unmatched exercise and imports the others', async () => {
    const hevy = fakeHevy()

    const report = await run(csv(PUSH, LEGS), hevy, { mapping: { Bench: MAPPING.Bench } })

    expect(statuses(report)).toEqual([['Push', 'imported'], ['Legs', 'held']])
    expect(report.unresolved).toEqual(['45° Leg Press'])
    expect(needsAttention(report)).toBe(true)
  })

  it('holds a workout that was probably logged by hand', async () => {
    const hevy = fakeHevy([inHevy('2026-01-05', null)])

    const report = await run(csv(PUSH), hevy)

    expect(statuses(report)).toEqual([['Push', 'held']])
    expect(hevy.posted).toEqual([])
  })

  it('skips a workout that reached Hevy while it was running', async () => {
    const hevy = fakeHevy([], (workouts) => workouts.unshift(inHevy('2026-01-05', null)))

    const report = await run(csv(PUSH), hevy)

    expect(statuses(report)).toEqual([['Push', 'skipped']])
    expect(hevy.posted).toEqual([])
  })

  it('refuses a file with an unreadable row before calling Hevy', async () => {
    const hevy = fakeHevy()

    const report = await run(csv(PUSH, LEGS.replace(',10,1,', ',ten,1,')), hevy)

    expect(report.refused).toHaveLength(1)
    expect(needsAttention(report)).toBe(true)
    expect(hevy.requests()).toBe(0)
  })
})
