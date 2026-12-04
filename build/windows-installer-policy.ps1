param([ValidateSet('SelectUpgrade', 'Validate', 'Check', 'Close', 'Install', 'Uninstall')] [string] $Action)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$manifestName = '.mutsumi-install.json'
$owner = 'com.mutsumi.app'
$ignoreCase = [StringComparison]::OrdinalIgnoreCase
$reparsePoint = [IO.FileAttributes]::ReparsePoint
$directory = [IO.FileAttributes]::Directory

function Stop-Policy([int] $Code, [string] $Reason) {
    $failure = [InvalidOperationException]::new($Reason)
    $failure.Data['PolicyCode'] = $Code
    throw $failure
}

function Initialize-WindowsPaths {
    if ('MutsumiInstallerPaths' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class MutsumiInstallerPaths {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path,
        uint size, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(SafeProcessHandle handle, uint flags,
        StringBuilder path, ref uint size);
    [DllImport("kernel32.dll")]
    public static extern uint WaitForSingleObject(SafeProcessHandle handle, uint milliseconds);

    public static SafeProcessHandle OpenForInspection(int pid) {
        return OpenProcess(0x00101000, false, pid); // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    }

    public static string PhysicalPath(string path) {
        using (var handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (handle.IsInvalid) throw new Win32Exception();
            var value = new StringBuilder(32768);
            // Compare volume GUIDs to catch short names, aliases and SUBST drives.
            uint size = GetFinalPathNameByHandle(handle, value, (uint)value.Capacity, 1);
            if (size == 0 || size >= value.Capacity) throw new Win32Exception();
            return value.ToString().TrimEnd('\\');
        }
    }

    public static string ProcessPath(SafeProcessHandle handle) {
        var value = new StringBuilder(32768);
        uint size = (uint)value.Capacity;
        if (!QueryFullProcessImageName(handle, 0, value, ref size)) throw new Win32Exception();
        return value.ToString();
    }
}
'@
}

function Get-PathAttributes([string] $Path) {
    try { [IO.File]::GetAttributes($Path) }
    catch [IO.FileNotFoundException] { $null }
    catch [IO.DirectoryNotFoundException] { $null }
}

function Assert-PlainComponent([string] $Name) {
    if (!$Name -or $Name -match '[<>:"/\\|?*\x00-\x1f]|[. ]$' -or
        $Name -match '^(CON|PRN|AUX|NUL|COM[0-9\u00b9\u00b2\u00b3]|LPT[0-9\u00b9\u00b2\u00b3])(?:\.|$)') {
        Stop-Policy 20 'Unsafe Windows path component.'
    }
}

function Resolve-LocalPath([string] $Path, [switch] $AllowFile) {
    # Check components before normalizing Win32 aliases such as trailing dots.
    if ($Path -notmatch '^[A-Za-z]:\\') { Stop-Policy 20 'Not an absolute local drive path.' }
    $pathRoot = $Path.Substring(0, 3)
    $parts = @($Path.Substring(3).TrimEnd('\').Split('\') | Where-Object { $_ -ne '' })
    if (!$parts.Count) { Stop-Policy 20 'A volume root is not an installation path.' }
    $current = $pathRoot
    $existing = $pathRoot
    $missing = [Collections.Generic.List[string]]::new()
    for ($index = 0; $index -lt $parts.Count; $index++) {
        $part = $parts[$index]
        Assert-PlainComponent $part
        $current = [IO.Path]::Combine($current, $part)
        $attributes = Get-PathAttributes $current
        if ($null -eq $attributes) {
            $missing.Add($part)
        } else {
            if ($missing.Count -or ($attributes -band $reparsePoint) -or
                (!($attributes -band $directory) -and (!$AllowFile -or $index -ne ($parts.Count - 1)))) {
                Stop-Policy 20 'The path contains a reparse point or a non-directory parent.'
            }
            $existing = $current
        }
    }
    $physical = [MutsumiInstallerPaths]::PhysicalPath($existing)
    if ($missing.Count) { $physical += '\' + ($missing -join '\') }
    if ($physical -notmatch '^\\\\\?\\Volume\{[0-9a-f-]+\}\\') {
        Stop-Policy 20 'The target is not beneath a local volume.'
    }
    @{ Path = $current; Physical = $physical }
}

function Test-EqualPath([string] $Left, [string] $Right) {
    [string]::Equals($Left, $Right, $ignoreCase)
}

function Test-PathOverlap([string] $Left, [string] $Right) {
    (Test-EqualPath $Left $Right) -or $Left.StartsWith($Right + '\', $ignoreCase) -or
        $Right.StartsWith($Left + '\', $ignoreCase)
}

function Get-UpdateDirectoryHint([string] $Parameters) {
    # NSIS /D is the final argument and consumes spaces. Node may instead quote
    # the whole argument when the installed path contains spaces.
    $match = [regex]::Match($Parameters, '(?i)(?:^|\s)(?:"/D=([^"]*)"|/D=([^"\r\n]*))\s*$')
    if ($match.Success) {
        $hint = if ($match.Groups[1].Success) { $match.Groups[1].Value } else { $match.Groups[2].Value.TrimEnd() }
        if (!$hint) { Stop-Policy 24 'The update directory hint is empty.' }
        return $hint
    }
    if ($Parameters -match '(?i)(?:^|\s)"?/D=') {
        Stop-Policy 24 'The update directory hint is malformed.'
    }
    ''
}

function Select-UpgradeScope([string] $UserPath, [string] $MachinePath, [string] $Parameters,
                             [string] $Scope) {
    if ($Scope -and $Scope -notin 'all', 'CurrentUser') {
        Stop-Policy 24 'Conflicting or unrecognized update scope.'
    }
    $hint = Get-UpdateDirectoryHint $Parameters
    $physicalHint = if ($hint) { (Resolve-LocalPath $hint).Physical } else { '' }
    $registrations = @{ all = $MachinePath; CurrentUser = $UserPath }
    $candidates = @(
        foreach ($mode in $registrations.Keys) {
            if (($Scope -and $mode -ne $Scope) -or !$registrations[$mode]) { continue }
            $registered = Resolve-LocalPath $registrations[$mode]
            if ([IO.Directory]::Exists($registered.Path) -and
                (!$physicalHint -or (Test-EqualPath $registered.Physical $physicalHint))) { $mode }
        }
    )
    if ($candidates.Count -ne 1) {
        Stop-Policy 24 'The update must match exactly one existing registered installation.'
    }
    $candidates[0]
}

function Assert-AdminControlledPath([string] $Path, [string] $Root) {
    # A legacy HKLM target outside Program Files must not let an ordinary user
    # swap a directory or alter the files while elevated setup is running.
    $trusted = @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    $sid = [Security.Principal.SecurityIdentifier]
    $sections = [Security.AccessControl.AccessControlSections]'Access,Owner'
    $node = $Path
    while ($node) {
        $attributes = Get-PathAttributes $node
        if ($null -ne $attributes) {
            if ($attributes -band $reparsePoint) { Stop-Policy 20 'A machine-wide path is a reparse point.' }
            $acl = if ($attributes -band $directory) { [IO.Directory]::GetAccessControl($node, $sections) }
                else { [IO.File]::GetAccessControl($node, $sections) }
            if ($acl.GetOwner($sid).Value -notin $trusted) { Stop-Policy 20 'A legacy machine-wide path is not administrator-owned.' }
            $dangerous = [Security.AccessControl.FileSystemRights]'Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership'
            if ((Test-EqualPath $node $Root) -or $node.StartsWith($Root + '\', $ignoreCase)) {
                $dangerous = $dangerous -bor [Security.AccessControl.FileSystemRights]::Write
            }
            foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
                if ($rule.AccessControlType -eq 'Allow' -and
                    !($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and
                    $rule.IdentityReference.Value -notin $trusted -and ($rule.FileSystemRights -band $dangerous)) {
                    Stop-Policy 20 'A legacy machine-wide path is writable by a non-administrator.'
                }
            }
        }
        $node = [IO.Path]::GetDirectoryName($node)
    }
}

function Get-InstallContext([string] $Install, [string] $Data, [string] $Previous, [string] $Other,
                            [string] $MachineRoot, [bool] $Upgrade = $false) {
    $target = Resolve-LocalPath $Install
    $protected = Resolve-LocalPath $Data
    if (Test-PathOverlap $target.Physical $protected.Physical) {
        Stop-Policy 20 'The installation and user data directories overlap.'
    }
    if ($Other -and (Test-PathOverlap $target.Physical (Resolve-LocalPath $Other).Physical)) {
        Stop-Policy 20 'The path overlaps an installation registered for another scope.'
    }
    $registered = $false
    if ($Previous) {
        try { $registered = Test-EqualPath $target.Physical (Resolve-LocalPath $Previous).Physical }
        catch { $registered = $false }
    }
    $existing = [IO.Directory]::Exists($target.Path)
    if ($Upgrade -and (!$registered -or !$existing)) {
        Stop-Policy 24 'The selected installation is no longer registered at this directory.'
    }
    $protectedMachine = $false
    if ($MachineRoot -and !$target.Physical.StartsWith((Resolve-LocalPath $MachineRoot).Physical + '\', $ignoreCase)) {
        if (!$registered -or !$existing) { Stop-Policy 20 'New machine-wide installations require Program Files.' }
        Assert-AdminControlledPath $target.Path $target.Path
        $protectedMachine = $true
    }
    @{ Target = $target; Data = $protected; Registered = $registered; Upgrade = $Upgrade; ProtectedMachine = $protectedMachine }
}

function Get-OwnedPath([string] $Root, [string] $Relative, [bool] $ProtectedMachine = $false) {
    foreach ($part in $Relative.Split('\')) { Assert-PlainComponent $part }
    $resolved = Resolve-LocalPath ([IO.Path]::Combine($Root, $Relative)) -AllowFile
    if (!$resolved.Physical.StartsWith((Resolve-LocalPath $Root).Physical + '\', $ignoreCase)) {
        Stop-Policy 20 'A recorded path escapes the application directory.'
    }
    if ($ProtectedMachine) { Assert-AdminControlledPath $resolved.Path $Root }
    $resolved.Path
}

function Get-FileDigest([string] $Path) {
    # The updater can inherit a PowerShell Core module path. Hashing must not
    # depend on a version-specific command being discoverable in that environment.
    $stream = [IO.File]::OpenRead($Path)
    try {
        $sha256 = [Security.Cryptography.SHA256]::Create()
        try { [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
        finally { $sha256.Dispose() }
    } finally { $stream.Dispose() }
}

function Get-TreeFiles([string] $Root) {
    foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($Root)) {
        $attributes = Get-PathAttributes $entry
        if ($null -eq $attributes -or ($attributes -band $reparsePoint)) {
            Stop-Policy 20 'A file in an application tree is missing or is a reparse point.'
        }
        if ($attributes -band $directory) { Get-TreeFiles $entry }
        else { $entry }
    }
}

function Read-Ownership([string] $Root, [bool] $ProtectedMachine = $false) {
    $recordPath = Get-OwnedPath $Root $manifestName $ProtectedMachine
    if (![IO.File]::Exists($recordPath)) { return $null }
    $record = [IO.File]::ReadAllText($recordPath) | ConvertFrom-Json
    if ($record.owner -cne $owner -or $record.format -ne 1) {
        Stop-Policy 22 'Installation ownership metadata is not recognized.'
    }
    $files = @{}
    foreach ($file in $record.files) {
        if (!$file.path -or $file.path -eq $manifestName -or $file.hash -cnotmatch '^[0-9a-f]{64}$' -or
            $files.ContainsKey($file.path)) {
            Stop-Policy 22 'Installation ownership metadata is invalid.'
        }
        $null = Get-OwnedPath $Root $file.path $ProtectedMachine
        $files[$file.path] = $file.hash
    }
    $files
}

# Path and SHA-256 are taken from the published x64 payload, never from the user's disk.
# GitHub Release archive SHA-256 (mutsumi-<version>-setup.exe):
# v1.0.0 e612e6ae84180e5052be964790a1c7d734f7773a1f2f73b5f9b44e7d8ceceabc
# v1.0.1 23deb9ca29151116aa84c772a06653703591cca59a900eed7c438873a2128ae4
function Read-LegacyOwnership([string] $Path, [string] $Version) {
    if ($Version -notin '1.0.0', '1.0.1') { return @{} }
    $catalog = [IO.File]::ReadAllText($Path) | ConvertFrom-Json
    $files = @{}
    foreach ($file in $catalog.$Version) { $files[$file.path] = $file.hash }
    $files
}

function Test-InstalledAnchor($Context, [hashtable] $Files) {
    foreach ($anchor in @('mutsumi.exe', 'resources\app.asar')) {
        if (!$Files.ContainsKey($anchor)) { continue }
        $path = Get-OwnedPath $Context.Target.Path $anchor $Context.ProtectedMachine
        if ([IO.File]::Exists($path) -and (Get-FileDigest $path) -eq $Files[$anchor]) { return $true }
    }
    $false
}

function Assert-InstallDestination($Context, [string] $Version, [string] $Catalog) {
    $root = $Context.Target.Path
    if (![IO.Directory]::Exists($root) -or !([IO.Directory]::EnumerateFileSystemEntries($root) | Select-Object -First 1)) {
        if ($Context.Upgrade -or $Context.ProtectedMachine) {
            Stop-Policy 24 'The registered installation is empty; an update cannot create a new installation.'
        }
        return @{}
    }
    if (!$Context.Registered) { Stop-Policy 20 'A new installation requires an empty directory.' }
    $files = Read-Ownership $root $Context.ProtectedMachine
    if ($null -ne $files -and (Test-InstalledAnchor $Context $files)) { return $files }
    $legacy = Read-LegacyOwnership $Catalog $Version
    # A registered path alone cannot prove ownership of a shared directory.
    if (Test-InstalledAnchor $Context $legacy) { return $legacy }
    Stop-Policy 22 'The nonempty directory does not contain verified Mutsumi files.'
}

function Write-InstallFile([string] $Source, [string] $Destination, [string] $PreviousHash,
                           [string] $Backup) {
    $parent = [IO.Path]::GetDirectoryName($Destination)
    $null = [IO.Directory]::CreateDirectory($parent)
    $tempFile = [IO.Path]::Combine($parent, '.mutsumi-' + [guid]::NewGuid().ToString('n') + '.tmp')
    try {
        [IO.File]::Copy($Source, $tempFile, $false)
        if ($PreviousHash) {
            if ((Get-FileDigest $Destination) -ne $PreviousHash) {
                Stop-Policy 22 'The destination file changed during installation.'
            }
            # Never write through a hard link to a file outside the install directory.
            if ($Backup) { [IO.File]::Replace($tempFile, $Destination, $Backup) }
            else { [IO.File]::Replace($tempFile, $Destination, [NullString]::Value) }
        } else { [IO.File]::Move($tempFile, $Destination) }
    } finally {
        if ([IO.File]::Exists($tempFile)) { [IO.File]::Delete($tempFile) }
    }
}

function Install-AppFiles($Context, [string] $Stage, [string] $Version, [string] $Catalog) {
    $root = $Context.Target.Path
    $previous = Assert-InstallDestination $Context $Version $Catalog
    $stage = (Resolve-LocalPath $Stage).Path
    $recordPath = Get-OwnedPath $root $manifestName $Context.ProtectedMachine
    if ([IO.Directory]::Exists($recordPath)) { Stop-Policy 22 'The metadata path is occupied.' }
    $recordHash = if ([IO.File]::Exists($recordPath)) { Get-FileDigest $recordPath } else { '' }
    $files = @{}
    $replacements = [Collections.Generic.List[object]]::new()
    # Preflight every collision before writing anything in the chosen directory.
    foreach ($source in (Get-TreeFiles $stage | Sort-Object)) {
        $relative = $source.Substring($stage.Length + 1)
        if ($relative -eq $manifestName) { Stop-Policy 22 'The payload contains reserved metadata.' }
        $destination = Get-OwnedPath $root $relative $Context.ProtectedMachine
        $oldHash = ''
        if ([IO.Directory]::Exists($destination)) { Stop-Policy 22 'A directory occupies a payload file path.' }
        if ([IO.File]::Exists($destination)) {
            $oldHash = Get-FileDigest $destination
            if (!$previous.ContainsKey($relative) -or $oldHash -ne $previous[$relative]) {
                Stop-Policy 22 'A non-application or modified file occupies a payload file path.'
            }
        }
        $files[$relative] = Get-FileDigest $source
        $replacements.Add(@{ Source = $source; Path = $relative; OldHash = $oldHash })
    }
    foreach ($required in @('mutsumi.exe', 'resources\app.asar', 'Uninstall mutsumi.exe')) {
        if (!$files.ContainsKey($required)) { Stop-Policy 23 'The staged payload is incomplete.' }
    }
    foreach ($relative in $previous.Keys) {
        if ($files.ContainsKey($relative)) { continue }
        $path = Get-OwnedPath $root $relative $Context.ProtectedMachine
        if ([IO.File]::Exists($path) -and (Get-FileDigest $path) -eq $previous[$relative]) {
            $files[$relative] = $previous[$relative]
        }
    }
    $manifest = @{ owner = $owner; format = 1; files = @(
        $files.Keys | Sort-Object | ForEach-Object { @{ path = $_; hash = $files[$_] } }
    ) }
    $stageRecord = [IO.Path]::Combine($stage, $manifestName)
    [IO.File]::WriteAllText($stageRecord, ($manifest | ConvertTo-Json -Depth 4 -Compress))
    $written = [Collections.Generic.List[object]]::new()
    try {
        foreach ($item in $replacements) {
            if ($item.OldHash -eq $files[$item.Path]) { continue }
            $destination = Get-OwnedPath $root $item.Path $Context.ProtectedMachine
            $backup = if ($item.OldHash) { $destination + '.mutsumi-' + [guid]::NewGuid().ToString('n') + '.bak' }
            Write-InstallFile $item.Source $destination $item.OldHash $backup
            $written.Add(@{ Path = $item.Path; Backup = $backup })
        }
        Write-InstallFile $stageRecord $recordPath $recordHash
    } catch {
        # Retain the previous ownership record and roll back only our unmodified writes.
        $failure = $_
        for ($index = $written.Count - 1; $index -ge 0; $index--) {
            $item = $written[$index]
            try {
                $destination = Get-OwnedPath $root $item.Path $Context.ProtectedMachine
                if (![IO.File]::Exists($destination) -or (Get-FileDigest $destination) -ne $files[$item.Path]) { continue }
                if ($item.Backup) { [IO.File]::Replace($item.Backup, $destination, [NullString]::Value) }
                else { [IO.File]::Delete($destination) }
            } catch {
                # A concurrent writer or file lock may prevent a rollback. Leave the backup intact.
                [Console]::Error.WriteLine($_.Exception.Message)
            }
        }
        throw $failure
    }
    foreach ($item in $written) {
        if ($item.Backup) {
            try { [IO.File]::Delete($item.Backup) }
            catch { [Console]::Error.WriteLine($_.Exception.Message) }
        }
    }
}

function Remove-EmptyDirectory([string] $Path) {
    try { [IO.Directory]::Delete($Path, $false) }
    catch [IO.IOException] { }
}

function Add-ParentDirectories([hashtable] $Dirs, [string] $Path, [string] $Root) {
    $parent = [IO.Path]::GetDirectoryName($Path)
    while (!(Test-EqualPath $parent $Root)) {
        $Dirs[$parent] = $true
        $parent = [IO.Path]::GetDirectoryName($parent)
    }
}

function Get-UninstallPlan($Context) {
    if (!$Context.Registered) { Stop-Policy 20 'This directory is not the registered installation.' }
    $files = Read-Ownership $Context.Target.Path $Context.ProtectedMachine
    if ($null -eq $files -or !$files.Count) { Stop-Policy 22 'The installation ownership record is missing.' }
    $files
}

function Remove-AppFiles($Context, $Files) {
    $root = $Context.Target.Path
    if ($null -eq $Files) { $Files = Get-UninstallPlan $Context }
    $dirs = @{}
    foreach ($relative in $files.Keys) {
        $path = Get-OwnedPath $root $relative $Context.ProtectedMachine
        if ([IO.File]::Exists($path) -and (Get-FileDigest $path) -eq $files[$relative]) { [IO.File]::Delete($path) }
        Add-ParentDirectories $dirs $path $root
    }
    [IO.File]::Delete((Get-OwnedPath $root $manifestName $Context.ProtectedMachine))
    foreach ($path in ($dirs.Keys | Sort-Object Length -Descending)) { Remove-EmptyDirectory $path }
    Remove-EmptyDirectory $root
}

function Remove-MutsumiData([string] $Root) {
    if (![IO.Directory]::Exists($Root)) { return }
    $knownFiles = @('mutsumi.db', 'mutsumi.db-shm', 'mutsumi.db-wal', 'mutsumi.db-journal',
        'window-state.json', 'update-settings.json', 'close-behavior.json', 'photo-wall-limits.json',
        'remembered-account.v1.json', 'logs\main.log', 'logs\main.old.log')
    $knownPaths = @($knownFiles | ForEach-Object { Get-OwnedPath $Root $_ })
    $session = Get-OwnedPath $Root 'Session Data'
    $sessionFiles = if ([IO.Directory]::Exists($session)) {
        foreach ($file in Get-TreeFiles $session) {
            $relative = $file.Substring($session.Length + 1)
            # Chromium storage directories can also contain files copied there by a user.
            # Remove only known state databases, not the whole subtree.
            if ($relative -match '^(Preferences|Secure Preferences|Local State|Network\\Cookies(?:-journal)?)$' -or
                $relative -match '^(Local Storage\\leveldb|Session Storage|IndexedDB\\[^\\]+\.indexeddb\.leveldb)\\(CURRENT|LOCK|LOG(?:\.old)?|MANIFEST-\d+|\d+\.(log|ldb|sst|tmp))$' -or
                $relative -match '^IndexedDB\\[^\\]+\.indexeddb\.blob\\(?:[0-9a-f]+\\)+[0-9a-f]+$') {
                $file
            }
        }
    } else { @() }
    foreach ($path in $knownPaths) {
        if ([IO.File]::Exists($path)) { [IO.File]::Delete($path) }
    }
    $dirs = @{}
    foreach ($path in $sessionFiles) {
        [IO.File]::Delete($path)
        Add-ParentDirectories $dirs $path $session
    }
    foreach ($path in ($dirs.Keys | Sort-Object Length -Descending)) { Remove-EmptyDirectory $path }
    Remove-EmptyDirectory $session
    Remove-EmptyDirectory ([IO.Path]::Combine($Root, 'logs'))
    Remove-EmptyDirectory $Root
}

function Test-AppRunning($Context, [switch] $Close) {
    $executable = Get-OwnedPath $Context.Target.Path 'mutsumi.exe' $Context.ProtectedMachine
    if (![IO.File]::Exists($executable)) { return $false }
    $expected = (Resolve-LocalPath $executable -AllowFile).Physical
    $running = $false
    $unknown = $false
    $deadline = [DateTime]::UtcNow.AddSeconds(4)
    foreach ($process in [Diagnostics.Process]::GetProcessesByName('mutsumi')) {
        $handle = $null
        try {
            # Keep this handle open through the graceful close request to pin the process identity.
            $handle = [MutsumiInstallerPaths]::OpenForInspection($process.Id)
            if ($handle.IsInvalid) { $unknown = $true; continue }
            try {
                $image = [MutsumiInstallerPaths]::ProcessPath($handle)
                $physical = [MutsumiInstallerPaths]::PhysicalPath($image)
            } catch { $unknown = $true; continue }
            if (!(Test-EqualPath $expected $physical)) { continue }
            if (!$Close) { return $true }
            $running = $true
            if ($process.CloseMainWindow()) {
                $remaining = [int][Math]::Max(0, ($deadline - [DateTime]::UtcNow).TotalMilliseconds)
                if ($remaining) { $null = [MutsumiInstallerPaths]::WaitForSingleObject($handle, $remaining) }
            }
        } catch [InvalidOperationException] {
            # The process can disappear before we request a graceful close.
            $unknown = $true
        } finally {
            if ($null -ne $handle) { $handle.Dispose() }
            $process.Dispose()
        }
    }
    if ($running -and $Close) { return (Test-AppRunning $Context) }
    if ($unknown) {
        # Do not treat an inaccessible namesake as our app, unless our executable cannot be opened for update.
        try {
            $probe = [IO.File]::Open($executable, 'Open', 'ReadWrite', 'ReadWrite')
            $probe.Dispose()
        } catch [IO.IOException] { return $true }
    }
    $false
}

if ($Action) {
    try {
        # An elevated setup must neither import modules named by the launcher
        # nor depend on PowerShell Core's version of Windows PowerShell modules.
        $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
        $utility = [IO.Path]::Combine($env:PSModulePath, 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Utility.psd1')
        Import-Module -Name $utility -Global -ErrorAction Stop
        Initialize-WindowsPaths
        if ($Action -eq 'SelectUpgrade') {
            $scope = Select-UpgradeScope $env:MUTSUMI_USER_INSTALL_PATH $env:MUTSUMI_MACHINE_INSTALL_PATH `
                $env:MUTSUMI_UPGRADE_PARAMETERS $env:MUTSUMI_UPGRADE_SCOPE
            [Console]::Write($scope)
            exit 0
        }
        $upgrade = $Action -ne 'Uninstall' -and $env:MUTSUMI_UPGRADE -eq '1'
        $context = Get-InstallContext $env:MUTSUMI_INSTALL_PATH $env:MUTSUMI_DATA_PATH `
            $env:MUTSUMI_PREVIOUS_PATH $env:MUTSUMI_OTHER_PATH $env:MUTSUMI_MACHINE_ROOT $upgrade
        $catalog = [IO.Path]::Combine($PSScriptRoot, 'mutsumi-legacy-files.json')
        switch ($Action) {
            Validate { $null = Assert-InstallDestination $context $env:MUTSUMI_PREVIOUS_VERSION $catalog }
            Check { if (Test-AppRunning $context) { exit 21 } }
            Close { if (Test-AppRunning $context -Close) { exit 21 } }
            Install {
                if (Test-AppRunning $context) { exit 21 }
                Install-AppFiles $context $env:MUTSUMI_STAGE_PATH $env:MUTSUMI_PREVIOUS_VERSION $catalog
            }
            Uninstall {
                if (Test-AppRunning $context) { exit 21 }
                $plan = Get-UninstallPlan $context
                if ($env:MUTSUMI_REMOVE_DATA -eq '1' -and !$env:MUTSUMI_MACHINE_ROOT) {
                    $running = [Diagnostics.Process]::GetProcessesByName('mutsumi')
                    try {
                        if ($running.Length) { Stop-Policy 21 'Another instance may be using the shared data.' }
                    } finally {
                        foreach ($process in $running) { $process.Dispose() }
                    }
                    Remove-MutsumiData $context.Data.Path
                }
                Remove-AppFiles $context $plan
            }
        }
        exit 0
    } catch {
        [Console]::Error.WriteLine($_.Exception.Message)
        if ($_.Exception.Data.Contains('PolicyCode')) { exit $_.Exception.Data['PolicyCode'] }
        exit 23
    }
}
