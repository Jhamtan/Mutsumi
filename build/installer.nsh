; electron-builder compiles this include before its main script. Keep its standard
; pages, elevation and two-pass uninstaller build, but replace the two sections
; that would call legacy uninstallers or recursively remove an install directory.
!define MUTSUMI_BUILD_DIR "${__FILEDIR__}"
!define MUTSUMI_VENDOR_NSIS "${MUTSUMI_BUILD_DIR}\..\node_modules\app-builder-lib\templates\nsis"
!include LogicLib.nsh
!include nsDialogs.nsh

Var MutsumiStatus
Var MutsumiDetails
Var MutsumiDataPath
Var MutsumiPreviousPath
Var MutsumiPreviousVersion
Var MutsumiOtherPath
Var MutsumiPowerShell

!ifndef BUILD_UNINSTALLER
  Var MutsumiStagePath
  Var MutsumiTargetPath
  Var MutsumiResolvedPath
  Var MutsumiUpgradePath
  Var MutsumiUpgradeScope
  Var MutsumiUserInstallPath
  Var MutsumiMachineInstallPath
  Var MutsumiRestarted
  Var MutsumiDesktopCheckbox
  Var MutsumiDesktopShortcut
!else
  Var MutsumiRemoveData
  Var MutsumiDataCheckbox
  Var MutsumiUninstallPath
  Var MutsumiUninstallScope
  Var MutsumiOuterUserPath
  Var MutsumiOuterDataPath
!endif

!ifndef MUI_UNICON
  !ifdef UNINSTALLER_ICON
    !define MUI_UNICON "${UNINSTALLER_ICON}"
  !else ifdef MUI_ICON
    !define MUI_UNICON "${MUI_ICON}"
  !endif
!endif

; These hooks are expanded only by the unsafe upstream sections. If an upstream
; template change defeats our overrides, stop the build instead of shipping them.
!macro customInstall
  !error "Mutsumi safe installSection.nsh was not selected"
!macroend

!macro customUnInstall
  !error "Mutsumi safe uninstaller.nsh was not selected"
!macroend

!macro customHeader
  !include /CHARSET=UTF8 "${MUTSUMI_BUILD_DIR}\installer-languages.nsh"
  ; The stock header has already loaded its own MultiUser.nsh by this point.
  !cd "${MUTSUMI_BUILD_DIR}"
  !ifdef BUILD_UNINSTALLER
    Function un.onUninstSuccess
      Call un.MutsumiRefreshShell
    FunctionEnd
  !endif
!macroend

!macro MutsumiResolveDataDir
  SetShellVarContext current
  StrCpy $MutsumiDataPath "$APPDATA\mutsumi"
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
!macroend

!macro MutsumiEnvironment NAME VALUE
  Push $9
  StrCpy $9 "${VALUE}"
  System::Call 'kernel32::SetEnvironmentVariableW(w "MUTSUMI_${NAME}", w r9) i'
  Pop $9
!macroend

!macro MutsumiExtractPolicy
  InitPluginsDir
  File "/oname=$PLUGINSDIR\mutsumi-policy.ps1" "${MUTSUMI_BUILD_DIR}\windows-installer-policy.ps1"
  File "/oname=$PLUGINSDIR\mutsumi-legacy-files.json" "${MUTSUMI_BUILD_DIR}\mutsumi-legacy-files.json"
!macroend

!macro MutsumiExecPolicy ACTION
  Push $8
  Push $9
  System::Call 'kernel32::GetSystemWindowsDirectoryW(w .r9, i ${NSIS_MAX_STRLEN}) i .r8'
  StrCpy $MutsumiStatus 23
  StrCpy $MutsumiDetails "Windows PowerShell could not be located in the system Windows directory."
  ${If} $8 != 0
  ${AndIf} $8 < ${NSIS_MAX_STRLEN}
    StrCpy $MutsumiPowerShell "$9\System32\WindowsPowerShell\v1.0\powershell.exe"
    ${If} ${FileExists} "$9\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
      StrCpy $MutsumiPowerShell "$9\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    ${EndIf}
    ${If} ${FileExists} "$MutsumiPowerShell"
      ; PowerShell Core's module path may hide commands on Windows PowerShell.
      ; Set a system-only path before launching the child, then restore it.
      ReadEnvStr $8 "PSModulePath"
      Push $8
      StrCpy $9 "$9\System32\WindowsPowerShell\v1.0\Modules"
      System::Call 'kernel32::SetEnvironmentVariableW(w "PSModulePath", w r9) i .r8'
      ${If} $8 != 0
        ; Only the bundled script is executable; paths enter through the environment as data.
        nsExec::ExecToStack '"$MutsumiPowerShell" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mutsumi-policy.ps1" -Action ${ACTION}'
        Pop $MutsumiStatus
        Pop $MutsumiDetails
      ${Else}
        StrCpy $MutsumiDetails "Could not restrict the Windows PowerShell module path."
      ${EndIf}
      Pop $8
      ${If} $8 == ""
        System::Call 'kernel32::SetEnvironmentVariableW(w "PSModulePath", p 0) i'
      ${Else}
        System::Call 'kernel32::SetEnvironmentVariableW(w "PSModulePath", w r8) i'
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $9
  Pop $8
!macroend

!macro MutsumiExposeShortcuts
  !insertmacro MutsumiEnvironment DESKTOP_DIR "$DESKTOP"
  !insertmacro MutsumiEnvironment PROGRAMS_DIR "$SMPROGRAMS"
  !insertmacro MutsumiEnvironment DESKTOP_LINK "$newDesktopLink"
  !insertmacro MutsumiEnvironment START_MENU_LINK "$newStartMenuLink"
  !insertmacro MutsumiEnvironment OLD_DESKTOP_LINK "$oldDesktopLink"
  !insertmacro MutsumiEnvironment OLD_START_MENU_LINK "$oldStartMenuLink"
!macroend

!macro MutsumiRunPolicy ACTION
  !insertmacro MutsumiExtractPolicy
  !insertmacro MutsumiResolveDataDir
  ReadRegStr $MutsumiPreviousPath SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $MutsumiPreviousVersion SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
  ${If} $installMode == "all"
    ReadRegStr $MutsumiOtherPath HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${Else}
    ReadRegStr $MutsumiOtherPath HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${EndIf}
  !ifdef BUILD_UNINSTALLER
    ${If} $MutsumiOuterDataPath != ""
      StrCpy $MutsumiDataPath $MutsumiOuterDataPath
      StrCpy $MutsumiOtherPath $MutsumiOuterUserPath
    ${EndIf}
  !endif
  !insertmacro MutsumiEnvironment INSTALL_PATH "$INSTDIR"
  !insertmacro MutsumiEnvironment DATA_PATH "$MutsumiDataPath"
  !insertmacro MutsumiEnvironment PREVIOUS_PATH "$MutsumiPreviousPath"
  !insertmacro MutsumiEnvironment PREVIOUS_VERSION "$MutsumiPreviousVersion"
  !insertmacro MutsumiEnvironment OTHER_PATH "$MutsumiOtherPath"
  !ifdef BUILD_UNINSTALLER
    !insertmacro MutsumiEnvironment UNINSTALL "1"
    !insertmacro MutsumiEnvironment UPGRADE "0"
    !insertmacro MutsumiEnvironment INSTALL_MODE "$installMode"
    !insertmacro MutsumiEnvironment REMOVE_DATA "$MutsumiRemoveData"
  !else
    !insertmacro MutsumiEnvironment UNINSTALL "0"
    !insertmacro MutsumiEnvironment STAGE_PATH "$MutsumiStagePath"
    ${If} ${isUpdated}
      !insertmacro MutsumiEnvironment UPGRADE "1"
    ${Else}
      !insertmacro MutsumiEnvironment UPGRADE "0"
    ${EndIf}
  !endif
  !insertmacro MutsumiExecPolicy ${ACTION}
!macroend

!macro MutsumiReportPolicyFailure
  DetailPrint "$MutsumiDetails"
  ${IfNot} ${Silent}
    ${If} $MutsumiStatus == 20
      !ifdef BUILD_UNINSTALLER
        MessageBox MB_OK|MB_ICONSTOP "$(MutsumiUnsafeUninstallDirectory)"
      !else
        ${If} ${isUpdated}
          MessageBox MB_OK|MB_ICONSTOP "$(MutsumiUnsafeUpgradeDirectory)"
        ${Else}
          MessageBox MB_OK|MB_ICONSTOP "$(MutsumiUnsafeDirectory)"
        ${EndIf}
      !endif
    ${ElseIf} $MutsumiStatus == 21
      MessageBox MB_OK|MB_ICONSTOP "$(MutsumiQuitFromTray)"
    ${ElseIf} $MutsumiStatus == 22
      !ifdef BUILD_UNINSTALLER
        MessageBox MB_OK|MB_ICONSTOP "$(MutsumiUnsafeUninstallDirectory)"
      !else
        ${If} ${isUpdated}
          MessageBox MB_OK|MB_ICONSTOP "$(MutsumiUpgradeFileConflict)"
        ${Else}
          MessageBox MB_OK|MB_ICONSTOP "$(MutsumiFileConflict)"
        ${EndIf}
      !endif
    ${ElseIf} $MutsumiStatus == 24
      MessageBox MB_OK|MB_ICONSTOP "$(MutsumiUpgradeRegistration)"
    ${Else}
      MessageBox MB_OK|MB_ICONSTOP "$(MutsumiOperationFailed)"
    ${EndIf}
  ${EndIf}
!macroend

!macro MutsumiFail
  !insertmacro MutsumiReportPolicyFailure
  ${If} $MutsumiStatus == 20
  ${OrIf} $MutsumiStatus == 21
  ${OrIf} $MutsumiStatus == 22
  ${OrIf} $MutsumiStatus == 24
    SetErrorLevel $MutsumiStatus
  ${Else}
    SetErrorLevel 23
  ${EndIf}
  Quit
!macroend

!macro customCheckAppRunning
  !insertmacro MutsumiRunPolicy Check
  ${If} $MutsumiStatus == 21
    ${IfNot} ${isUpdated}
    ${AndIfNot} ${Silent}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" IDOK +3
      SetErrorLevel 2
      Quit
    ${EndIf}
    !insertmacro MutsumiRunPolicy Close
  ${EndIf}
  ${If} $MutsumiStatus != 0
    !insertmacro MutsumiFail
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
  !macro MutsumiPinUpgrade
    ${If} ${isUpdated}
      ; The vendor mode/page macros can reapply the raw /D parameter after init.
      ; Only the verified registration is allowed to supply the write target.
      StrCpy $INSTDIR $MutsumiUpgradePath
      StrCpy $installMode $MutsumiUpgradeScope
      ${If} $MutsumiUpgradeScope == "all"
        SetShellVarContext all
        StrCpy $hasPerMachineInstallation 1
        StrCpy $hasPerUserInstallation 0
      ${Else}
        SetShellVarContext current
        StrCpy $hasPerMachineInstallation 0
        StrCpy $hasPerUserInstallation 1
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customInit
    StrCpy $MutsumiDesktopShortcut ${BST_CHECKED}
    ${If} ${isUpdated}
      !insertmacro MutsumiExtractPolicy
      ReadRegStr $MutsumiUserInstallPath HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ReadRegStr $MutsumiMachineInstallPath HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
      Push $8
      Push $9
      StrCpy $8 ""
      ${StdUtils.GetAllParameters} $9 "0"
      ${If} ${isForCurrentUser}
        StrCpy $8 "CurrentUser"
      ${EndIf}
      ${If} ${isForAllUsers}
        ${If} $8 != ""
          StrCpy $8 "conflict"
        ${Else}
          StrCpy $8 "all"
        ${EndIf}
      ${EndIf}
      ${If} ${UAC_IsInnerInstance}
        ${If} $8 == "CurrentUser"
          StrCpy $8 "conflict"
        ${ElseIf} $8 != "conflict"
          ; The non-elevated parent has selected HKLM already. The elevated
          ; account can have different HKCU and private UAC arguments.
          StrCpy $8 "all"
          StrCpy $9 ""
          StrCpy $MutsumiUserInstallPath ""
        ${EndIf}
      ${EndIf}
      !insertmacro MutsumiEnvironment UPGRADE_SCOPE "$8"
      !insertmacro MutsumiEnvironment UPGRADE_PARAMETERS "$9"
      Pop $9
      Pop $8
      !insertmacro MutsumiEnvironment USER_INSTALL_PATH "$MutsumiUserInstallPath"
      !insertmacro MutsumiEnvironment MACHINE_INSTALL_PATH "$MutsumiMachineInstallPath"
      !insertmacro MutsumiExecPolicy SelectUpgrade
      ${If} $MutsumiStatus != 0
        !insertmacro MutsumiFail
      ${EndIf}
      ${If} $MutsumiDetails == "all"
        StrCpy $MutsumiUpgradeScope "all"
        StrCpy $MutsumiUpgradePath $MutsumiMachineInstallPath
      ${ElseIf} $MutsumiDetails == "CurrentUser"
        StrCpy $MutsumiUpgradeScope "CurrentUser"
        StrCpy $MutsumiUpgradePath $MutsumiUserInstallPath
      ${Else}
        StrCpy $MutsumiStatus 24
        !insertmacro MutsumiFail
      ${EndIf}
      !insertmacro MutsumiPinUpgrade
      ${If} $MutsumiUpgradeScope == "all"
      ${AndIfNot} ${UAC_IsAdmin}
        ; Keep the original user's installer process for the post-update launch.
        !insertmacro UAC_RunElevated
        ${If} $0 == 0
        ${AndIf} $1 == 1
          SetErrorLevel $2
        ${ElseIf} $0 == 1223
          SetErrorLevel 1223
        ${Else}
          StrCpy $MutsumiStatus 23
          StrCpy $MutsumiDetails "Could not elevate the registered all-users installer."
          !insertmacro MutsumiFail
        ${EndIf}
        Quit
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customInstallMode
    ${If} ${isUpdated}
      ; Skip the choice page but keep its normal all-users elevation path.
      ${If} $MutsumiUpgradeScope == "all"
        StrCpy $isForceMachineInstall 1
      ${Else}
        StrCpy $isForceCurrentInstall 1
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customFinishPage
    Function MutsumiLaunchUpdated
      StrCpy $R7 "failed"
      ${IfNot} ${UAC_IsAdmin}
        ClearErrors
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --updated'
        ${IfNot} ${Errors}
          StrCpy $R7 "ok"
        ${EndIf}
      ${EndIf}
    FunctionEnd

    Function MutsumiRestartAfterUpdate
      StrCpy $R7 "failed"
      ${If} ${UAC_IsInnerInstance}
        ; Run the installed application through the unelevated UAC parent.
        !insertmacro UAC_AsUser_Call Function MutsumiLaunchUpdated ${UAC_SYNCREGISTERS}|${UAC_SYNCINSTDIR}
      ${Else}
        Call MutsumiLaunchUpdated
      ${EndIf}
      ${If} $R7 == "ok"
        StrCpy $MutsumiRestarted 1
      ${Else}
        DetailPrint "$(MutsumiRestartUnavailable)"
      ${EndIf}
    FunctionEnd

    Function MutsumiUpdateFinishPre
      ${If} $MutsumiRestarted == 1
        Abort
      ${EndIf}
    FunctionEnd

    !ifndef HIDE_RUN_AFTER_FINISH
      Function StartApp
        ${If} ${isUpdated}
          Call MutsumiRestartAfterUpdate
          ${If} $MutsumiRestarted != 1
            MessageBox MB_OK|MB_ICONINFORMATION "$(MutsumiRestartUnavailable)"
          ${EndIf}
        ${Else}
          ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
        ${EndIf}
      FunctionEnd
      !define MUI_FINISHPAGE_RUN
      !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
    !endif
    !define MUI_PAGE_CUSTOMFUNCTION_PRE MutsumiUpdateFinishPre
    !insertmacro MUI_PAGE_FINISH
  !macroend
!endif

!macro customPageAfterChangeDir
  ; Keep wizard navigation without the stock substring-based directory rewriting.
  !define MUI_PAGE_CUSTOMFUNCTION_PRE MutsumiDirectoryPre
  !insertmacro MUI_PAGE_DIRECTORY
  Page custom MutsumiTasksShow MutsumiTasksLeave

  Function MutsumiUseDefaultMachineDirectory
    ${If} $installMode == "all"
      Push $0
      ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $0 == ""
        StrCpy $0 "$PROGRAMFILES"
        !ifdef APP_64
          ${If} ${RunningX64}
            StrCpy $0 "$PROGRAMFILES64"
          ${EndIf}
        !endif
        ; Only change the casing of the vendor default, not a registry or custom path.
        ${If} $INSTDIR == "$0\${APP_FILENAME}"
          StrCpy $INSTDIR "$0\Mutsumi"
        ${EndIf}
      ${EndIf}
      Pop $0
    ${EndIf}
  FunctionEnd

  Function MutsumiResolveInstallTarget
    StrCpy $MutsumiResolvedPath ""
    !insertmacro MutsumiRunPolicy ResolveInstall
    ${If} $MutsumiStatus == 0
      ; Keep the path in Unicode NSIS variables; the policy only returns a decision.
      ${If} $MutsumiDetails == "keep"
        StrCpy $MutsumiResolvedPath "$INSTDIR"
      ${ElseIf} $MutsumiDetails == "append"
        ; ResolveInstall has already checked the child, which need not exist yet.
        StrCpy $MutsumiResolvedPath "$INSTDIR"
        StrCpy $0 "$INSTDIR" 1 -1
        ${If} $0 == "\"
          StrCpy $MutsumiResolvedPath "$INSTDIR" -1
        ${EndIf}
        StrCpy $MutsumiResolvedPath "$MutsumiResolvedPath\Mutsumi"
      ${Else}
        StrCpy $MutsumiStatus 23
        StrCpy $MutsumiDetails "Unexpected installation directory decision: $MutsumiDetails"
      ${EndIf}
    ${EndIf}
  FunctionEnd

  Function MutsumiDirectoryPre
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    Call MutsumiUseDefaultMachineDirectory
  FunctionEnd

  Function MutsumiTasksShow
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MutsumiResolveDataDir
    !insertmacro MUI_HEADER_TEXT "$(MutsumiTasksTitle)" "$(MutsumiTasksHint)"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateCheckbox} 0 0 100% 12u "$(MutsumiDesktopShortcutText)"
    Pop $MutsumiDesktopCheckbox
    ${NSD_SetState} $MutsumiDesktopCheckbox $MutsumiDesktopShortcut
    Call MutsumiResolveInstallTarget
    ${If} $MutsumiStatus == 0
      ${NSD_CreateLabel} 0 18u 100% 34u "$(MutsumiTargetDirectory)"
      Pop $0
    ${EndIf}
    ${NSD_CreateLabel} 0 55u 100% 52u "$(MutsumiDirectoryHint)"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function MutsumiTasksLeave
    ${If} $MutsumiStatus != 0
      !insertmacro MutsumiReportPolicyFailure
      Abort
    ${EndIf}
    ${NSD_GetState} $MutsumiDesktopCheckbox $MutsumiDesktopShortcut
    StrCpy $INSTDIR $MutsumiResolvedPath
  FunctionEnd
!macroend

!macro customUnWelcomePage
  ShowUninstDetails show
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.MutsumiDataShow un.MutsumiDataLeave

  Function un.MutsumiDataShow
    ${If} $MutsumiUninstallScope != "CurrentUser"
      Abort
    ${EndIf}
    !insertmacro MutsumiResolveDataDir
    !insertmacro MUI_HEADER_TEXT "$(MutsumiDataTitle)" "$(MutsumiDataHint)"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateCheckbox} 0 0 100% 12u "$(MutsumiDeleteData)"
    Pop $MutsumiDataCheckbox
    ${NSD_SetState} $MutsumiDataCheckbox ${BST_UNCHECKED}
    ${NSD_CreateLabel} 0 18u 100% 45u "$(MutsumiKeepData)"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function un.MutsumiDataLeave
    ${NSD_GetState} $MutsumiDataCheckbox $MutsumiRemoveData
  FunctionEnd
!macroend
