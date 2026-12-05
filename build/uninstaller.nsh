; Keep the standard assisted pages, but replace the stock recursive removals.
Function un.MutsumiReadOuterContext
  StrCpy $R7 $MutsumiUninstallPath
  ReadRegStr $R6 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  !insertmacro MutsumiResolveDataDir
  StrCpy $R5 $MutsumiDataPath
FunctionEnd

Function un.onInit
  ; NSIS gives the temporary uninstaller the directory of the original EXE.
  ; Never let the assisted scope page replace it with a live registration.
  StrCpy $MutsumiUninstallPath $INSTDIR
  !insertmacro check64BitAndSetRegView
  StrCpy $MutsumiRemoveData 0
  StrCpy $hasPerUserInstallation 0
  StrCpy $hasPerMachineInstallation 0
  SetOutPath $TEMP

  ${If} ${UAC_IsInnerInstance}
    ${IfNot} ${UAC_IsAdmin}
      SetErrorLevel 0x666666
      Quit
    ${EndIf}
    ; Elevation can use another account. Keep the user's original target and data context.
    StrCpy $R7 ""
    !insertmacro UAC_AsUser_Call Function un.MutsumiReadOuterContext ${UAC_SYNCREGISTERS}
    ${If} $R7 == ""
      StrCpy $MutsumiStatus 23
      StrCpy $MutsumiDetails "Could not recover the original uninstall directory after elevation."
      !insertmacro MutsumiFail
    ${EndIf}
    StrCpy $MutsumiUninstallPath $R7
    StrCpy $MutsumiOuterUserPath $R6
    StrCpy $MutsumiOuterDataPath $R5
    StrCpy $installMode "all"
    SetShellVarContext all
    Return
  ${EndIf}

  !insertmacro MutsumiExtractPolicy
  ReadRegStr $perUserInstallationFolder HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $perMachineInstallationFolder HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  !insertmacro MutsumiEnvironment INSTALL_PATH "$MutsumiUninstallPath"
  !insertmacro MutsumiEnvironment USER_INSTALL_PATH "$perUserInstallationFolder"
  !insertmacro MutsumiEnvironment MACHINE_INSTALL_PATH "$perMachineInstallationFolder"
  !insertmacro MutsumiExecPolicy SelectUninstall
  ${If} $MutsumiStatus != 0
    !insertmacro MutsumiFail
  ${EndIf}
  StrCpy $MutsumiUninstallScope $MutsumiDetails
  StrCpy $installMode "CurrentUser"
  ${If} $MutsumiUninstallScope == "all"
    StrCpy $hasPerMachineInstallation 1
    StrCpy $installMode "all"
  ${ElseIf} $MutsumiUninstallScope == "CurrentUser"
    StrCpy $hasPerUserInstallation 1
  ${ElseIf} $MutsumiUninstallScope != "unregistered"
    StrCpy $MutsumiStatus 23
    StrCpy $MutsumiDetails "Unexpected uninstall scope: $MutsumiUninstallScope"
    !insertmacro MutsumiFail
  ${EndIf}

  ${If} ${isForAllUsers}
    ${If} ${isForCurrentUser}
    ${OrIf} $hasPerUserInstallation == 1
      StrCpy $MutsumiStatus 20
      StrCpy $MutsumiDetails "The requested uninstall scope does not match this installation."
      !insertmacro MutsumiFail
    ${EndIf}
    StrCpy $installMode "all"
  ${ElseIf} ${isForCurrentUser}
  ${AndIf} $hasPerMachineInstallation == 1
    StrCpy $MutsumiStatus 20
    StrCpy $MutsumiDetails "The requested uninstall scope does not match this installation."
    !insertmacro MutsumiFail
  ${EndIf}

  ${If} $installMode == "all"
    SetShellVarContext all
    ${If} ${Silent}
    ${AndIfNot} ${UAC_IsAdmin}
      !insertmacro UAC_RunElevated
      ${If} $0 == 0
      ${AndIf} $1 == 1
        SetErrorLevel $2
      ${ElseIf} $0 == 1223
        SetErrorLevel 1223
      ${Else}
        StrCpy $MutsumiStatus 23
        StrCpy $MutsumiDetails "Could not elevate the all-users uninstaller."
        !insertmacro MutsumiFail
      ${EndIf}
      Quit
    ${EndIf}
  ${Else}
    SetShellVarContext current
  ${EndIf}
FunctionEnd

Section "un.Uninstall"
  SectionIn RO
  SetDetailsPrint both
  SetOutPath $TEMP
  StrCpy $INSTDIR $MutsumiUninstallPath
  !insertmacro customCheckAppRunning
  ; Always keep every account's data for a machine-wide or unregistered copy.
  ${If} $installMode == "all"
  ${OrIf} $MutsumiUninstallScope == "unregistered"
  ${OrIf} ${Silent}
  ${OrIf} ${isUpdated}
    StrCpy $MutsumiRemoveData 0
  ${EndIf}
  !insertmacro setLinkVars
  !insertmacro MutsumiExposeShortcuts
  !insertmacro MutsumiRunPolicy Uninstall
  ${If} $MutsumiStatus != 0
    !insertmacro MutsumiFail
  ${EndIf}

  ${If} $MutsumiDetails == "registered"
    ; The policy matched the physical path before removal. Do not use a value
    ; changed while it ran as permission to delete a different installation.
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $0 == $MutsumiPreviousPath
      DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
      !ifdef UNINSTALL_REGISTRY_KEY_2
        DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}"
      !endif
      DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"
      ${If} $installMode == "all"
        ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${Else}
        ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${EndIf}
      ${If} $0 == ""
      ${AndIf} $MutsumiOtherPath == ""
        WinShell::UninstAppUserModelId "${APP_ID}"
      ${EndIf}
    ${EndIf}
  ${EndIf}
SectionEnd

Function un.MutsumiRefreshShell
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
FunctionEnd
