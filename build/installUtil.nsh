; Deliberately omit the stock uninstallOldVersion functions. The installer never
; executes earlier uninstallers, and already stages and replaces owned files itself.
!macro MutsumiCacheInstaller
  SetShellVarContext current
  Push $0
  ${StdUtils.GetParentPath} $0 "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  CreateDirectory "$0"
  CopyFiles /SILENT "$EXEPATH" "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  Pop $0
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
!macroend
