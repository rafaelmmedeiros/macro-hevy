// Runs the import pipeline from the command line. Vite loads the app's TypeScript as it is, so the
// site and this command share the same code.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { runnerImport } from 'vite'

const { module: cli } = await runnerImport(fileURLToPath(new URL('../src/cli/main.ts', import.meta.url)), {
  configFile: false,
  logLevel: 'error',
})

function fail(message) {
  console.error(`${message}\n\n${cli.USAGE}`)
  process.exit(1)
}

let parsed
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      'time-zone': { type: 'string' },
      time: { type: 'string', default: '12:00' },
      private: { type: 'boolean', default: false },
      write: { type: 'boolean', default: false },
    },
  })
} catch (error) {
  fail(error.message)
}

const { values, positionals } = parsed
const timeZone = values['time-zone']
const apiKey = process.env.HEVY_API_KEY
if (positionals.length !== 1) fail('Give exactly one CSV file.')
if (!timeZone) fail('--time-zone is required.')
if (!apiKey) fail('HEVY_API_KEY is not set.')
try {
  new Intl.DateTimeFormat('en-US', { timeZone })
} catch {
  fail(`"${timeZone}" isn't a time zone.`)
}
// Start times are read in the process time zone.
process.env.TZ = timeZone

const csv = await readFile(positionals[0], 'utf8')
process.exitCode = await cli.main(
  csv,
  { timeZone, time: values.time, isPrivate: values.private, write: values.write },
  apiKey,
)
