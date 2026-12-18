// 화면이 자료를 읽는 경계. 화면은 이 interface로만 읽는다.
// 실제 연결(같은 process에서 view op를 부름)은 CLI 쪽이 넣는다. 여기에는 fixture로 도는 구현만 둔다.
import { readFileSync, statSync } from 'node:fs';
import type { View } from './view.ts';

export interface Source {
  /** 바뀌었는지 보는 값. 싸야 한다(400ms마다 부른다). 읽지 못하면 throw. */
  rev(): number;
  /** 화면용 JSON 전체. 읽지 못하면 throw. */
  view(): View;
}

/** 바뀌지 않는 한 장. */
export function staticSource(view: View): Source {
  return { rev: () => view.rev, view: () => view };
}

/**
 * JSON 파일 하나를 읽는다. 파일의 mtime이나 크기가 바뀌면 rev가 하나 오른다.
 * 파일이 없거나 JSON이 깨졌으면 throw(화면은 마지막 내용을 두고 "닿지 못함"을 보인다).
 */
export function fileSource(path: string): Source {
  let seen = '';
  let n = 0;
  return {
    rev() {
      const st = statSync(path);
      const sig = `${st.mtimeMs}:${st.size}`;
      if (sig !== seen) { seen = sig; n++; }
      return n;
    },
    view() {
      return JSON.parse(readFileSync(path, 'utf8')) as View;
    },
  };
}
