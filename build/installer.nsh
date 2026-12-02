; Extra NSIS logic for the assisted (oneClick: false) Windows installer.
;
; 1. Installer: an "additional tasks" page with a desktop-shortcut checkbox and a
;    note that user data never follows the install directory.
; 2. Installer: a safe replacement for electron-builder's "close the running app"
;    check, whose path-prefix match used to kill the installer itself.
; 3. Uninstaller: keeps the progress page informative and asks whether the user
;    data should be removed (default: keep it).
;
; Everything lives inside macros because this file is parsed before MUI2.nsh is
; loaded; macro bodies are only compiled where electron-builder inserts them.
;
; The file is UTF-8 with a BOM so NSIS 3 reads the Chinese literals correctly on
; any build machine, regardless of the system code page.

!include "LogicLib.nsh"
!include "nsDialogs.nsh"

; --- Close a running Mutsumi before its files are touched --------------------
;
; electron-builder's stock check asks PowerShell (or tasklist) for every process
; whose executable path *starts with* $INSTDIR and then force-kills it. That is a
; plain string prefix with no path separator, so an installer saved as
; "D:\downloads\mutsumi-1.0.0-setup.exe" counts as living inside the existing
; "D:\downloads\mutsumi" installation: the previous version's silent uninstaller
; force-killed the running installer, which is why a second installation died
; without any dialog and the old folder was removed right afterwards.
;
; This replacement matches the executable name exactly, excludes the current
; process, and only falls back to the stock behaviour of asking the user when no
; update is in progress.
!macro customCheckAppRunning
  Push $0
  Push $1

  ; Unanchored match on the CSV row (which reads "mutsumi.exe","1234",...); the
  ; "no tasks match" INFO line never contains the executable name, so the exit
  ; code is a reliable yes/no.
  nsExec::Exec `"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /I /C:"${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  ${If} $0 == 0
    ${If} ${isUpdated}
      ; The app may still be shutting down after an update-triggered restart.
      Sleep 300
      Goto MutsumiStopApp
    ${EndIf}

    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK MutsumiStopApp
    Quit

    MutsumiStopApp:
      DetailPrint "$(appClosing)"
      System::Call 'kernel32::GetCurrentProcessId()i.r1'
      nsExec::Exec `"$SYSDIR\cmd.exe" /C taskkill /IM "${APP_EXECUTABLE_FILENAME}" /F /FI "PID ne $1" /FI "USERNAME eq %USERNAME%"`
      Pop $0
      ; Give the process a moment to release its file handles.
      Sleep 500
  ${EndIf}

  Pop $1
  Pop $0
!macroend

; The uninstaller window icon is emitted as `UninstallIcon "${MUI_UNICON}"`,
; while Explorer and "Apps & features" read the icon embedded in
; "Uninstall mutsumi.exe" plus the $INSTDIR\uninstallerIcon.ico that
; electron-builder copies from nsis.uninstallerIcon. All of them must resolve to
; the same file; without a define MUI would fall back to its stock
; modern-uninstall.ico and the uninstall dialog would no longer match the app.
!ifndef MUI_UNICON
  !ifdef UNINSTALLER_ICON
    !define MUI_UNICON "${UNINSTALLER_ICON}"
  !else
    !ifdef MUI_ICON
      !define MUI_UNICON "${MUI_ICON}"
    !endif
  !endif
!endif

; Each pass compiles this file but only inserts its own pages, and an unused Var
; is a build error, so the variables are declared per pass.
!ifndef BUILD_UNINSTALLER
  Var DesktopShortcutState
  Var DesktopShortcutCheckbox
  Var DesktopShortcutDialog
!endif

!ifdef BUILD_UNINSTALLER
  Var DeleteUserDataState
  Var DeleteUserDataCheckbox
  Var DeleteUserDataDialog
!endif

; Resolves the folder Electron actually writes to. `$APPDATA` follows the shell
; var context, which is "all" (C:\ProgramData) while a per-machine installation is
; selected, but the app always keeps its data in the *current* user's roaming
; profile, so the path has to be read with the "current" context and the previous
; one restored afterwards.
!macro MutsumiResolveDataDir OUT
  ${If} $installMode == "all"
    SetShellVarContext current
    StrCpy ${OUT} "$APPDATA\mutsumi"
    SetShellVarContext all
  ${Else}
    StrCpy ${OUT} "$APPDATA\mutsumi"
  ${EndIf}
!macroend

; --- Installer --------------------------------------------------------------

; electron-builder aborts the whole installation when the previous version's
; uninstaller exits with a non-zero code: it shows "uninstallFailed", then quits.
; The old files are already gone at that point, so the user is left with neither
; the old nor the new build (and an empty install folder). Keep going instead:
; overwriting is harmless, and a file that is genuinely locked is still reported
; by the extraction step with its own Retry/Abort dialog.
!macro customUnInstallCheck
  ClearErrors
  DetailPrint "The previous version could not be removed completely; continuing with the installation."
!macroend

!macro customUnInstallCheckCurrentUser
  ClearErrors
  DetailPrint "A previous per-user installation could not be removed completely; continuing with the installation."
!macroend

; Default keeps silent installs (/S) and updates at electron-builder's behaviour.
!macro customInit
  StrCpy $DesktopShortcutState "1"
!macroend

!macro customPageAfterChangeDir
  Page custom MutsumiShortcutPageShow MutsumiShortcutPageLeave

  Function MutsumiShortcutPageShow
    !insertmacro MutsumiResolveDataDir "$R4"

    StrCpy $R0 "Additional tasks"
    StrCpy $R1 "Select the additional tasks you would like the installer to perform, then click Next."
    StrCpy $R2 "Create a desktop shortcut"
    StrCpy $R3 "Your diaries, photos and settings stay in $R4 and are not affected by the install directory you choose."

    ; 2052 is the NSIS language id for Simplified Chinese.
    ${If} $LANGUAGE == 2052
      StrCpy $R0 "附加任务"
      StrCpy $R1 "选择安装程序要执行的附加任务，然后单击“下一步”。"
      StrCpy $R2 "创建桌面快捷方式"
      StrCpy $R3 "日记、照片与设置始终保存在 $R4，不会随安装目录变化。"
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "$R0" "$R1"

    nsDialogs::Create 1018
    Pop $DesktopShortcutDialog
    ${If} $DesktopShortcutDialog == error
      Abort
    ${EndIf}

    ${NSD_CreateCheckbox} 0 0 100% 12u "$R2"
    Pop $DesktopShortcutCheckbox
    ${NSD_SetState} $DesktopShortcutCheckbox ${BST_CHECKED}

    ${NSD_CreateLabel} 0 18u 100% 26u "$R3"

    nsDialogs::Show
  FunctionEnd

  Function MutsumiShortcutPageLeave
    ${NSD_GetState} $DesktopShortcutCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $DesktopShortcutState "1"
    ${Else}
      StrCpy $DesktopShortcutState "0"
    ${EndIf}
  FunctionEnd

!macroend

!macro customInstall
  ${If} $DesktopShortcutState == "0"
    ${If} ${FileExists} "$newDesktopLink"
      WinShell::UninstShortcut "$newDesktopLink"
      Delete "$newDesktopLink"
    ${EndIf}
  ${EndIf}
!macroend

; --- Uninstaller ------------------------------------------------------------

; Data is kept unless the user opts in on the page below, so a silent or
; unattended uninstall never destroys diaries and photos.
!macro customUnInit
  StrCpy $DeleteUserDataState "0"
!macroend

; common.nsh compiles the uninstaller with `ShowUninstDetails nevershow`, so the
; progress page used to show a bare progress bar: the uninstall section is a
; single `RMDir /r`, the bar only updates once per section, and the window closed
; again a moment later without ever printing anything. The welcome page is the
; last hook that runs before MUI_UNPAGE_INSTFILES is declared, hence the flag is
; switched back on there (it must precede the page declaration).
!macro customUnWelcomePage
  ShowUninstDetails show
  !insertmacro MUI_UNPAGE_WELCOME

  ; UninstPage (not Page) plus un.-prefixed callbacks: the BUILD_UNINSTALLER pass
  ; compiles a silent stub, and only uninstaller pages end up in the generated
  ; "Uninstall mutsumi.exe".
  UninstPage custom un.MutsumiUserDataPageShow un.MutsumiUserDataPageLeave

  Function un.MutsumiUserDataPageShow
    !insertmacro MutsumiResolveDataDir "$R4"

    StrCpy $R0 "User data"
    StrCpy $R1 "Choose what happens to the diaries, photos and settings Mutsumi stored on this computer."
    StrCpy $R2 "Also delete my diaries, photos and settings"
    StrCpy $R3 "They are kept by default in $R4 so a later reinstall finds everything again. Deleting them cannot be undone."

    ${If} $LANGUAGE == 2052
      StrCpy $R0 "用户数据"
      StrCpy $R1 "选择卸载时如何处理 Mutsumi 保存在本机的日记、照片与设置。"
      StrCpy $R2 "同时删除我的日记、照片与设置"
      StrCpy $R3 "默认保留在 $R4，重新安装后仍可继续使用；勾选后将永久删除且无法恢复。"
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "$R0" "$R1"

    nsDialogs::Create 1018
    Pop $DeleteUserDataDialog
    ${If} $DeleteUserDataDialog == error
      Abort
    ${EndIf}

    ${NSD_CreateCheckbox} 0 0 100% 12u "$R2"
    Pop $DeleteUserDataCheckbox
    ; Deliberately unchecked: removing user data is opt-in.
    ${NSD_SetState} $DeleteUserDataCheckbox ${BST_UNCHECKED}

    ${NSD_CreateLabel} 0 18u 100% 26u "$R3"

    nsDialogs::Show
  FunctionEnd

  Function un.MutsumiUserDataPageLeave
    ${NSD_GetState} $DeleteUserDataCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $DeleteUserDataState "1"
    ${Else}
      StrCpy $DeleteUserDataState "0"
    ${EndIf}
  FunctionEnd

!macroend

!macro customUnInstall
  ; "both" mirrors every Delete/RMDir line into the status text above the bar, so
  ; the page keeps reporting which file is being removed instead of looking hung.
  SetDetailsPrint both
  !insertmacro MutsumiResolveDataDir "$R4"

  ${If} $LANGUAGE == 2052
    DetailPrint "正在删除程序文件：$INSTDIR"
  ${Else}
    DetailPrint "Removing application files from $INSTDIR"
  ${EndIf}

  ${If} $DeleteUserDataState == "1"
    ${If} $LANGUAGE == 2052
      DetailPrint "正在删除用户数据：$R4"
    ${Else}
      DetailPrint "Removing user data from $R4"
    ${EndIf}
    ; Absolute path, so it does not depend on the shell var context.
    RMDir /r "$R4"
  ${Else}
    ${If} $LANGUAGE == 2052
      DetailPrint "已保留用户数据：$R4"
    ${Else}
      DetailPrint "Keeping user data in $R4"
    ${EndIf}
  ${EndIf}
!macroend

