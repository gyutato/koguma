// 명세 파일을 읽는다. 모양이 틀에 맞지 않으면 읽는 순간 실패한다.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { entries, ERROR_CODES, getOpt, isArray, isIn } from '../narrow.ts';
import type { Procedure, Spec, Step } from './engine.ts';

/** repo에서는 spec/, build한 것에서는 출력 폴더의 spec/ (scripts/build.sh가 복사한다) */
export const SPEC_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'spec', 'koguma.yaml');
const WORDS = ['let', 'sql', 'move', 'call', 'fail', 'return'] as const;
const EXTRA: Record<(typeof WORDS)[number], string[]> = {
  let: [], sql: ['enum'], move: ['from', 'to', 'where', 'set'], call: ['args', 'as'], fail: ['message'], return: [],
};

function bad(where: string, msg: string): never { throw new Error(`명세 오류 (${where}): ${msg}`); }

/** 글 하나(SQL 식, 이름, 값). YAML이 수나 참, 거짓으로 읽은 것도 적힌 글로 본다. */
function str(at: string, key: string, v: unknown): string {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  return bad(at, `${key}는 글이어야 합니다`);
}
function list(at: string, key: string, v: unknown): string[] {
  return isArray(v) ? v.map((x) => str(at, key, x)) : bad(at, `${key}는 목록이어야 합니다`);
}
function dict(at: string, key: string, v: unknown): Record<string, string> {
  if (typeof v !== 'object' || v === null || isArray(v)) return bad(at, `${key}는 {이름: 값}이어야 합니다`);
  return Object.fromEntries(entries(v).map(([k, x]) => [k, str(at, `${key}.${k}`, x)]));
}

function step(at: string, s: unknown, names: string[]): Step {
  const words = WORDS.filter((w) => getOpt(s, w) !== undefined);
  const word = words[0];
  if (words.length !== 1 || word === undefined) return bad(at, `낱말은 하나여야 합니다 (${words.join(', ') || '없음'})`);
  const allowed = ['when', word, ...EXTRA[word]];
  const out: Step = {};
  for (const [k, v] of entries(s)) {
    if (!allowed.includes(k)) bad(at, `모르는 key: ${k}`);
    switch (k) {
      case 'let': case 'set': case 'args': case 'return': out[k] = dict(at, k, v); break;
      case 'enum': case 'from': out[k] = list(at, k, v); break;
      case 'when': case 'sql': case 'move': case 'where': case 'call': case 'as': case 'message': out[k] = str(at, k, v); break;
      case 'to': out.to = v === null ? null : str(at, k, v); break;
      case 'fail': out.fail = isIn(ERROR_CODES, v) ? v : bad(at, `모르는 오류 code: ${String(v)}`); break;
    }
  }
  if (out.move !== undefined && (!/^\w+\.\w+$/.test(out.move) || out.to === undefined)) bad(at, 'move는 table.column과 to가 필요합니다');
  if (out.call !== undefined && !names.includes(out.call)) bad(at, `없는 procedure: ${out.call}`);
  return out;
}

export function validate(raw: unknown): Spec {
  const defs = entries(getOpt(raw, 'procedures') ?? {});
  const names = defs.map(([name]) => name);
  const procedures: Record<string, Procedure> = {};
  for (const [name, def] of defs) {
    const steps = getOpt(def, 'steps');
    if (!isArray(steps)) return bad(name, 'steps가 없습니다');
    procedures[name] = {
      params: list(name, 'params', getOpt(def, 'params') ?? []),
      steps: steps.map((s, i) => step(`${name} step ${i + 1}`, s, names)),
    };
  }
  return { views: dict('views', 'views', getOpt(raw, 'views') ?? {}), procedures };
}

let loaded: Spec | null = null;
export function loadSpec(file: string = SPEC_FILE): Spec {
  if (file === SPEC_FILE && loaded) return loaded;
  const spec = validate(parse(readFileSync(file, 'utf8')));
  if (file === SPEC_FILE) loaded = spec;
  return spec;
}
