import mapping from '../data/exercise-mapping.json'
import { connect } from '../hevy/account'
import { importWorkouts, planImport, type ImportOutcome } from '../hevy/importer'
import { diffWorkouts } from '../pipeline/diff'
import { dateRange, exerciseNames, groupWorkouts } from '../pipeline/group'
import type { Issue } from '../pipeline/issue'
import { parseExport } from '../pipeline/parse'
import { buildWorkout, localStartTime, splitWorkoutName } from '../pipeline/payload'
import { resolveExercises, type ExerciseMapping } from '../pipeline/resolve'

export interface RunOptions {
  apiKey: string
  /** IANA name. It must also be the process time zone, which `localStartTime` reads. */
  timeZone: string
  /** `HH:mm`, used for every workout. */
  time: string
  isPrivate: boolean
  /** False only shows what would be imported. */
  write: boolean
  fetchFn?: typeof fetch
  mapping?: ExerciseMapping
}

export type ReportStatus =
  | 'already-in-hevy'
  /** Ready to import, in a run that doesn't write. */
  | 'would-import'
  /** Needs a person: an exercise without a match, or a likely duplicate. */
  | 'held'
  | ImportOutcome['status']

export interface ReportEntry {
  key: string
  date: string
  title: string
  status: ReportStatus
  /** Why it was held, failed or skipped. */
  reason?: string
  warnings: string[]
}

export interface RunReport {
  /** Set when the whole file was refused. Nothing was read from or written to Hevy. */
  refused: string[] | null
  warnings: string[]
  unresolved: string[]
  workouts: ReportEntry[]
}

/**
 * The wizard's steps without a person watching, so anything the wizard would ask about is held
 * back instead: a workout with an unmatched exercise, or one that looks like a duplicate. A file
 * with an unreadable row is refused whole, because importing the rest of that workout would leave
 * a marker that makes every later run skip it.
 */
export async function runImport(csvText: string, options: RunOptions): Promise<RunReport> {
  const { rows, issues } = parseExport(csvText)
  const report: RunReport = { refused: null, warnings: messages(issues, 'warning'), unresolved: [], workouts: [] }

  const errors = messages(issues, 'error')
  const workouts = groupWorkouts(rows)
  const range = dateRange(workouts)
  if (errors.length > 0 || !range) return { ...report, refused: errors.length > 0 ? errors : ['The file has no workouts.'] }

  const account = await connect(options.apiKey, range.first, options.fetchFn)
  const resolved = resolveExercises(exerciseNames(workouts), account.templates, options.mapping ?? mapping)
  report.warnings.push(...resolved.issues.map((issue) => issue.message))
  report.unresolved = [...resolved.resolutions].filter(([, r]) => r.status === 'unresolved').map(([name]) => name)

  const diffs = diffWorkouts(workouts, resolved.resolutions, account.workouts, options.timeZone)
  const entries = new Map<string, ReportEntry>()
  const payloads = new Map<string, NonNullable<ReturnType<typeof buildWorkout>['workout']>>()

  for (const { workout, key, status } of diffs) {
    const entry: ReportEntry = {
      key,
      date: workout.date,
      title: splitWorkoutName(workout.name).title,
      status: 'already-in-hevy',
      warnings: [],
    }
    entries.set(key, entry)
    if (status.kind === 'imported') continue

    const startTime = localStartTime(workout.date, options.time)
    if (!startTime) throw new Error(`"${options.time}" isn't a time of day like 12:00.`)
    const built = buildWorkout(workout, resolved.resolutions, { startTime, isPrivate: options.isPrivate })
    entry.warnings = messages(built.issues, 'warning')
    if (!built.workout) {
      entry.status = 'held'
      entry.reason = messages(built.issues, 'error').join(' ')
    } else if (status.kind === 'conflict') {
      entry.status = 'held'
      entry.reason = `Possible duplicate of ${status.conflicts.map((w) => `"${w.title}"`).join(', ')} on the same date.`
    } else {
      entry.status = 'would-import'
      payloads.set(key, built.workout)
    }
  }
  report.workouts = [...entries.values()]

  if (!options.write || payloads.size === 0) return report

  // Reloaded right before writing, as in the wizard. No conflict is ever accepted here.
  const fresh = await account.client.workoutsSince(range.first)
  const plan = planImport(
    diffWorkouts(workouts, resolved.resolutions, fresh, options.timeZone),
    new Set(payloads.keys()),
    new Set(),
  )
  for (const [key, reason] of plan.skipped) Object.assign(entries.get(key)!, { status: 'skipped', reason })
  const items = plan.keys.map((key) => ({ key, workout: payloads.get(key)! }))
  await importWorkouts(account.client, items, (key, outcome) => {
    const entry = entries.get(key)!
    entry.status = outcome.status
    if (outcome.status === 'failed') entry.reason = outcome.error
    if (outcome.status === 'skipped') entry.reason = outcome.reason
  })
  return report
}

/** Whether the run left something for a person to look at. */
export function needsAttention(report: RunReport): boolean {
  return report.refused !== null || report.workouts.some((w) => ['held', 'failed', 'skipped'].includes(w.status))
}

function messages(issues: readonly Issue[], severity: Issue['severity']): string[] {
  return issues
    .filter((issue) => issue.severity === severity)
    .map((issue) => (issue.line === undefined ? issue.message : `Line ${issue.line}: ${issue.message}`))
}
