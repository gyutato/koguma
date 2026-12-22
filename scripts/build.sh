#!/bin/sh
# TypeScript를 build한다. 사용: scripts/build.sh <출력 폴더>
# npm run build(개발과 테스트)는 build/에, install.sh는 설치본이 될 새 폴더에 내보낸다.
# 출력 폴더는 repo 맨 위에 둔다. 코드가 출력 폴더 바깥의 plugin/rules를 상대 경로로 찾기 때문이다(src/hook/render.ts).
set -eu
REPO="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:?출력 폴더를 주십시오}"
cd "$REPO"
rm -rf "$OUT"
node_modules/.bin/tsc -p . --outDir "$OUT"
cp src/schema.sql "$OUT/src/schema.sql"
mkdir -p "$OUT/spec"
cp -R spec/koguma.yaml spec/scenarios "$OUT/spec/"
chmod +x "$OUT/bin/koguma.js"
