#!/bin/bash
# koguma 설치: build, CLI link, 저장소, Claude Code plugin(user scope). 예전 설치가 남긴 앱이 있으면 치운다.
# 사용: scripts/install.sh [--dry-run]
#   --dry-run     바꾸지 않고 무엇을 할지만 출력한다(npm ci와 build도 하지 않는다).
# 여러 번 돌려도 된다. 새 설치본을 옆 폴더에 다 만들고 시험한 뒤 dist를 한 번에 바꿔 끼운다.
# 그 전에 실패하면(build 오류, network 없음 등) 있던 설치본과 link는 그대로 남는다.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DRY=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "모르는 옵션입니다: $a" >&2; exit 2 ;;
  esac
done

BIN_DIR="$HOME/.local/bin"
LINK="$BIN_DIR/koguma"
# 설치본. repo 맨 위의 .dist-* 중 하나를 가리키는 symlink다. 개발과 테스트의 build(build/)는 이것을 건드리지 않는다.
# 설치본 폴더를 repo 맨 위에 두는 것은 코드가 plugin/rules를 상대 경로로 찾기 때문이다(src/hook/render.ts).
DIST="$REPO/dist"
ENTRY="$DIST/bin/koguma.js"
NEW=".dist-$(date +%Y%m%d%H%M%S)-$$"
STAGE="$REPO/$NEW"
TMP=""

run() {
  if [ "$DRY" = 1 ]; then printf '  + %s\n' "$*"; else "$@"; fi
}
step() { printf '\n%s\n' "$*"; }
# rename(2)로 symlink를 바꾼다. 같은 이름이 비는 순간이 없어, 그 사이에 hook이 koguma를 찾지 못하는 일이 없다.
# (mv는 symlink가 가리키는 폴더 안으로 옮길 수 있어 쓰지 않는다)
swap() { node -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$1" "$2"; }

# 끝날 때: 바꿔 끼우지 못한 새 설치본과 임시 폴더를 지운다.
finish() {
  local rc=$?
  [ -z "$TMP" ] || rm -rf "$TMP"
  [ "$rc" = 0 ] && return
  if [ "$(readlink "$DIST" 2>/dev/null || true)" != "$NEW" ]; then
    rm -rf "$STAGE"
    echo "설치를 멈췄습니다. 있던 설치본과 link는 바꾸지 않았습니다." >&2
  else
    echo "설치본은 바꾸었으나 그 뒤 단계에서 멈췄습니다. 원인을 고친 뒤 다시 실행하십시오." >&2
  fi
}

if [ "$DRY" = 1 ]; then
  echo "(--dry-run: 아무것도 바꾸지 않고 할 일만 보입니다)"
else
  trap finish EXIT
fi
cd "$REPO"

step "1. 필요한 것 확인"
command -v node >/dev/null || { echo "node가 없습니다. Node 24 이상을 설치한 뒤 다시 실행하십시오." >&2; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 24 ] || { echo "Node $NODE_MAJOR은(는) 너무 오래되었습니다(node:sqlite에 24 이상 필요)." >&2; exit 1; }
command -v npm >/dev/null || { echo "npm이 없습니다. Node와 함께 설치되는 npm이 필요합니다." >&2; exit 1; }
command -v claude >/dev/null || { echo "claude(Claude Code)가 없습니다." >&2; exit 1; }
echo "  node $(node -v), npm $(npm -v), $(claude --version)"

step "2. build: 새 설치본을 $NEW 에 만듭니다(있던 설치본은 그대로 둡니다)"
run npm ci --no-audit --no-fund
run "$REPO/scripts/build.sh" "$STAGE"
# 설치본은 실행에 필요한 package를 자기 안에 둔다. repo의 node_modules를 다시 깔거나 바꿔도 설치본은 그대로다.
run cp package.json package-lock.json "$STAGE/"
run npm ci --prefix "$STAGE" --omit=dev --prefer-offline --no-audit --no-fund

step "3. 새 설치본 시험: 임시 저장소로 koguma count와 koguma board --once"
if [ "$DRY" = 1 ]; then
  printf '  + %s\n' "KOGUMA_HOME=<임시 폴더> $STAGE/bin/koguma.js count" \
    "KOGUMA_HOME=<임시 폴더> $STAGE/bin/koguma.js board --once --theme dark"
else
  TMP="$(mktemp -d)"
  KOGUMA_HOME="$TMP" "$STAGE/bin/koguma.js" count </dev/null >/dev/null
  KOGUMA_HOME="$TMP" "$STAGE/bin/koguma.js" board --once --theme dark --cols 80 --rows 24 </dev/null >/dev/null
  echo "  돌았습니다"
fi

step "4. 설치본 바꿔 끼우기: $DIST -> $NEW"
PREV=""
if [ -L "$DIST" ]; then
  PREV="$(readlink "$DIST")"
  PREV="${PREV##*/}"
  echo "  지금: dist -> $PREV (되돌릴 때 쓰도록 남겨 둡니다)"
elif [ -e "$DIST" ]; then
  # 예전 npm run build가 만든 진짜 폴더. symlink로 한 번에 바꿀 수 없어 옆으로 옮긴 뒤 바꾼다(이 한 번만 잠깐 빈다).
  PREV=".dist-legacy-$$"
  echo "  지금: dist는 폴더입니다. $PREV 로 옮겨 남겨 둡니다"
  run swap "$DIST" "$REPO/$PREV"
fi
run ln -sfn "$NEW" "$REPO/.dist-swap-$$"
run swap "$REPO/.dist-swap-$$" "$DIST"
# 이번 것과 바로 앞의 것만 남긴다. 앞의 것은 바꿔 끼우던 순간에 돌던 hook이 끝까지 읽고, 되돌릴 때도 쓴다.
for d in "$REPO"/.dist-*; do
  [ -e "$d" ] || [ -L "$d" ] || continue
  case "${d##*/}" in
    "$NEW"|"$PREV") ;;
    *) run rm -rf "$d" ;;
  esac
done

step "5. CLI: $LINK -> $ENTRY"
if [ "$(readlink "$LINK" 2>/dev/null || true)" = "$ENTRY" ]; then
  echo "  이미 그렇게 되어 있습니다"
else
  if [ -L "$LINK" ]; then echo "  지금: $LINK -> $(readlink "$LINK")"; fi
  run mkdir -p "$BIN_DIR"
  run ln -sfn "$ENTRY" "$BIN_DIR/.koguma-new-$$"
  run swap "$BIN_DIR/.koguma-new-$$" "$LINK"
fi
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "  주의: $BIN_DIR가 PATH에 없습니다. shell 설정에 PATH를 더해야 세션의 agent가 koguma를 부를 수 있습니다." ;;
esac

step "6. 저장소: ${KOGUMA_HOME:-$HOME/Library/Application Support/koguma} (이미 있으면 그대로 둡니다)"
run "$ENTRY" init

step "7. Claude Code plugin(user scope): 이 repo의 plugin/ 폴더를 로컬 marketplace로 등록하고 koguma@koguma를 설치"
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

step "8. 예전 설치가 남긴 앱 치우기"
. "$REPO/scripts/old-app.sh"
remove_old_app

step "다음 할 일"
echo "  - 이미 열려 있는 Claude Code 세션은 다시 열어야 hook이 걸립니다."
echo "  - 새 세션에서 /koguma:sort 를 입력해 처음 채우기를 합니다."
echo "  - koguma board 로 보드를 봅니다(terminal 전체 화면, 읽기 전용, q로 나갑니다)."
echo "  - permission mode가 default라면 /permissions 에서 Bash(koguma *)를 허용해야 세션이 묻지 않고 보드에 적습니다."
