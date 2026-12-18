#!/bin/bash
# koguma 설치: CLI link, 저장소, Claude Code plugin(user scope). 예전 설치가 남긴 앱이 있으면 치운다.
# 사용: scripts/install.sh [--dry-run]
#   --dry-run     바꾸지 않고 무엇을 할지만 출력한다.
# 여러 번 돌려도 된다. 이미 있는 것은 새것으로 바꾼다.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DRY=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "모르는 옵션입니다: $a" >&2; exit 2 ;;
  esac
done

BIN_DIR="$HOME/.local/bin"
LINK="$BIN_DIR/koguma"

run() {
  if [ "$DRY" = 1 ]; then printf '  + %s\n' "$*"; else "$@"; fi
}
step() { printf '\n%s\n' "$*"; }

[ "$DRY" = 1 ] && echo "(--dry-run: 아무것도 바꾸지 않고 할 일만 보입니다)"

step "1. 필요한 것 확인"
command -v node >/dev/null || { echo "node가 없습니다. Node 24 이상을 설치한 뒤 다시 실행하십시오." >&2; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 24 ] || { echo "Node $NODE_MAJOR은(는) 너무 오래되었습니다(node:sqlite에 24 이상 필요)." >&2; exit 1; }
command -v claude >/dev/null || { echo "claude(Claude Code)가 없습니다." >&2; exit 1; }
echo "  node $(node -v), $(claude --version)"

step "2. CLI: $LINK -> $REPO/bin/koguma.js"
run mkdir -p "$BIN_DIR"
run ln -sfn "$REPO/bin/koguma.js" "$LINK"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "  주의: $BIN_DIR가 PATH에 없습니다. shell 설정에 PATH를 더해야 세션의 agent가 koguma를 부를 수 있습니다." ;;
esac

step "3. 저장소: ${KOGUMA_HOME:-$HOME/Library/Application Support/koguma} (이미 있으면 그대로 둡니다)"
run "$REPO/bin/koguma.js" init

step "4. Claude Code plugin(user scope): 이 repo의 plugin/ 폴더를 로컬 marketplace로 등록하고 koguma@koguma를 설치"
if claude plugin marketplace list --json 2>/dev/null | grep -q '"name": "koguma"'; then
  run claude plugin marketplace update koguma
else
  run claude plugin marketplace add "$REPO/plugin" --scope user
fi
if claude plugin list --json 2>/dev/null | grep -q '"id": "koguma@koguma"'; then
  run claude plugin update koguma@koguma --scope user
else
  run claude plugin install koguma@koguma --scope user
fi

step "5. 예전 설치가 남긴 앱 치우기"
. "$REPO/scripts/old-app.sh"
remove_old_app

step "다음 할 일"
echo "  - 이미 열려 있는 Claude Code 세션은 다시 열어야 hook이 걸립니다."
echo "  - 새 세션에서 /koguma:sort 를 입력해 처음 채우기를 합니다."
echo "  - koguma board 로 보드를 봅니다(terminal 전체 화면, 읽기 전용, q로 나갑니다)."
echo "  - permission mode가 default라면 /permissions 에서 Bash(koguma *)를 허용해야 세션이 묻지 않고 보드에 적습니다."
