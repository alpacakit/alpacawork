; The app asks before it is removed and takes the server it installed with it (electron/uninstall.js). Installers that
; replace the app, and the app itself once it has asked, pass /KEEP_APP_DATA or --updated: only the files change then.

!macro customInstall
  ; /S keeps the standard confirmation away, and --ask has the app ask instead. QuietUninstallString stays as it is.
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString '"$INSTDIR\${UNINSTALL_FILENAME}" /currentuser /S --ask'
!macroend

!macro customUnInit
  Var /GLOBAL askApp ; "--uninstall": ask the person. "--uninstall --quiet": nobody is there. Empty: remove the files only.
  StrCpy $askApp "--uninstall"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/S" $R1
  ${IfNot} ${Errors}
    ${GetOptions} $R0 "--ask" $R1
    ${If} ${Errors}
      StrCpy $askApp "--uninstall --quiet"
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/KEEP_APP_DATA" $R1
  ${IfNot} ${Errors}
  ${OrIf} ${isUpdated}
    StrCpy $askApp ""
  ${EndIf}

  ${If} $askApp != ""
    StrCpy $R1 1
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" $askApp' $R1
    ClearErrors
    ${If} $R1 == 20
      SetErrorLevel 1
      Quit
    ${ElseIf} $R1 != 10
      ${If} $askApp == "--uninstall --quiet"
        SetErrorLevel 2
        Quit
      ${EndIf}
      ; The app could not ask, and a person must still be able to remove it.
      IntOp $R2 $LANGUAGE & 0x3FF
      ${If} $R2 == 0x11
        StrCpy $R1 "alpacawork の画面を開けませんでした。アプリだけを削除しますか？バックグラウンドで動くプログラムは、この PC に残ります。"
      ${ElseIf} $R2 == 0x04
        StrCpy $R1 "无法打开 alpacawork 的窗口。要只删除应用吗？alpacawork 的后台程序会保留在这台电脑上。"
      ${ElseIf} $R2 == 0x0A
        StrCpy $R1 "No se pudo abrir alpacawork. ¿Eliminar solo la aplicación? El programa en segundo plano de alpacawork se conservará en este PC."
      ${ElseIf} $R2 == 0x16
        StrCpy $R1 "Não foi possível abrir o alpacawork. Remover só o aplicativo? O programa em segundo plano do alpacawork será mantido neste PC."
      ${Else}
        StrCpy $R1 "alpacawork couldn't be opened. Remove only the app? alpacawork's background program stays on this PC."
      ${EndIf}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$R1" IDOK +3
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ; RMDir leaves a file that is still in use, and nothing says so. The app that just answered may still be closing.
  ${IfNot} ${isUpdated}
    SetOutPath $TEMP
    StrCpy $R0 0
    ${Do}
      RMDir /r $INSTDIR
      ${IfNot} ${FileExists} "$INSTDIR\*.*"
        ${ExitDo}
      ${EndIf}
      Sleep 500
      IntOp $R0 $R0 + 1
    ${LoopUntil} $R0 >= 30
    ClearErrors
  ${EndIf}
!macroend
