// Builds `tandra` and `tandra-mcp` for the installer, under the names that
// `tauri.release.conf.json` expects: node scripts/bundle-programs.mjs [target]
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '../../..')
const run = (command, args, options) => execFileSync(command, args, { cwd: root, ...options })

const target =
  process.argv[2] ?? run('rustc', ['--print', 'host-tuple'], { encoding: 'utf8' }).trim()
const exe = target.includes('windows') ? '.exe' : ''
const programs = ['tandra', 'tandra-mcp']

const bins = programs.flatMap((name) => ['--bin', name])
run('cargo', ['build', '--release', '--locked', '--target', target, ...bins], { stdio: 'inherit' })

const { target_directory } = JSON.parse(
  run('cargo', ['metadata', '--no-deps', '--format-version', '1'], { encoding: 'utf8' }),
)
const binaries = join(root, 'apps/desktop/src-tauri/binaries')
mkdirSync(binaries, { recursive: true })
for (const name of programs) {
  copyFileSync(
    join(target_directory, target, 'release', name + exe),
    join(binaries, `bundled-${name}-${target}${exe}`),
  )
}
