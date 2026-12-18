// theme `auto`: terminal에 배경색을 묻는다(OSC 11). src/tui에서 escape sequence를 직접 쓰고 읽는 곳은 여기뿐이다.
// ink가 stdin을 잡기 전에 한 번만 부른다. OSC 11 뒤에 DA1을 이어 묻고 DA1의 답이 올 때까지 읽는다.
// terminal은 질의에 차례대로 답하므로, DA1의 답이 오면 OSC 11의 답은 이미 왔거나(그 색) 오지 않는다(null).
// 그래서 늦게 온 답이 ink에 키로 읽히지 않는다. timeout은 둘 다 답하지 않는 terminal에만 쓰인다.
import type { Rgb } from './theme.ts';

/** OSC 11 질의. 끝은 ST(ESC \)로 쓴다. */
export const OSC11_QUERY = '\u001b]11;?\u001b\\';

/** DA1(Primary Device Attributes) 질의. 거의 모든 terminal이 답한다: `ESC [ ? 숫자;... c` */
export const DA1_QUERY = '\u001b[c';
const DA1_REPLY = /\u001b\[\?[\d;]*c/;

/** 답 `ESC ] 11 ; rgb:RRRR/GGGG/BBBB (BEL | ESC \)`에서 색을 꺼낸다. 칸마다 1~4자리 hex. */
export function parseOsc11(s: string): Rgb | null {
  const m = /\u001b\]11;rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})/i.exec(s);
  if (!m) return null;
  const scale = (h: string) => Math.round((parseInt(h, 16) / (16 ** h.length - 1)) * 255);
  return [scale(m[1]!), scale(m[2]!), scale(m[3]!)];
}

/** queryBackground가 쓰는 만큼의 stdin과 stdout(process.stdin, process.stdout이 맞는다) */
export type TtyIn = {
  isTTY?: boolean; isRaw?: boolean; setRawMode?: (mode: boolean) => unknown; unref?: () => unknown;
  read(): Buffer | string | null; on(event: 'readable', f: () => void): unknown; off(event: 'readable', f: () => void): unknown;
};
export type TtyOut = { isTTY?: boolean; write(s: string): unknown };

/** 배경색. OSC 11을 모르는 terminal이면 DA1의 답이 오는 대로 null, 아무 답이 없으면 timeoutMs 뒤 null. */
export async function queryBackground(stdin: TtyIn, stdout: TtyOut, timeoutMs = 1000): Promise<Rgb | null> {
  if (!stdin.isTTY || !stdout.isTTY || typeof stdin.setRawMode !== 'function') return null;
  const wasRaw = stdin.isRaw ?? false;
  stdin.setRawMode(true);
  let buf = '';
  try {
    return await new Promise<Rgb | null>((resolve) => {
      const done = (v: Rgb | null) => { clearTimeout(timer); stdin.off('readable', onReadable); resolve(v); };
      // ink처럼 readable과 read()로 읽는다(flowing mode로 바꾸지 않는다)
      const onReadable = () => {
        for (let d = stdin.read(); d !== null; d = stdin.read()) buf += typeof d === 'string' ? d : d.toString('latin1');
        if (DA1_REPLY.test(buf)) done(parseOsc11(buf));
      };
      const timer = setTimeout(() => done(parseOsc11(buf)), timeoutMs);
      stdin.on('readable', onReadable);
      stdout.write(OSC11_QUERY + DA1_QUERY);
    });
  } finally {
    stdin.setRawMode(wasRaw);
    // pause()가 아니라 unref()로 놓는다. process.stdin의 pause()는 다음 tick에 읽기를 멈추므로, 바로 뒤에 ink가
    // 읽기를 시작하면 그 뒤로 키가 오지 않는다. ink는 raw mode를 켤 때 ref()로 다시 잡고,
    // ink가 없으면(--once) stdin이 process를 붙잡지 않는다.
    stdin.unref?.();
  }
}
