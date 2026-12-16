!macro customInstall
  WriteRegStr HKCU "Software\Classes\learnharness" "" "URL:LearnHarness modules"
  WriteRegStr HKCU "Software\Classes\learnharness" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\learnharness\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

!macro customUnInstall
  ReadRegStr $0 HKCU "Software\Classes\learnharness\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
    DeleteRegKey HKCU "Software\Classes\learnharness"
  ${EndIf}
!macroend
