. (Join-Path $PSScriptRoot '..\build\windows-installer-policy.ps1')
Initialize-WindowsPaths

function Assert-That([bool] $Condition, [string] $Message) {
    if (!$Condition) { throw $Message }
}

function Assert-Rejected([scriptblock] $Callback, [int] $Code) {
    try { $null = & $Callback }
    catch {
        if ($_.Exception.Data['PolicyCode'] -eq $Code) { return }
        throw
    }
    throw "Expected installer policy exit $Code."
}

function Write-Fixture([string] $Root, [string] $Relative, [string] $Contents) {
    $file = Join-Path $Root $Relative
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
    [IO.File]::WriteAllText($file, $Contents)
}

function New-Payload([string] $Stage, [string] $Label) {
    Write-Fixture $Stage 'mutsumi.exe' $Label
    Write-Fixture $Stage 'resources\app.asar' $Label
    Write-Fixture $Stage 'Uninstall mutsumi.exe' "$Label uninstaller"
}

function New-FixtureShortcut($Shell, [string] $Path, [string] $Target) {
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
    $shortcut = $Shell.CreateShortcut($Path)
    $shortcut.TargetPath = $Target
    $shortcut.Save()
}

function Test-Relocation([string] $Root, [string] $Data, [string] $Catalog) {
    $old = Join-Path $Root 'old shared installation'
    $new = Join-Path $Root 'new shared installation'
    $stage = Join-Path $Root 'prior-stage'
    New-Payload $stage 'previous payload'
    Write-Fixture $stage 'resources\modified.txt' 'owned payload file'
    Install-AppFiles (Get-InstallContext $old $Data) $stage '' $Catalog
    Write-Fixture $old 'resources\modified.txt' 'changed by user'
    Write-Fixture $old 'personal.txt' 'old unrelated file'
    $oldExe = Join-Path $old 'mutsumi.exe'
    $newExe = Join-Path $new 'mutsumi.exe'
    $context = Get-InstallContext $new $Data $old
    $prior = Get-PreviousInstallPlan $context '1.0.4' $Catalog
    Assert-That ($prior.Context.Target.Path -eq $old) 'Relocation must plan cleanup of the previous path for this scope.'
    Assert-That ($null -eq (Get-PreviousInstallPlan (Get-InstallContext ($old + '\') $Data $old) '1.0.4' $Catalog)) 'Equivalent paths must not clean themselves up.'
    $nested = Join-Path $old 'subdirectory'
    $nestedMove = Get-PreviousInstallPlan (Get-InstallContext $nested $Data $old) '1.0.4' $Catalog
    Assert-That ($nestedMove.Warning -match 'overlap') 'Nested relocation must not clean an enclosing prior installation.'
    Assert-Rejected { Get-UninstallPlan (Get-InstallContext $old $Data $nested) '1.0.4' $Catalog } 20
    Assert-Rejected { Get-UninstallPlan (Get-InstallContext $nested $Data $old) '1.0.4' $Catalog } 20
    $dataOverlap = Get-PreviousInstallPlan (Get-InstallContext $new $Data $Data) '1.0.4' $Catalog
    $otherOverlap = Get-PreviousInstallPlan (Get-InstallContext $new $Data $old $old) '1.0.4' $Catalog
    Assert-That ($dataOverlap.Warning -match 'user data') 'Relocation must not clean a stale registration pointing to user data.'
    Assert-That ($otherOverlap.Warning -match 'another scope') 'Relocation must not clean a directory registered in another scope.'

    $desktop = Join-Path $Root 'Desktop'
    $programs = Join-Path $Root 'Start Menu\Programs'
    $oldLink = Join-Path $desktop 'old shortcut.lnk'
    $activeLink = Join-Path $desktop 'active shortcut.lnk'
    $oldMenu = Join-Path $programs 'Group\old shortcut.lnk'
    $outsideLink = Join-Path $Root 'outside shortcut.lnk'
    $shell = New-Object -ComObject WScript.Shell
    New-FixtureShortcut $shell $oldLink $oldExe
    New-FixtureShortcut $shell $activeLink $newExe
    New-FixtureShortcut $shell $oldMenu $oldExe
    New-FixtureShortcut $shell $outsideLink $oldExe
    $env:MUTSUMI_DESKTOP_DIR = $desktop
    $env:MUTSUMI_PROGRAMS_DIR = $programs
    $env:MUTSUMI_DESKTOP_LINK = $activeLink
    $env:MUTSUMI_OLD_DESKTOP_LINK = $oldLink
    $env:MUTSUMI_START_MENU_LINK = $outsideLink
    $env:MUTSUMI_OLD_START_MENU_LINK = $oldMenu

    $partialStage = Join-Path $Root 'incomplete-relocation-stage'
    Write-Fixture $partialStage 'mutsumi.exe' 'incomplete payload'
    Assert-Rejected { Install-WithPreviousCleanup $context $partialStage '1.0.4' $Catalog } 23
    Assert-That ([IO.File]::Exists($oldExe) -and [IO.File]::Exists($oldLink)) 'Failed relocation removed files or shortcuts from the old installation.'
    $nextStage = Join-Path $Root 'relocation-stage'
    New-Payload $nextStage 'relocated payload'
    Assert-That ($null -eq (Install-WithPreviousCleanup $context $nextStage '1.0.4' $Catalog)) 'Verified relocation should not report a cleanup warning.'
    Assert-That ([IO.File]::Exists($newExe) -and ![IO.File]::Exists($oldExe)) 'Relocation did not move the owned payload to the new folder.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $old 'resources\modified.txt')) -eq 'changed by user') 'Relocation removed a modified file.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $old 'personal.txt')) -eq 'old unrelated file') 'Relocation removed an unmanaged file.'
    Assert-That (![IO.File]::Exists($oldLink) -and ![IO.File]::Exists($oldMenu)) 'Owned shortcuts to the old directory were not removed.'
    Assert-That ([IO.File]::Exists($activeLink) -and [IO.File]::Exists($outsideLink)) 'An active or out-of-scope shortcut was removed.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $Data 'mutsumi.db')) -eq 'synthetic diaries') 'Relocation touched user data.'

    $legacy = Join-Path $Root 'legacy move'
    New-Payload $legacy 'legacy'
    Write-Fixture $legacy 'personal.txt' 'unmanaged legacy file'
    $legacyTarget = Join-Path $Root 'legacy new install'
    $legacyStage = Join-Path $Root 'legacy relocation stage'
    New-Payload $legacyStage 'relocated legacy payload'
    $legacyContext = Get-InstallContext $legacyTarget $Data $legacy
    Assert-That ($null -eq (Install-WithPreviousCleanup $legacyContext $legacyStage '1.0.0' $Catalog)) 'Verified legacy cleanup should not report a warning.'
    Assert-That (![IO.File]::Exists((Join-Path $legacy 'mutsumi.exe')) -and [IO.File]::Exists((Join-Path $legacy 'personal.txt'))) 'Legacy cleanup did not respect the official hash inventory.'

    $unverified = Join-Path $Root 'unverified old directory'
    Write-Fixture $unverified 'Uninstall mutsumi.exe' 'unowned namesake'
    $safeTarget = Join-Path $Root 'new install after stale registration'
    $safeStage = Join-Path $Root 'stale registration stage'
    New-Payload $safeStage 'fresh payload'
    $warning = Install-WithPreviousCleanup (Get-InstallContext $safeTarget $Data $unverified) $safeStage '1.0.4' $Catalog
    Assert-That ($warning -match 'not removed' -and [IO.File]::Exists((Join-Path $unverified 'Uninstall mutsumi.exe'))) 'An unverified prior path must be kept with a diagnostic.'
    Assert-That ([IO.File]::Exists((Join-Path $safeTarget 'mutsumi.exe'))) 'An unverified prior path blocked the new installation.'

    $orphan = Join-Path $Root 'partial orphan'
    $orphanStage = Join-Path $Root 'orphan stage'
    New-Payload $orphanStage 'orphan payload'
    Install-AppFiles (Get-InstallContext $orphan $Data) $orphanStage '' $Catalog
    $orphanExe = Join-Path $orphan 'mutsumi.exe'
    [IO.File]::Delete($orphanExe)
    [IO.File]::Delete((Join-Path $orphan 'resources\app.asar'))
    Write-Fixture $orphan 'keep.txt' 'unrelated file'
    New-FixtureShortcut $shell $oldLink $orphanExe
    Assert-That ((Select-UninstallScope $orphan $new $legacyTarget) -eq 'unregistered') 'Scope selection must treat a verified copy with no matching registry path as an orphan.'
    Assert-That ((Select-UninstallScope $new ($new + '\') $legacyTarget) -eq 'CurrentUser') 'Uninstall scope must match the launching directory in HKCU by physical path.'
    Assert-That ((Select-UninstallScope $new $legacyTarget $new) -eq 'all') 'Uninstall scope must match the launching directory in HKLM by physical path.'
    Assert-Rejected { Select-UninstallScope $new $new ($new + '\') } 20
    $orphanContext = Get-InstallContext $orphan $Data $new $legacyTarget
    $orphanPlan = Get-UninstallPlan $orphanContext '' $Catalog
    Assert-That (!$orphanContext.Registered -and $orphanPlan.Files.ContainsKey('Uninstall mutsumi.exe')) 'An orphan with a matching uninstaller hash should be removable.'
    Remove-InstalledCopy $orphanContext $orphanPlan
    Assert-That (![IO.File]::Exists((Join-Path $orphan 'Uninstall mutsumi.exe')) -and [IO.File]::Exists((Join-Path $orphan 'keep.txt'))) 'Orphan uninstall removed the wrong files.'
    Assert-That ([IO.File]::Exists($newExe) -and [IO.File]::Exists($activeLink) -and ![IO.File]::Exists($oldLink)) 'Orphan uninstall touched the active copy or did not remove its own shortcut.'

    foreach ($kind in 'Windows', 'ProgramFiles', 'ProgramFilesX86', 'CommonProgramFiles', 'CommonProgramFilesX86', 'CommonApplicationData') {
        $known = [Environment]::GetFolderPath([Environment+SpecialFolder] $kind)
        if ($known) { Assert-Rejected { Get-UninstallPlan (Get-InstallContext $known $Data $known) '' $Catalog } 20 }
    }
    $windows = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
    Assert-Rejected { Get-UninstallPlan (Get-InstallContext (Join-Path $windows 'mutsumi-safety-test') $Data) '' $Catalog } 20
    $programFiles = [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)
    Assert-SafeRemovalRoot (Resolve-LocalPath (Join-Path $programFiles 'mutsumi-safety-test'))
    $realData = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::ApplicationData)) 'mutsumi'
    if ($realData -match '^[A-Za-z]:\\') {
        Assert-Rejected { Get-UninstallPlan (Get-InstallContext $realData $Data $realData) '' $Catalog } 20
    }
    Write-Output 'Relocation, orphan ownership, and shortcut fixtures passed.'
}

function Test-ProcessPaths([string] $Root, [string] $Data) {
    if (![Environment]::UserInteractive) { return }
    $ownRoot = Join-Path $Root 'process-own'
    $otherRoot = Join-Path $Root 'process-other'
    $null = [IO.Directory]::CreateDirectory($ownRoot)
    $null = [IO.Directory]::CreateDirectory($otherRoot)
    $ownExe = Join-Path $ownRoot 'mutsumi.exe'
    $otherExe = Join-Path $otherRoot 'mutsumi.exe'
    Add-Type -ReferencedAssemblies 'System.Windows.Forms.dll' -OutputType WindowsApplication `
        -OutputAssembly $ownExe -TypeDefinition @'
using System;
using System.Windows.Forms;
public static class InstallerProcessFixture {
    [STAThread] public static void Main() {
        Application.Run(new Form { Text = "Installer path fixture", Width = 180, Height = 60 });
    }
}
'@
    [IO.File]::Copy($ownExe, $otherExe)
    $entries = @(@{ path = 'mutsumi.exe'; hash = (Get-FileDigest $ownExe) })
    $record = @{ owner = 'com.mutsumi.app'; format = 1; files = $entries } | ConvertTo-Json -Depth 4 -Compress
    Write-Fixture $ownRoot '.mutsumi-install.json' $record
    $move = Get-InstallContext (Join-Path $Root 'process-new') $Data $ownRoot
    $previous = Get-PreviousInstallPlan $move '' ''
    $own = [Diagnostics.Process]::Start($ownExe)
    $other = [Diagnostics.Process]::Start($otherExe)
    try {
        Assert-That ($own.WaitForInputIdle(5000) -and $other.WaitForInputIdle(5000)) 'Expected both synthetic processes to be running.'
        $context = Get-InstallContext $ownRoot $Data
        Assert-That ((Test-AppRunning $context) -and (Test-InstallProcesses $move @{} $previous)) 'The verified previous executable path was not found.'
        Assert-That (!(Test-InstallProcesses $move @{} $previous -Close)) 'The matching previous process did not close.'
        Assert-That ($own.HasExited -and !$other.HasExited) 'The namesake process was closed instead of the matching process.'
        Write-Output 'Only the synthetic process at the selected executable path was closed.'
    } finally {
        foreach ($process in @($own, $other)) {
            if (!$process.HasExited) {
                $null = $process.CloseMainWindow()
                # These handles refer only to the children created by this fixture.
                if (!$process.WaitForExit(4000)) { $process.Kill(); $process.WaitForExit() }
            }
            $process.Dispose()
        }
    }
}

$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('mutsumi-policy-test-' + [guid]::NewGuid().ToString('n'))
$null = [IO.Directory]::CreateDirectory($testRoot)
$junction = Join-Path $testRoot 'junction'
try {
    $data = Join-Path $testRoot 'appdata\mutsumi'
    Write-Fixture $data 'mutsumi.db' 'synthetic diaries'
    Write-Fixture $data 'personal.txt' 'unrelated data'
    Assert-Rejected { Get-InstallContext $data $data } 20
    Assert-Rejected { Get-InstallContext (Join-Path $data 'nested') $data } 20
    Assert-Rejected { Get-InstallContext (Split-Path $data) $data } 20
    $null = Get-InstallContext ($data + '-other') $data
    $null = New-Item -ItemType Junction -Path $junction -Target $data
    Assert-Rejected { Get-InstallContext (Join-Path $junction 'nested') $data } 20
    [IO.Directory]::Delete($junction, $false)

    $shared = Join-Path $testRoot 'mutsumi-projects\shared'
    Write-Fixture $shared 'personal.txt' 'shared file'
    Assert-Rejected { Assert-InstallDestination (Get-InstallContext $shared $data) '' '' } 20
    $child = Join-Path $shared 'Mutsumi'
    $defaultChild = Join-Path $testRoot 'Program Files\Mutsumi'
    $null = [IO.Directory]::CreateDirectory($defaultChild)
    $emptyFolder = Join-Path $testRoot 'Custom Apps\Empty Folder'
    $null = [IO.Directory]::CreateDirectory($emptyFolder)
    Assert-That ((Resolve-InstallDestination $emptyFolder $data) -eq 'keep') 'An empty custom folder should be kept even without the app name.'
    Assert-That ((Resolve-InstallDestination $defaultChild $data) -eq 'keep') 'An empty Mutsumi folder must not get a second app subfolder.'
    Assert-That ((Resolve-InstallDestination $shared $data) -eq 'append') 'A nonempty parent must use a new Mutsumi child.'
    Assert-That (![IO.Directory]::Exists($child)) 'The directory preview created the installation folder.'
    $null = [IO.Directory]::CreateDirectory($child)
    Assert-That ((Resolve-InstallDestination $shared $data) -eq 'append') 'An existing empty child should also be reused.'
    Write-Fixture $child 'personal.txt' 'do not replace this'
    Assert-Rejected { Resolve-InstallDestination $shared $data } 20
    Assert-That ((Resolve-InstallDestination $child $data) -eq 'append') 'A nonempty folder named Mutsumi is not proof of an installation.'
    Assert-Rejected { Resolve-InstallDestination (Split-Path $data) $data } 20
    Assert-Rejected { Resolve-InstallDestination $shared $data '' $child } 20
    Assert-Rejected { Get-UninstallPlan (Get-InstallContext $shared $data) } 20
    Assert-Rejected { Get-UninstallPlan (Get-InstallContext $shared $data $shared) } 22
    Assert-That ([IO.File]::Exists((Join-Path $data 'mutsumi.db'))) 'A rejected uninstall changed application data.'

    $legacy = Join-Path $testRoot 'Historical User Programs\mutsumi'
    New-Payload $legacy 'legacy'
    $userHint = '--updated --force-run "/D={0}"' -f $legacy
    $machine = Join-Path $testRoot ('Custom Apps\Caf' + [char]0x00e9)
    $machineStage = Join-Path $testRoot 'machine-stage'
    New-Payload $machineStage 'machine first install'
    Assert-That ((Resolve-InstallDestination $machine $data '' $legacy) -eq 'keep') 'A new custom all-users destination should be accepted.'
    Install-AppFiles (Get-InstallContext $machine $data '' $legacy) $machineStage '' ''
    Write-Fixture $machine 'personal.txt' 'keep next to machine files'
    $machineHint = '--updated /S /D={0}' -f $machine
    Assert-That ((Select-UpgradeScope $legacy '' '--updated --force-run' '') -eq 'CurrentUser') 'An older updater must reuse the only per-user registration.'
    Assert-That ((Select-UpgradeScope '' $machine '--updated --force-run' '') -eq 'all') 'An older updater must reuse the only machine registration.'
    Assert-Rejected { Select-UpgradeScope $legacy $machine '--updated --force-run' '' } 24
    Assert-That ((Select-UpgradeScope $legacy $machine $userHint '') -eq 'CurrentUser') 'A quoted Electron /D argument must identify the user registration.'
    Assert-That ((Select-UpgradeScope $legacy $machine $machineHint '') -eq 'all') 'An unquoted final /D path must identify the machine registration.'
    Assert-That ((Select-UpgradeScope $legacy $machine '--updated --force-run' 'all') -eq 'all') 'An explicit machine scope must remain selected.'
    Assert-Rejected { Select-UpgradeScope $legacy $machine $userHint 'all' } 24
    Assert-Rejected { Select-UpgradeScope $legacy $machine ('--updated "/D={0}"' -f $shared) '' } 24
    Assert-Rejected { Select-UpgradeScope $legacy $machine '--updated "/D=C:\Unclosed quote' '' } 24
    Assert-Rejected { Select-UpgradeScope $legacy $legacy $userHint '' } 24
    Assert-Rejected { Get-InstallContext $shared $data $legacy '' $true } 24
    $emptyUpdate = Get-InstallContext $defaultChild $data $defaultChild $legacy $true
    Assert-Rejected { Assert-InstallDestination $emptyUpdate '1.0.2' '' } 24
    Assert-That ((Resolve-InstallDestination $machine $data $machine $legacy '1.0.3') -eq 'keep') 'An occupied registered directory should be reused without adding a subfolder.'
    Assert-That ((Resolve-InstallDestination $machine $data '' $legacy) -eq 'keep') 'The ownership marker should recognize a prior install even without its registration.'
    $machineUpdate = Join-Path $testRoot 'machine-update'
    New-Payload $machineUpdate 'machine upgraded'
    Install-AppFiles (Get-InstallContext $machine $data $machine $legacy $true) $machineUpdate '1.0.3' ''
    Assert-That ([IO.File]::ReadAllText((Join-Path $machine 'mutsumi.exe')) -eq 'machine upgraded') 'The registered custom installation was not upgraded in place.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $machine 'personal.txt')) -eq 'keep next to machine files') 'An unrelated file in the install directory was changed.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $data 'mutsumi.db')) -eq 'synthetic diaries') 'The update changed user data.'
    Write-Fixture $testRoot 'hash-fixture.txt' 'abc'
    Assert-That ((Get-FileDigest (Join-Path $testRoot 'hash-fixture.txt')) -eq 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') 'The standalone file digest must be SHA-256.'
    Write-Fixture $legacy 'resources\user-content.txt' 'keep in install tree'
    Write-Fixture (Split-Path $legacy) 'mutsumi-1.0.2-setup.exe' 'neighboring installer'
    $catalog = Join-Path $testRoot 'catalog.json'
    $entries = @('mutsumi.exe', 'resources\app.asar', 'Uninstall mutsumi.exe') | ForEach-Object {
        @{ path = $_; hash = (Get-FileDigest (Join-Path $legacy $_)) }
    }
    [IO.File]::WriteAllText($catalog, (@{ '1.0.0' = @($entries); '1.0.1' = @() } | ConvertTo-Json -Depth 4 -Compress))
    Assert-That ((Resolve-InstallDestination $legacy $data '' $machine '' $catalog) -eq 'keep') 'Recognized legacy application files should not get a new subdirectory.'
    $namesake = Join-Path $testRoot 'unrelated-folder'
    Write-Fixture $namesake 'Uninstall mutsumi.exe' 'unrelated namesake'
    Assert-That ((Resolve-InstallDestination $namesake $data '' $machine '' $catalog) -eq 'append') 'An uninstaller name alone must not make a shared folder reusable.'
    $legacyContext = Get-InstallContext $legacy $data $legacy $machine $true
    $partial = Join-Path $testRoot 'partial-stage'
    Write-Fixture $partial 'mutsumi.exe' 'broken stage'
    Write-Fixture $partial 'resources\app.asar' 'broken stage'
    Assert-Rejected { Install-AppFiles $legacyContext $partial '1.0.0' $catalog } 23
    Assert-That ([IO.File]::ReadAllText((Join-Path $legacy 'mutsumi.exe')) -eq 'legacy') 'Incomplete payload changed installed files.'

    $nextStage = Join-Path $testRoot 'next-stage'
    New-Payload $nextStage 'upgraded'
    Write-Fixture $nextStage 'unmanaged.txt' 'new app file'
    Write-Fixture $legacy 'unmanaged.txt' 'personal file occupying a planned path'
    Assert-Rejected { Install-AppFiles $legacyContext $nextStage '1.0.0' $catalog } 22
    Assert-That ([IO.File]::ReadAllText((Join-Path $legacy 'mutsumi.exe')) -eq 'legacy') 'A preflight conflict allowed other writes.'
    [IO.File]::Delete((Join-Path $nextStage 'unmanaged.txt'))
    Install-AppFiles $legacyContext $nextStage '1.0.0' $catalog
    $verified = Assert-InstallDestination $legacyContext '1.0.2' $catalog
    Assert-That ($verified['mutsumi.exe'] -eq (Get-FileDigest (Join-Path $legacy 'mutsumi.exe'))) 'The 1.0.2 ownership record must be reusable in place.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $legacy 'Uninstall mutsumi.exe')) -eq 'upgraded uninstaller') 'The legacy uninstaller was not replaced.'
    Assert-That ([IO.File]::Exists((Join-Path (Split-Path $legacy) 'mutsumi-1.0.2-setup.exe'))) 'The neighboring installer was removed.'

    $rollbackStage = Join-Path $testRoot 'rollback-stage'
    New-Payload $rollbackStage 'locked upgrade'
    $locked = [IO.File]::Open((Join-Path $legacy 'resources\app.asar'), 'Open', 'Read', 'Read')
    try {
        $aborted = $false
        try { Install-AppFiles $legacyContext $rollbackStage '' '' }
        catch [System.Management.Automation.MethodInvocationException] { $aborted = $true }
        Assert-That $aborted 'Expected a locked install file to stop the upgrade.'
    } finally { $locked.Dispose() }
    Assert-That ([IO.File]::ReadAllText((Join-Path $legacy 'mutsumi.exe')) -eq 'upgraded') 'An earlier replacement was not rolled back.'
    Assert-That ((Read-Ownership $legacy)['mutsumi.exe'] -eq (Get-FileDigest (Join-Path $legacy 'mutsumi.exe'))) 'Rollback invalidated the old manifest.'

    Write-Fixture $legacy 'resources\app.asar' 'user-replaced payload path'
    Remove-AppFiles $legacyContext
    Assert-That (![IO.File]::Exists((Join-Path $legacy 'mutsumi.exe'))) 'An unchanged owned file was not removed.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $legacy 'resources\app.asar')) -eq 'user-replaced payload path') 'A changed owned path was removed.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $legacy 'resources\user-content.txt')) -eq 'keep in install tree') 'Unmanaged file was removed.'
    Assert-That ([IO.File]::ReadAllText((Join-Path $legacy 'unmanaged.txt')) -eq 'personal file occupying a planned path') 'Unmanaged collision was overwritten.'
    Assert-That ([IO.File]::Exists((Join-Path $data 'mutsumi.db'))) 'Uninstall did not keep the database by default.'
    Test-Relocation (Join-Path $testRoot 'relocations') $data $catalog
    Write-Fixture $data 'Session Data\Local Storage\leveldb\000001.log' 'synthetic session database'
    Write-Fixture $data 'Session Data\Local Storage\leveldb\keep.txt' 'unrelated nested content'
    Remove-MutsumiData $data
    Assert-That (![IO.File]::Exists((Join-Path $data 'mutsumi.db'))) 'Explicit data removal did not remove the database.'
    Assert-That (![IO.File]::Exists((Join-Path $data 'Session Data\Local Storage\leveldb\000001.log'))) 'Explicit data removal did not remove managed Chromium state.'
    Assert-That ([IO.File]::Exists((Join-Path $data 'personal.txt'))) 'Explicit data removal deleted an unrelated file.'
    Assert-That ([IO.File]::Exists((Join-Path $data 'Session Data\Local Storage\leveldb\keep.txt'))) 'Explicit data removal deleted unrelated nested content.'
    Test-ProcessPaths $testRoot $data
    Write-Output 'Installer policy tests passed.'
} finally {
    # Every fixture, including the junction target, was created in this exact scratch directory.
    if ([IO.Directory]::Exists($junction)) { [IO.Directory]::Delete($junction, $false) }
    if ($testRoot -eq (Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetFileName($testRoot))) -and
        [IO.Path]::GetFileName($testRoot) -match '^mutsumi-policy-test-[0-9a-f]{32}$') {
        [IO.Directory]::Delete($testRoot, $true)
    }
}
