import { describeError } from '../hevy/account'
import { needsAttention, runImport } from './run'

export const USAGE = `Usage: npm run import -- <export.csv> --time-zone <IANA name> [options]

Without --write it only shows what would be imported.

  --time-zone <name>  Time zone of the export's dates, for example America/Sao_Paulo. Required.
  --time <HH:mm>      Start time of every workout. Default: 12:00.
  --private           Import the workouts as private.
  --write             Import into Hevy. There is no undo.

The Hevy API key is read from the HEVY_API_KEY environment variable.
Exit codes: 0 all done, 1 couldn't run, 2 something needs a person (see "reason" in the output).`

export interface CliArgs {
  timeZone: string
  time: string
  isPrivate: boolean
  write: boolean
}

/** Prints the report as JSON and returns the exit code. */
export async function main(csvText: string, args: CliArgs, apiKey: string): Promise<number> {
  try {
    const report = await runImport(csvText, { ...args, apiKey })
    console.log(JSON.stringify(report, null, 2))
    return needsAttention(report) ? 2 : 0
  } catch (error) {
    console.error(describeError(error))
    return 1
  }
}
