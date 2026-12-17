#!/bin/bash
# koguma 제거: 로그인 항목, 메뉴 막대 앱, Claude Code plugin과 marketplace, CLI link.
# 보드의 데이터(KOGUMA_HOME)는 지우지 않는다. 지우려면 마지막에 출력되는 폴더를 직접 지운다.
# 사용: scripts/uninstall.sh [--dry-run]
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DRY=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,4p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "모르는 옵션입니다: $a" >&2; exit 2 ;;
  esac
done

LINK="$HOME/.local/bin/koguma"
APP_DEST="$HOME/Applications/koguma.app"

run() {
  if [ "$DRY" = 1 ]; then printf '  + %s\n' "$*"; else "$@" || true; fi
}
step() { printf '\n%s\n' "$*"; }

[ "$DRY" = 1 ] && echo "(--dry-run: 아무것도 바꾸지 않고 할 일만 보입니다)"

step "1. 로그인 항목과 메뉴 막대 앱"
run osascript -e 'tell application "System Events" to delete (every login item whose name is "koguma")'
run osascript -e 'if application "koguma" is running then tell application "koguma" to quit'
if [ -d "$APP_DEST" ]; then run rm -rf "$APP_DEST"; else echo "  $APP_DEST 없음"; fi

step "2. Claude Code plugin과 marketplace"
if claude plugin list --json 2>/dev/null | grep -q '"id": "koguma@koguma"'; then
  run claude plugin uninstall koguma@koguma --scope user
else
  echo "  koguma@koguma 없음"
fi
if claude plugin marketplace list --json 2>/dev/null | grep -q '"name": "koguma"'; then
  run claude plugin marketplace remove koguma
else
  echo "  marketplace koguma 없음"
fi

step "3. CLI link: $LINK"
# 이 repo를 가리키는 link일 때만 지운다
if [ -L "$LINK" ] && [ "$(readlink "$LINK")" = "$REPO/bin/koguma.js" ]; then
  run rm "$LINK"
elif [ -e "$LINK" ] || [ -L "$LINK" ]; then
  echo "  이 repo의 link가 아니어서 두었습니다"
else
  echo "  없음"
fi

step "데이터는 그대로 두었습니다: ${KOGUMA_HOME:-$HOME/Library/Application Support/koguma}"
echo "  (board.db 원본, local.db 이 머신의 세션 경로, hook.log). 필요 없으면 이 폴더를 지우십시오."
