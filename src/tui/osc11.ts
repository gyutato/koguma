// theme `auto`: terminal에 배경색을 묻는다(OSC 11). src/tui에서 escape sequence를 직접 쓰고 읽는 곳은 여기뿐이다.
// ink가 stdin을 잡기 전에 한 번만 부른다. 답이 timeout 안에 오지 않으면 null.
import type { Rgb } from './theme.ts';

/** OSC 11 질의. 끝은 ST(ESC \)로 쓴다. */
export const OSC11_QUERY = '\u001b]11;?\u001b\\';

/** 답 `ESC ] 11 ; rgb:RRRR/GGGG/BBBB (BEL | ESC \)`에서 색을 꺼낸다. 칸마다 1~4자리 hex. */
export function parseOsc11(s: string): Rgb | null {
  const m = /\u001b\]11;rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})/i.exec(s);
  if (!m) return null;
  const scale = (h: string) => Math.round((parseInt(h, 16) / (16 ** h.length - 1)) * 255);
  return [scale(m[1]!), scale(m[2]!), scale(m[3]!)];
}

type TtyIn = NodeJS.ReadStream & { setRawMode?: (mode: boolean) => unknown };

export async function queryBackground(stdin: TtyIn, stdout: NodeJS.WriteStream, timeoutMs = 200): Promise<Rgb | null> {
  if (!stdin.isTTY || !stdout.isTTY || typeof stdin.setRawMode !== 'function') return null;
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  let buf = '';
  try {
    return await new Promise<Rgb | null>((resolve) => {
      const done = (v: Rgb | null) => { clearTimeout(timer); stdin.off('data', onData); resolve(v); };
      const onData = (d: Buffer) => {
        buf += d.toString('latin1');
        const rgb = parseOsc11(buf);
        if (rgb) done(rgb);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      stdin.on('data', onData);
      stdout.write(OSC11_QUERY);
    });
  } finally {
    stdin.setRawMode(wasRaw);
    stdin.pause();
  }
}
