#!/usr/bin/env node
// 개발용 가짜 koguma. KOGUMA_BIN에 이 파일을 두면 앱이 진짜 CLI 대신 이것을 부른다.
//   view   KOGUMA_FIXTURE(이름 또는 .json 경로)의 화면용 JSON을 낸다. 시각은 generated_at이 지금이 되게 옮긴다.
//   watch  그 파일이 바뀔 때마다 {"rev":N} 한 줄. 시작할 때 한 줄을 먼저 낸다.
// 파일이 없거나 JSON이 깨졌으면 진짜 CLI처럼 {"error":...}와 exit code 1로 답한다(닿지 못함 확인용).
const fs = require('node:fs');
const path = require('node:path');

const name = process.env.KOGUMA_FIXTURE || 'normal';
const file = name.endsWith('.json') ? path.resolve(name) : path.join(__dirname, `${name}.json`);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function shift(value, ms) {
  if (typeof value === 'string' && ISO.test(value)) return new Date(Date.parse(value) + ms).toISOString();
  if (Array.isArray(value)) return value.map((v) => shift(v, ms));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shift(v, ms)]));
  return value;
}

const cmd = process.argv[2];
if (cmd === 'view') {
  try {
    const view = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 분 단위로 옮겨 같은 분 안에서는 같은 내용이 나오게 한다(진짜 CLI처럼 바뀐 것이 없으면 같은 JSON)
    const minute = Math.floor(Date.now() / 60000) * 60000;
    console.log(JSON.stringify(shift(view, minute - Date.parse(view.generated_at))));
  } catch (e) {
    console.log(JSON.stringify({ error: { code: 'internal', message: `fixture를 읽지 못했습니다: ${e.message}` } }));
    process.exit(1);
  }
} else if (cmd === 'watch') {
  let rev = 0;
  const line = () => process.stdout.write(JSON.stringify({ rev: rev++ }) + '\n');
  line();
  // 편집기가 파일을 바꿔치기해도 따라가도록 fs.watch 대신 mtime을 본다
  fs.watchFile(file, { interval: 300 }, line);
  process.stdout.on('error', () => process.exit(0));
} else {
  console.log(JSON.stringify({ error: { code: 'invalid', message: `가짜 koguma는 view와 watch만 압니다: ${cmd}` } }));
  process.exit(1);
}
