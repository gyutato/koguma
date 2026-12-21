// 테스트용: ink가 낸 글에서 SGR을 읽어 줄의 폭과 글자마다의 style을 본다.
import stringWidth from 'string-width';

const SGR = /\u001b\[([0-9;]*)m/g;

export const strip = (s: string): string => s.replace(SGR, '');

/** SGR이 아닌 escape sequence(cursor 이동, 지우기, OSC 등). 화면 한 장의 글에는 없어야 한다. */
export function foreignEscapes(s: string): string[] {
  return [...s.replace(SGR, '').matchAll(/\u001b[^\n]{0,8}|[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g)].map((m) => JSON.stringify(m[0]));
}

export function lines(out: string): string[] {
  return out.replace(/\n$/, '').split('\n');
}

export const widthOf = (line: string): number => stringWidth(strip(line));

export type Cell = { ch: string; fg: string | null; bg: string | null; bold: boolean; dim: boolean; inverse: boolean; underline: boolean };

/** 한 줄을 글자마다 style과 함께 읽는다. */
export function cells(line: string): Cell[] {
  const out: Cell[] = [];
  let fg: string | null = null, bg: string | null = null, bold = false, dim = false, inverse = false, underline = false;
  let last = 0;
  const text = (t: string) => { for (const ch of t) out.push({ ch, fg, bg, bold, dim, inverse, underline }); };
  for (const m of line.matchAll(SGR)) {
    text(line.slice(last, m.index));
    last = m.index + m[0].length;
    const ps = (m[1] ?? '').split(';').map((x) => (x === '' ? 0 : Number(x)));
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]!;
      if (p === 0) { fg = bg = null; bold = dim = inverse = underline = false; }
      else if (p === 1) bold = true;
      else if (p === 2) dim = true;
      else if (p === 4) underline = true;
      else if (p === 7) inverse = true;
      else if (p === 22) bold = dim = false;
      else if (p === 24) underline = false;
      else if (p === 27) inverse = false;
      else if (p === 39) fg = null;
      else if (p === 49) bg = null;
      else if ((p >= 30 && p <= 37) || (p >= 90 && p <= 97)) fg = `ansi${p}`;
      else if ((p >= 40 && p <= 47) || (p >= 100 && p <= 107)) bg = `ansi${p}`;
      else if (p === 38 || p === 48) {
        let v: string;
        if (ps[i + 1] === 2) { v = `rgb(${ps.slice(i + 2, i + 5).join(',')})`; i += 4; }
        else { v = `256(${ps[i + 2]})`; i += 2; }
        if (p === 38) fg = v; else bg = v;
      }
    }
  }
  text(line.slice(last));
  return out;
}

/** 보이는 글자(빈칸이 아닌 것) 가운데 fg 없이 나가는 것. */
export function bareGlyphs(out: string): string[] {
  const bad: string[] = [];
  lines(out).forEach((l, y) => {
    for (const c of cells(l)) if (c.ch.trim() && !c.fg) bad.push(`${y}:${c.ch}`);
  });
  return bad;
}

/** 쓰인 fg 값의 종류. */
export function fgKinds(out: string): Set<string> {
  const s = new Set<string>();
  for (const l of lines(out)) for (const c of cells(l)) if (c.ch.trim() && c.fg) s.add(c.fg.replace(/\(.*$/, ''));
  return s;
}
