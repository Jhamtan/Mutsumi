; This replaces electron-builder's installation section in both assisted and
; elevated runs. Never execute an old uninstaller: versions before ownership
; tracking can remove shared files or terminate a neighbouring setup executable.
!include "${MUTSUMI_VENDOR_NSIS}\include\installer.nsh"

!insertmacro MutsumiPinUpgrade
${IfNot} ${isUpdated}
  ${If} $MutsumiResolvedPath == ""
    ; Silent setup has no directory or tasks page.
    Call MutsumiUseDefaultMachineDirectory
    Call MutsumiResolveInstallTarget
    ${If} $MutsumiStatus != 0
      !insertmacro MutsumiFail
    ${EndIf}
  ${EndIf}
  StrCpy $INSTDIR $MutsumiResolvedPath
${EndIf}
; Recheck the chosen path before any payload is written, without appending again.
!insertmacro MutsumiRunPolicy Validate
${If} $MutsumiStatus != 0
  !insertmacro MutsumiFail
${EndIf}
!insertmacro customCheckAppRunning

StrCpy $MutsumiTargetPath $INSTDIR
StrCpy $MutsumiStagePath "$PLUGINSDIR\mutsumi-payload"
StrCpy $INSTDIR $MutsumiStagePath
SetOutPath $MutsumiStagePath
!insertmacro extractEmbeddedAppPackage
!ifdef UNINSTALLER_ICON
  File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
!endif
File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
StrCpy $INSTDIR $MutsumiTargetPath
SetOutPath $TEMP

!insertmacro setLinkVars
!insertmacro MutsumiExposeShortcuts
!insertmacro MutsumiRunPolicy Install
${If} $MutsumiStatus != 0
  !insertmacro MutsumiFail
${EndIf}
${If} $MutsumiDetails != ""
  DetailPrint "$MutsumiDetails"
${EndIf}

StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
Var /GLOBAL keepShortcuts
StrCpy $keepShortcuts "false"
${If} ${isUpdated}
  ReadRegStr $keepShortcuts SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" KeepShortcuts
${EndIf}
!insertmacro registryAddInstallInfo
!insertmacro addStartMenuLink $keepShortcuts
${If} $MutsumiDesktopShortcut == ${BST_CHECKED}
  !insertmacro addDesktopLink $keepShortcuts
${Else}
  WinShell::UninstShortcut "$newDesktopLink"
  Delete "$newDesktopLink"
${EndIf}

; Keep electron-updater's cache of the last installer for differential downloads.
!insertmacro MutsumiCacheInstaller

${If} ${FileExists} "$newStartMenuLink"
  StrCpy $launchLink $newStartMenuLink
${Else}
  StrCpy $launchLink $appExe
${EndIf}
${If} ${isUpdated}
${AndIf} ${isForceRun}
  Call MutsumiRestartAfterUpdate
  ${If} $MutsumiRestarted == 1
    SetAutoClose true
  ${EndIf}
${ElseIf} ${isForceRun}
${AndIf} ${Silent}
  HideWindow
  !insertmacro StartApp
${EndIf}
