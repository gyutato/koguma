// 화면이 자료를 읽는 경계. 화면은 이 interface로만 읽는다.
// 실제 연결(저장소 층의 call('view'))은 CLI의 board 분기가 넣는다. 여기에는 fixture로 도는 구현만 둔다.
// 저장소 층의 call()이 async라 둘 다 Promise다(원본을 VM으로 옮겨도 화면은 그대로다).
import { readFileSync, statSync } from 'node:fs';
import type { View } from './view.ts';

export interface Source {
  /** 바뀌었는지 보는 값. 싸야 한다(400ms마다 부른다). 읽지 못하면 reject. */
  rev(): Promise<number>;
  /** 화면용 JSON 전체. 읽지 못하면 reject. */
  view(): Promise<View>;
}

/** 바뀌지 않는 한 장. */
export function staticSource(view: View): Source {
  return { rev: async () => view.rev, view: async () => view };
}

/**
 * JSON 파일 하나를 읽는다. 파일의 mtime이나 크기가 바뀌면 rev가 하나 오른다.
 * 파일이 없거나 JSON이 깨졌으면 reject(화면은 마지막 내용을 두고 "닿지 못함"을 보인다).
 */
export function fileSource(path: string): Source {
  let seen = '';
  let n = 0;
  return {
    async rev() {
      const st = statSync(path);
      const sig = `${st.mtimeMs}:${st.size}`;
      if (sig !== seen) { seen = sig; n++; }
      return n;
    },
    async view() {
      return JSON.parse(readFileSync(path, 'utf8')) as View;
    },
  };
}
