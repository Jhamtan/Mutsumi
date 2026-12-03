/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- The regression runner uses CommonJS tests. */
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const project = path.join(__dirname, '..')
const readBuild = (name) => readFileSync(path.join(project, 'build', name), 'utf8')

test('Windows packaging fails closed instead of using stock recursive removal', () => {
  const hooks = readBuild('installer.nsh')
  assert.match(hooks, /!macro customInstall\s*!error/)
  assert.match(hooks, /!macro customUnInstall\s*!error/)
  assert.doesNotMatch(readBuild('installSection.nsh'), /\b(?:ExecWait|uninstallOldVersion)\b/)
  assert.doesNotMatch(readBuild('uninstaller.nsh'), /\bRMDir\b/)
})

test(
  'Windows installer policy preserves files in isolated fixtures',
  { skip: process.platform !== 'win32' },
  () => {
    const powershell = path.join(
      process.env.SystemRoot,
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    )
    const result = spawnSync(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(__dirname, 'windows-installer-policy.ps1')
      ],
      { cwd: project, encoding: 'utf8', timeout: 60000, windowsHide: true }
    )
    assert.ifError(result.error)
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  }
)
