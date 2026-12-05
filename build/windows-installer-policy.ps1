param([ValidateSet('SelectUpgrade', 'SelectUninstall', 'ResolveInstall', 'Validate', 'Check', 'Close', 'Install', 'Uninstall')] [string] $Action)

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

function Select-UninstallScope([string] $Install, [string] $UserPath, [string] $MachinePath) {
    $target = Resolve-LocalPath $Install
    if (![IO.Directory]::Exists($target.Path)) { Stop-Policy 20 'The uninstaller directory does not exist.' }
    $registrations = @{ all = $MachinePath; CurrentUser = $UserPath }
    $candidates = @(
        foreach ($mode in $registrations.Keys) {
            if (!$registrations[$mode]) { continue }
            if (Test-EqualPath $target.Physical (Resolve-LocalPath $registrations[$mode]).Physical) { $mode }
        }
    )
    if ($candidates.Count -gt 1) { Stop-Policy 20 'Both install scopes register this uninstaller directory.' }
    if ($candidates.Count) { return $candidates[0] }
    'unregistered'
}

function Test-RegisteredPath($Target, [string] $Previous) {
    if (!$Previous) { return $false }
    try { Test-EqualPath $Target.Physical (Resolve-LocalPath $Previous).Physical }
    catch { $false }
}

function Get-InstallContext([string] $Install, [string] $Data, [string] $Previous, [string] $Other,
                            [bool] $Upgrade = $false) {
    $target = Resolve-LocalPath $Install
    $protected = Resolve-LocalPath $Data
    if (Test-PathOverlap $target.Physical $protected.Physical) {
        Stop-Policy 20 'The installation and user data directories overlap.'
    }
    if ($Other -and (Test-PathOverlap $target.Physical (Resolve-LocalPath $Other).Physical)) {
        Stop-Policy 20 'The path overlaps an installation registered for another scope.'
    }
    $registered = Test-RegisteredPath $target $Previous
    if ($Upgrade -and (!$registered -or ![IO.Directory]::Exists($target.Path))) {
        Stop-Policy 24 'The selected installation is no longer registered at this directory.'
    }
    @{ Target = $target; Data = $protected; Registered = $registered; Upgrade = $Upgrade; Previous = $Previous; Other = $Other }
}

function Get-OwnedPath([string] $Root, [string] $Relative) {
    foreach ($part in $Relative.Split('\')) { Assert-PlainComponent $part }
    $resolved = Resolve-LocalPath ([IO.Path]::Combine($Root, $Relative)) -AllowFile
    if (!$resolved.Physical.StartsWith((Resolve-LocalPath $Root).Physical + '\', $ignoreCase)) {
        Stop-Policy 20 'A recorded path escapes the application directory.'
    }
    $resolved.Path
}

function Get-StreamDigest([IO.Stream] $Stream) {
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha256.ComputeHash($Stream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha256.Dispose() }
}

function Get-FileDigest([string] $Path) {
    # The updater can inherit a PowerShell Core module path. Hashing must not
    # depend on a version-specific command being discoverable in that environment.
    $stream = [IO.File]::OpenRead($Path)
    try { Get-StreamDigest $stream }
    finally { $stream.Dispose() }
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

function Read-Ownership([string] $Root, [ref] $RecordHash) {
    $recordPath = Get-OwnedPath $Root $manifestName
    if (![IO.File]::Exists($recordPath)) { return $null }
    $stream = [IO.File]::OpenRead($recordPath)
    try {
        if ($null -ne $RecordHash) {
            $RecordHash.Value = Get-StreamDigest $stream
            $stream.Position = 0
        }
        $reader = [IO.StreamReader]::new($stream)
        try { $record = $reader.ReadToEnd() | ConvertFrom-Json }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
    if ($record.owner -cne $owner -or $record.format -ne 1) {
        Stop-Policy 22 'Installation ownership metadata is not recognized.'
    }
    $files = @{}
    foreach ($file in $record.files) {
        if (!$file.path -or $file.path -eq $manifestName -or $file.hash -cnotmatch '^[0-9a-f]{64}$' -or
            $files.ContainsKey($file.path)) {
            Stop-Policy 22 'Installation ownership metadata is invalid.'
        }
        $null = Get-OwnedPath $Root $file.path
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

function Test-OwnedFile([string] $Root, [string] $Relative, [hashtable] $Files) {
    if (!$Files.ContainsKey($Relative)) { return $false }
    $path = Get-OwnedPath $Root $Relative
    [IO.File]::Exists($path) -and (Get-FileDigest $path) -eq $Files[$Relative]
}

function Test-InstalledAnchor([string] $Root, [hashtable] $Files, [switch] $ForRemoval) {
    $anchors = @('mutsumi.exe', 'resources\app.asar')
    if ($ForRemoval) { $anchors += 'Uninstall mutsumi.exe' }
    foreach ($anchor in $anchors) {
        if (Test-OwnedFile $Root $anchor $Files) { return $true }
    }
    $false
}

function Find-InstallOwnership([string] $Root, [bool] $Registered, [string] $Version, [string] $Catalog,
                               [switch] $ForRemoval) {
    $recordHash = ''
    $files = Read-Ownership $Root ([ref] $recordHash)
    if ($null -ne $files -and (Test-InstalledAnchor $Root $files -ForRemoval:$ForRemoval)) {
        return @{ Files = $files; RecordHash = $recordHash }
    }

    # Without registration, require the legacy uninstaller marker as well as a
    # known payload hash. Never run the old uninstaller or trust its name alone.
    $versions = if ($Registered -and $Version -in '1.0.0', '1.0.1') { $Version }
        elseif ([IO.File]::Exists([IO.Path]::Combine($Root, 'Uninstall mutsumi.exe'))) { '1.0.1'; '1.0.0' }
    foreach ($legacyVersion in $versions) {
        $files = Read-LegacyOwnership $Catalog $legacyVersion
        if (Test-InstalledAnchor $Root $files -ForRemoval:$ForRemoval) {
            return @{ Files = $files; RecordHash = '' }
        }
    }
    return $null
}

function Test-EmptyInstallDirectory([string] $Root) {
    ![IO.Directory]::Exists($Root) -or !([IO.Directory]::EnumerateFileSystemEntries($Root) | Select-Object -First 1)
}

function Assert-InstallDestination($Context, [string] $Version, [string] $Catalog) {
    $root = $Context.Target.Path
    if (Test-EmptyInstallDirectory $root) {
        if ($Context.Upgrade) {
            Stop-Policy 24 'The registered installation is empty; an update cannot create a new installation.'
        }
        return @{}
    }
    $ownership = Find-InstallOwnership $root $Context.Registered $Version $Catalog
    if ($null -ne $ownership) { return $ownership.Files }
    if (!$Context.Registered) { Stop-Policy 20 'The new installation directory is not empty.' }
    # A registered path alone cannot prove ownership of a shared directory.
    Stop-Policy 22 'The nonempty registered directory does not contain verified Mutsumi files.'
}

function Resolve-InstallDestination([string] $Install, [string] $Data, [string] $Previous, [string] $Other,
                                    [string] $Version, [string] $Catalog) {
    $selected = Resolve-LocalPath $Install
    # A populated parent may contain an installation or user data underneath
    # it. Check overlap against the actual write target after choosing it.
    if (!(Test-RegisteredPath $selected $Previous) -and !(Test-EmptyInstallDirectory $selected.Path) -and
        $null -eq (Find-InstallOwnership $selected.Path $false $Version $Catalog)) {
        $child = [IO.Path]::Combine($selected.Path, 'Mutsumi')
        $context = Get-InstallContext $child $Data $Previous $Other
        $null = Assert-InstallDestination $context $Version $Catalog
        return 'append'
    }
    $context = Get-InstallContext $selected.Path $Data $Previous $Other
    $null = Assert-InstallDestination $context $Version $Catalog
    'keep'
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
    $recordPath = Get-OwnedPath $root $manifestName
    if ([IO.Directory]::Exists($recordPath)) { Stop-Policy 22 'The metadata path is occupied.' }
    $recordHash = if ([IO.File]::Exists($recordPath)) { Get-FileDigest $recordPath } else { '' }
    $files = @{}
    $replacements = [Collections.Generic.List[object]]::new()
    # Preflight every collision before writing anything in the chosen directory.
    foreach ($source in (Get-TreeFiles $stage | Sort-Object)) {
        $relative = $source.Substring($stage.Length + 1)
        if ($relative -eq $manifestName) { Stop-Policy 22 'The payload contains reserved metadata.' }
        $destination = Get-OwnedPath $root $relative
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
        $path = Get-OwnedPath $root $relative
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
            $destination = Get-OwnedPath $root $item.Path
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
                $destination = Get-OwnedPath $root $item.Path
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
    catch [IO.IOException], [UnauthorizedAccessException] { }
}

function Add-ParentDirectories([hashtable] $Dirs, [string] $Path, [string] $Root) {
    $parent = [IO.Path]::GetDirectoryName($Path)
    while (!(Test-EqualPath $parent $Root)) {
        $Dirs[$parent] = $true
        $parent = [IO.Path]::GetDirectoryName($parent)
    }
}

function Assert-SafeRemovalRoot($Target) {
    $windows = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
    if (!$windows -or (Test-PathOverlap $Target.Physical ([MutsumiInstallerPaths]::PhysicalPath($windows)))) {
        Stop-Policy 20 'The removal path overlaps the Windows system directory.'
    }
    foreach ($kind in 'ProgramFiles', 'ProgramFilesX86', 'CommonProgramFiles', 'CommonProgramFilesX86', 'CommonApplicationData') {
        $folder = [Environment]::GetFolderPath([Environment+SpecialFolder] $kind)
        if (!$folder) { continue }
        $physical = [MutsumiInstallerPaths]::PhysicalPath($folder)
        if ((Test-EqualPath $Target.Physical $physical) -or $physical.StartsWith($Target.Physical + '\', $ignoreCase)) {
            Stop-Policy 20 'The removal path is a shared Windows application root or its parent.'
        }
    }

    # With alternate elevation credentials, the configured data can be for the
    # launching account. Protect the elevated account's local profile as well.
    $appData = [Environment]::GetFolderPath([Environment+SpecialFolder]::ApplicationData)
    if ($appData -match '^[A-Za-z]:\\') {
        $data = [IO.Path]::Combine($appData, 'mutsumi')
        $physicalData = if ($null -ne (Get-PathAttributes $data)) { [MutsumiInstallerPaths]::PhysicalPath($data) }
            else { [MutsumiInstallerPaths]::PhysicalPath($appData) + '\mutsumi' }
        if (Test-PathOverlap $Target.Physical $physicalData) {
            Stop-Policy 20 'The removal path overlaps application data for this account.'
        }
    }
}

function Get-UninstallPlan($Context, [string] $Version, [string] $Catalog) {
    Assert-SafeRemovalRoot $Context.Target
    if (!$Context.Registered -and $Context.Previous -and
        (Test-PathOverlap $Context.Target.Physical (Resolve-LocalPath $Context.Previous).Physical)) {
        Stop-Policy 20 'The removal path overlaps the active installation for this scope.'
    }
    $ownership = Find-InstallOwnership $Context.Target.Path $Context.Registered $Version $Catalog -ForRemoval
    if ($null -eq $ownership) {
        $failure = if ($Context.Registered) { 22 } else { 20 }
        Stop-Policy $failure 'The directory does not contain a verified Mutsumi installation.'
    }
    $ownership
}

function Get-PreviousInstallPlan($Context, [string] $Version, [string] $Catalog) {
    if ($Context.Upgrade -or $Context.Registered -or !$Context.Previous) { return $null }
    try {
        $previous = Get-InstallContext $Context.Previous $Context.Data.Path $Context.Previous $Context.Other
        if (Test-PathOverlap $previous.Target.Physical $Context.Target.Physical) {
            Stop-Policy 20 'The previous and new installation paths overlap.'
        }
        $ownership = Get-UninstallPlan $previous $Version $Catalog
        @{ Context = $previous; Ownership = $ownership; Warning = '' }
    } catch {
        @{ Context = $null; Ownership = $null; Warning = 'Previous installation was not removed: ' + $_.Exception.Message }
    }
}

function Remove-AppFiles($Context, $Plan) {
    $root = $Context.Target.Path
    if ($null -eq $Plan) { $Plan = Get-UninstallPlan $Context }
    $recordPath = Get-OwnedPath $root $manifestName
    if ($Plan.RecordHash -and (![IO.File]::Exists($recordPath) -or (Get-FileDigest $recordPath) -ne $Plan.RecordHash)) {
        Stop-Policy 22 'Installation ownership metadata changed before removal.'
    }
    $dirs = @{}
    $uninstaller = 'Uninstall mutsumi.exe'
    $files = @($Plan.Files.Keys | Where-Object { $_ -ne $uninstaller } | Sort-Object)
    # Leave the uninstaller and ownership record until the other owned files
    # are gone so a partial cleanup can be retried from the original folder.
    if ($Plan.Files.ContainsKey($uninstaller)) { $files += $uninstaller }
    foreach ($relative in $files) {
        $path = Get-OwnedPath $root $relative
        if ([IO.File]::Exists($path) -and (Get-FileDigest $path) -eq $Plan.Files[$relative]) {
            [IO.File]::Delete($path)
            Add-ParentDirectories $dirs $path $root
        }
    }
    if ($Plan.RecordHash -and [IO.File]::Exists($recordPath) -and (Get-FileDigest $recordPath) -eq $Plan.RecordHash) {
        [IO.File]::Delete((Get-OwnedPath $root $manifestName))
    }
    foreach ($path in ($dirs.Keys | Sort-Object Length -Descending)) { Remove-EmptyDirectory $path }
    Remove-EmptyDirectory $root
}

function Get-AppShortcutPlan($Context, [string] $DesktopRoot, [string[]] $DesktopLinks,
                             [string] $ProgramsRoot, [string[]] $ProgramsLinks) {
    try {
        $exe = Get-OwnedPath $Context.Target.Path 'mutsumi.exe'
        $expected = (Resolve-LocalPath $exe -AllowFile).Physical
        $shell = New-Object -ComObject WScript.Shell
    } catch { return }

    $groups = @(
        @{ Root = $DesktopRoot; Links = $DesktopLinks },
        @{ Root = $ProgramsRoot; Links = $ProgramsLinks }
    )
    foreach ($group in $groups) {
        if (!$group.Root) { continue }
        try { $root = (Resolve-LocalPath $group.Root).Physical }
        catch { continue }
        foreach ($link in $group.Links) {
            try {
                if (!$link -or [IO.Path]::GetExtension($link) -ine '.lnk') { continue }
                $resolved = Resolve-LocalPath $link -AllowFile
                if (!$resolved.Physical.StartsWith($root + '\', $ignoreCase) -or ![IO.File]::Exists($resolved.Path)) {
                    continue
                }
                $hash = Get-FileDigest $resolved.Path
                # Open only existing links; never execute, resolve interactively, or save them.
                $shortcut = $shell.CreateShortcut($resolved.Path)
                $target = Resolve-LocalPath $shortcut.TargetPath -AllowFile
                if (Test-EqualPath $target.Physical $expected) {
                    @{ Path = $resolved.Path; Physical = $resolved.Physical; Hash = $hash }
                }
            } catch {
                # A redirected or inaccessible profile must not block file cleanup.
                continue
            }
        }
    }
}

function Remove-InstalledCopy($Context, $Plan) {
    $shortcuts = @(Get-AppShortcutPlan $Context `
        $env:MUTSUMI_DESKTOP_DIR @($env:MUTSUMI_DESKTOP_LINK, $env:MUTSUMI_OLD_DESKTOP_LINK) `
        $env:MUTSUMI_PROGRAMS_DIR @($env:MUTSUMI_START_MENU_LINK, $env:MUTSUMI_OLD_START_MENU_LINK))
    Remove-AppFiles $Context $Plan
    foreach ($link in $shortcuts) {
        try {
            $current = Resolve-LocalPath $link.Path -AllowFile
            if ((Test-EqualPath $link.Physical $current.Physical) -and [IO.File]::Exists($current.Path) -and
                (Get-FileDigest $current.Path) -eq $link.Hash) {
                [IO.File]::Delete($current.Path)
            }
        } catch { continue }
    }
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
    $executable = Get-OwnedPath $Context.Target.Path 'mutsumi.exe'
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
            $closeRequested = $process.CloseMainWindow()
            # On quit, Electron can have closed its windows before releasing the executable.
            if ($closeRequested -or $Context.Upgrade) {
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

function Test-OwnedAppRunning($Context, [hashtable] $Files, [switch] $Close) {
    if (!(Test-OwnedFile $Context.Target.Path 'mutsumi.exe' $Files)) { return $false }
    Test-AppRunning $Context -Close:$Close
}

function Test-InstallProcesses($Context, [hashtable] $Files, $Previous, [switch] $Close) {
    $running = Test-OwnedAppRunning $Context $Files -Close:$Close
    if ($Previous -and $Previous.Context) {
        $previousRunning = Test-OwnedAppRunning $Previous.Context $Previous.Ownership.Files -Close:$Close
        $running = $running -or $previousRunning
    }
    $running
}

function Install-WithPreviousCleanup($Context, [string] $Stage, [string] $Version, [string] $Catalog) {
    $files = Assert-InstallDestination $Context $Version $Catalog
    $previous = Get-PreviousInstallPlan $Context $Version $Catalog
    if (Test-InstallProcesses $Context $files $previous) { Stop-Policy 21 'An installation is still running.' }
    Install-AppFiles $Context $Stage $Version $Catalog
    if (!$previous) { return }
    if ($previous.Warning) { return $previous.Warning }

    try {
        $current = Get-PreviousInstallPlan $Context $Version $Catalog
        if ($current.Warning) { return $current.Warning }
        if (!(Test-EqualPath $previous.Context.Target.Physical $current.Context.Target.Physical) -or
            $previous.Ownership.RecordHash -ne $current.Ownership.RecordHash) {
            Stop-Policy 22 'Previous installation ownership changed during installation.'
        }
        if (Test-OwnedAppRunning $current.Context $current.Ownership.Files) {
            Stop-Policy 21 'The previous installation is running.'
        }
        Remove-InstalledCopy $current.Context $current.Ownership
    } catch {
        # A locked or changed old installation must not invalidate the new payload.
        'Previous installation cleanup could not finish: ' + $_.Exception.Message
    }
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
        if ($Action -eq 'SelectUninstall') {
            $scope = Select-UninstallScope $env:MUTSUMI_INSTALL_PATH $env:MUTSUMI_USER_INSTALL_PATH `
                $env:MUTSUMI_MACHINE_INSTALL_PATH
            [Console]::Write($scope)
            exit 0
        }
        $catalog = [IO.Path]::Combine($PSScriptRoot, 'mutsumi-legacy-files.json')
        if ($Action -eq 'ResolveInstall') {
            $choice = Resolve-InstallDestination $env:MUTSUMI_INSTALL_PATH $env:MUTSUMI_DATA_PATH `
                $env:MUTSUMI_PREVIOUS_PATH $env:MUTSUMI_OTHER_PATH $env:MUTSUMI_PREVIOUS_VERSION $catalog
            [Console]::Write($choice)
            exit 0
        }
        $uninstall = $Action -eq 'Uninstall' -or ($Action -in 'Check', 'Close' -and $env:MUTSUMI_UNINSTALL -eq '1')
        $upgrade = !$uninstall -and $env:MUTSUMI_UPGRADE -eq '1'
        $context = Get-InstallContext $env:MUTSUMI_INSTALL_PATH $env:MUTSUMI_DATA_PATH `
            $env:MUTSUMI_PREVIOUS_PATH $env:MUTSUMI_OTHER_PATH $upgrade
        $version = $env:MUTSUMI_PREVIOUS_VERSION
        switch ($Action) {
            Validate {
                $null = Assert-InstallDestination $context $version $catalog
                $null = Get-PreviousInstallPlan $context $version $catalog
            }
            { $_ -in 'Check', 'Close' } {
                $close = $Action -eq 'Close'
                if ($uninstall) {
                    $plan = Get-UninstallPlan $context $version $catalog
                    if (Test-OwnedAppRunning $context $plan.Files -Close:$close) { exit 21 }
                } else {
                    $files = Assert-InstallDestination $context $version $catalog
                    $previous = Get-PreviousInstallPlan $context $version $catalog
                    if (Test-InstallProcesses $context $files $previous -Close:$close) { exit 21 }
                }
            }
            Install {
                $warning = Install-WithPreviousCleanup $context $env:MUTSUMI_STAGE_PATH $version $catalog
                if ($warning) { [Console]::Write($warning) }
            }
            Uninstall {
                $plan = Get-UninstallPlan $context $version $catalog
                if (Test-OwnedAppRunning $context $plan.Files) { exit 21 }
                if ($context.Registered -and $env:MUTSUMI_REMOVE_DATA -eq '1' -and
                    $env:MUTSUMI_INSTALL_MODE -eq 'CurrentUser') {
                    $running = [Diagnostics.Process]::GetProcessesByName('mutsumi')
                    try {
                        if ($running.Length) { Stop-Policy 21 'Another instance may be using the shared data.' }
                    } finally {
                        foreach ($process in $running) { $process.Dispose() }
                    }
                    Remove-MutsumiData $context.Data.Path
                }
                Remove-InstalledCopy $context $plan
                if ($context.Registered) { [Console]::Write('registered') }
                else { [Console]::Write('unregistered') }
            }
        }
        exit 0
    } catch {
        [Console]::Error.WriteLine($_.Exception.Message)
        if ($_.Exception.Data.Contains('PolicyCode')) { exit $_.Exception.Data['PolicyCode'] }
        exit 23
    }
}
