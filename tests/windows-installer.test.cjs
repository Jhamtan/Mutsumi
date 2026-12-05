/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- The regression runner uses CommonJS tests. */
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const project = path.join(__dirname, '..')
const readBuild = (name) => readFileSync(path.join(project, 'build', name), 'utf8')
const systemPowerShell = () =>
  path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

test('NSIS preserves registered update targets and restart scope', () => {
  const hooks = readBuild('installer.nsh')
  const section = readBuild('installSection.nsh')
  assert.doesNotMatch(hooks, /SetErrorLevel 25/)
  assert.match(hooks, /ReadRegStr \$MutsumiUserInstallPath HKCU/)
  assert.match(hooks, /ReadRegStr \$MutsumiMachineInstallPath HKLM/)
  assert.match(hooks, /!insertmacro MutsumiExecPolicy SelectUpgrade/)
  assert.match(hooks, /GetSystemWindowsDirectoryW/)
  assert.match(hooks, /UAC_AsUser_Call Function MutsumiLaunchUpdated/)
  assert.match(hooks, /StrCpy \$INSTDIR "\$0\\Mutsumi"/)
  assert.match(hooks, /!insertmacro MutsumiRunPolicy ResolveInstall/)
  assert.match(section, /!insertmacro MutsumiPinUpgrade\s+\$\{IfNot\} \$\{isUpdated\}/)
  assert.match(
    section,
    /StrCpy \$INSTDIR \$MutsumiResolvedPath\s+\$\{EndIf\}[\s\S]*!insertmacro MutsumiRunPolicy Validate/
  )
  assert.match(
    section,
    /\$\{If\} \$\{isUpdated\}\s+\$\{AndIf\} \$\{isForceRun\}\s+Call MutsumiRestartAfterUpdate/
  )
})

test(
  'Windows upgrade selection ignores the launcher module path',
  { skip: process.platform !== 'win32' },
  () => {
    // SelectUpgrade only reads paths; it cannot touch the test directory's files.
    const result = spawnSync(
      systemPowerShell(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(project, 'build', 'windows-installer-policy.ps1'),
        '-Action',
        'SelectUpgrade'
      ],
      {
        cwd: project,
        encoding: 'utf8',
        timeout: 20000,
        windowsHide: true,
        env: {
          ...process.env,
          PSModulePath: path.join(__dirname, 'missing-powershell-modules'),
          MUTSUMI_USER_INSTALL_PATH: __dirname,
          MUTSUMI_MACHINE_INSTALL_PATH: '',
          MUTSUMI_UPGRADE_PARAMETERS: '--updated --force-run',
          MUTSUMI_UPGRADE_SCOPE: ''
        }
      }
    )
    assert.ifError(result.error)
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.equal(result.stdout.trim(), 'CurrentUser')
  }
)

test('NSIS pins the uninstall origin and only removes matching registration', () => {
  const uninstall = readBuild('uninstaller.nsh')
  const section = readBuild('installSection.nsh')
  assert.match(uninstall, /Function un\.onInit[\s\S]*?StrCpy \$MutsumiUninstallPath \$INSTDIR/)
  assert.match(uninstall, /!insertmacro MutsumiExecPolicy SelectUninstall/)
  assert.match(
    uninstall,
    /StrCpy \$INSTDIR \$MutsumiUninstallPath\s+!insertmacro customCheckAppRunning/
  )
  assert.match(
    uninstall,
    /!insertmacro MutsumiExposeShortcuts\s+!insertmacro MutsumiRunPolicy Uninstall/
  )
  assert.match(
    uninstall,
    /\$\{If\} \$MutsumiDetails == "registered"[\s\S]*?\$\{If\} \$0 == \$MutsumiPreviousPath\s+DeleteRegKey/
  )
  assert.doesNotMatch(uninstall, /Delete "\$(?:old|new)(?:Desktop|StartMenu)Link"/)
  assert.match(section, /MutsumiRunPolicy Install[\s\S]*?registryAddInstallInfo/)
})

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
    const result = spawnSync(
      systemPowerShell(),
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
