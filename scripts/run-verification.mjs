// Bundles and runs the durable verification suites in tests/verification/.
// Usage:
//   node scripts/run-verification.mjs            -> run all suites
//   node scripts/run-verification.mjs phase4b1   -> run suites whose name contains "phase4b1"
// Must be run from the project root (phase 4B reads data/Guided Weaponry Data - Hono.xlsx).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const srcDir = join(root, 'tests', 'verification')
const outDir = join(root, 'tests', '.build')
// Invoke rolldown's JS CLI through node directly (avoids shell quoting issues with spaces in the project path).
const rolldownCli = join(root, 'node_modules', 'rolldown', 'bin', 'cli.mjs')

if (!existsSync(rolldownCli)) {
  console.error(`rolldown CLI not found at ${rolldownCli}`)
  process.exit(1)
}
mkdirSync(outDir, { recursive: true })

const filter = process.argv[2]
const suites = readdirSync(srcDir)
  .filter((f) => /^verify_.*\.ts$/.test(f))
  .filter((f) => !filter || f.includes(filter))
  .sort()

const results = []
for (const file of suites) {
  const name = file.replace(/\.ts$/, '')
  const outFile = join(outDir, `${name}.mjs`)
  console.log(`\n=== ${name} ===`)
  try {
    execFileSync(
      process.execPath,
      [rolldownCli, join(srcDir, file), '--file', outFile, '--platform', 'node', '--logLevel', 'warn'],
      { cwd: root, stdio: 'inherit' }
    )
    execFileSync(process.execPath, ['--no-deprecation', outFile], { cwd: root, stdio: 'inherit' })
    results.push([name, 'PASS'])
  } catch {
    results.push([name, 'FAIL'])
  }
}

console.log('\n=== Verification summary ===')
for (const [name, status] of results) console.log(`${status}  ${name}`)
process.exit(results.some(([, s]) => s === 'FAIL') || results.length === 0 ? 1 : 0)
