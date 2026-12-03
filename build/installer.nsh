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
Var MutsumiMachineRoot
Var MutsumiPowerShell

!ifndef BUILD_UNINSTALLER
  Var MutsumiStagePath
  Var MutsumiTargetPath
  Var MutsumiDesktopCheckbox
  Var MutsumiDesktopShortcut
!else
  Var MutsumiRemoveData
  Var MutsumiDataCheckbox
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

!macro MutsumiRunPolicy ACTION
  InitPluginsDir
  File "/oname=$PLUGINSDIR\mutsumi-policy.ps1" "${MUTSUMI_BUILD_DIR}\windows-installer-policy.ps1"
  File "/oname=$PLUGINSDIR\mutsumi-legacy-files.json" "${MUTSUMI_BUILD_DIR}\mutsumi-legacy-files.json"
  !insertmacro MutsumiResolveDataDir
  ReadRegStr $MutsumiPreviousPath SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $MutsumiPreviousVersion SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
  StrCpy $MutsumiMachineRoot ""
  ${If} $installMode == "all"
    StrCpy $MutsumiMachineRoot "$PROGRAMFILES"
    ${If} ${RunningX64}
      StrCpy $MutsumiMachineRoot "$PROGRAMFILES64"
    ${EndIf}
    ReadRegStr $MutsumiOtherPath HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${Else}
    ReadRegStr $MutsumiOtherPath HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${EndIf}
  !insertmacro MutsumiEnvironment INSTALL_PATH "$INSTDIR"
  !insertmacro MutsumiEnvironment DATA_PATH "$MutsumiDataPath"
  !insertmacro MutsumiEnvironment PREVIOUS_PATH "$MutsumiPreviousPath"
  !insertmacro MutsumiEnvironment PREVIOUS_VERSION "$MutsumiPreviousVersion"
  !insertmacro MutsumiEnvironment OTHER_PATH "$MutsumiOtherPath"
  !insertmacro MutsumiEnvironment MACHINE_ROOT "$MutsumiMachineRoot"
  !ifdef BUILD_UNINSTALLER
    !insertmacro MutsumiEnvironment REMOVE_DATA "$MutsumiRemoveData"
  !else
    !insertmacro MutsumiEnvironment STAGE_PATH "$MutsumiStagePath"
  !endif
  StrCpy $MutsumiPowerShell "$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $MutsumiPowerShell "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  ; The execution-policy flag is scoped to this child and does not change system policy.
  ; Only the bundled script is executed; selected paths are passed as data, never as commands.
  nsExec::ExecToStack '"$MutsumiPowerShell" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\mutsumi-policy.ps1" -Action ${ACTION}'
  Pop $MutsumiStatus
  Pop $MutsumiDetails
!macroend

!macro MutsumiFail
  DetailPrint "$MutsumiDetails"
  ${IfNot} ${Silent}
    ${If} $MutsumiStatus == 20
      MessageBox MB_OK|MB_ICONSTOP "$(MutsumiUnsafeDirectory)"
    ${ElseIf} $MutsumiStatus == 21
      MessageBox MB_OK|MB_ICONSTOP "$(MutsumiQuitFromTray)"
    ${ElseIf} $MutsumiStatus == 22
      MessageBox MB_OK|MB_ICONSTOP "$(MutsumiFileConflict)"
    ${Else}
      MessageBox MB_OK|MB_ICONSTOP "$(MutsumiOperationFailed)"
    ${EndIf}
  ${EndIf}
  SetErrorLevel 2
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

!macro customInit
  StrCpy $MutsumiDesktopShortcut ${BST_CHECKED}
!macroend

!macro customPageAfterChangeDir
  ; Keep wizard navigation without the stock substring-based directory rewriting.
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_DIRECTORY
  Page custom MutsumiTasksShow MutsumiTasksLeave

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
    ${NSD_CreateLabel} 0 18u 100% 55u "$(MutsumiDirectoryHint)"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function MutsumiTasksLeave
    ${NSD_GetState} $MutsumiDesktopCheckbox $MutsumiDesktopShortcut
    !insertmacro MutsumiRunPolicy Validate
    ${If} $MutsumiStatus != 0
      DetailPrint "$MutsumiDetails"
      MessageBox MB_OK|MB_ICONSTOP "$(MutsumiUnsafeDirectory)"
      Abort
    ${EndIf}
  FunctionEnd
!macroend

!macro customUnWelcomePage
  ShowUninstDetails show
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.MutsumiDataShow un.MutsumiDataLeave

  Function un.MutsumiDataShow
    ${If} $installMode == "all"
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
