import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
const temp = await mkdtemp(join(tmpdir(), 'trigger-package-'))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const root = resolve('.')
const env = {
  ...process.env,
  npm_config_audit: 'false',
  npm_config_fund: 'false',
}
try {
  execFileSync(npm, ['pack', '--pack-destination', temp], {
    env,
    stdio: 'pipe',
  })
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim()
  const { version } = JSON.parse(
    await readFile(join(root, 'package.json'), 'utf8'),
  )
  for (const [label, source] of [
    ['tarball', join(temp, 'ws-trigger-order-bot-' + version + '.tgz')],
    ['git', 'git+' + pathToFileURL(root).href + '#' + head],
  ]) {
    const cwd = join(temp, label)
    await mkdir(cwd)
    await writeFile(
      join(cwd, 'package.json'),
      JSON.stringify({ name: 'installation-check', private: true }),
    )
    execFileSync(npm, ['install', source], { cwd, env, stdio: 'inherit' })
    const binary = join(cwd, 'node_modules', '.bin', 'ws-trigger-order-bot')
    const help = execFileSync(binary, ['--help'], {
      cwd,
      env,
      encoding: 'utf8',
    })
    if (!help.includes('watch|plan|run|status|cancel'))
      throw Error('Installed CLI help missing')
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import { SUPPORTED_EXCHANGES, executeOrder } from 'ws-trigger-order-bot'; if (SUPPORTED_EXCHANGES.length !== 10 || typeof executeOrder !== 'function') process.exit(1)",
      ],
      { cwd, env },
    )
    console.log(label + ' CLI and ESM import passed')
  }
} finally {
  await rm(temp, { recursive: true, force: true })
}
