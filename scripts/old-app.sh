# 예전 설치가 남긴 앱을 치운다. install.sh와 uninstall.sh가 source해 remove_old_app을 부른다.
# 부르는 쪽의 DRY와 run()을 쓴다. 있는 것만 치우고, 치운 것을 한 줄씩 알린다.

OLD_APP="$HOME/Applications/koguma.app"
OLD_APP_PROFILE="$HOME/Library/Application Support/koguma-app"

# 실행 파일이 "$OLD_APP/$1"로 시작하는 process의 id. 이름만 같은 다른 앱은 건드리지 않는다.
old_app_pids() {
  ps -axo pid=,comm= | awk -v p="$OLD_APP/${1:-}" '{ id = $1; sub(/^ *[0-9]+ /, ""); if (index($0, p) == 1) print id }'
}

# 폴더를 지우고 알린다. 지우지 못하면 알리기만 하고 다음 단계로 넘어간다.
remove_dir() {
  if [ "$DRY" = 1 ]; then
    run rm -rf "$1"
  elif rm -rf "$1"; then
    echo "  지웠습니다: $1"
  else
    echo "  지우지 못했습니다: $1. 직접 지우십시오."
  fi
}

remove_old_app() {
  local found=0 pids n
  pids="$(old_app_pids Contents/MacOS/ | tr '\n' ' ')"
  if [ -n "$pids" ]; then
    found=1
    run kill $pids || true
    if [ "$DRY" != 1 ]; then
      for _ in $(seq 50); do [ -z "$(old_app_pids)" ] && break; sleep 0.1; done
      if [ -n "$(old_app_pids)" ]; then
        echo "  앱이 끝나지 않아 아무것도 지우지 않았습니다. 앱을 끝낸 뒤 다시 실행하십시오: $OLD_APP"
        return 0
      fi
      echo "  끝냈습니다: 실행 중이던 앱(pid ${pids% })"
    fi
  fi
  if [ -d "$OLD_APP" ]; then
    found=1
    # 예전 install.sh --login-item이 넣은 로그인 항목
    if [ "$DRY" = 1 ]; then
      run osascript -e 'tell application "System Events" to delete (every login item whose name is "koguma")'
    else
      n="$(osascript -e 'tell application "System Events"' \
        -e 'set n to count (every login item whose name is "koguma")' \
        -e 'if n > 0 then delete (every login item whose name is "koguma")' \
        -e 'return n' -e 'end tell' 2>/dev/null || echo 0)"
      [ "$n" = 0 ] || echo "  지웠습니다: 로그인 항목 koguma"
    fi
    remove_dir "$OLD_APP"
  fi
  if [ -d "$OLD_APP_PROFILE" ]; then
    found=1
    remove_dir "$OLD_APP_PROFILE"
  fi
  [ "$found" = 1 ] || echo "  없음"
}
