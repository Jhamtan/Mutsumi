; Keep the standard assisted pages, but replace the stock recursive removals.
Function un.onInit
  !insertmacro check64BitAndSetRegView
  !insertmacro initMultiUser
  StrCpy $MutsumiRemoveData 0
FunctionEnd

Section "un.Uninstall"
  SectionIn RO
  SetDetailsPrint both
  SetOutPath $TEMP
  !insertmacro customCheckAppRunning
  ; Always keep every account's data for a machine-wide install. An elevated
  ; uninstaller may be running with a different account's credentials.
  ${If} $installMode == "all"
  ${OrIf} ${Silent}
  ${OrIf} ${isUpdated}
    StrCpy $MutsumiRemoveData 0
  ${EndIf}
  !insertmacro MutsumiRunPolicy Uninstall
  ${If} $MutsumiStatus != 0
    !insertmacro MutsumiFail
  ${EndIf}

  !insertmacro setLinkVars
  WinShell::UninstAppUserModelId "${APP_ID}"
  WinShell::UninstShortcut "$oldDesktopLink"
  WinShell::UninstShortcut "$oldStartMenuLink"
  Delete "$oldDesktopLink"
  Delete "$oldStartMenuLink"
  DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
  !ifdef UNINSTALL_REGISTRY_KEY_2
    DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}"
  !endif
  DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"
SectionEnd

Function un.MutsumiRefreshShell
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
FunctionEnd
