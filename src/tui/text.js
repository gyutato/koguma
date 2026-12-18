// terminal 글자 다루기: 표시 폭(한글은 두 칸), 색, 자르기와 채우기. 의존성 없이 직접 한다.
let colorOn = true;
export function setColor(v) { colorOn = v; }

// BMP에 있으면서 두 칸으로 그려지는 emoji (Unicode East Asian Width가 W인 것)
const WIDE_BMP = new Set();
for (const [a, b] of [[0x231a, 0x231b], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3], [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653],
  [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1], [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4],
  [0x26ea, 0x26ea], [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b], [0x2728, 0x2728],
  [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797], [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50], [0x2b55, 0x2b55]]) for (let c = a; c <= b; c++) WIDE_BMP.add(c);

/** code point 하나가 차지하는 칸 수(0, 1, 2). */
export function cw(cp) {
  if (cp === 0 || cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x1160 && cp <= 0x11ff) || (cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0xfeff) return 0;
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0x303e) || (cp >= 0x3041 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd) || WIDE_BMP.has(cp)) return 2;
  return 1;
}
export function width(s) { let w = 0; for (const ch of String(s)) w += cw(ch.codePointAt(0)); return w; }
export const strip = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

/** 앞에서부터 w칸에 들어가는 만큼만. */
export function cut(s, w) {
  let out = '', used = 0;
  for (const ch of String(s)) { const c = cw(ch.codePointAt(0)); if (used + c > w) break; out += ch; used += c; }
  return out;
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(';');
/** s = { fg, bg: '#rrggbb', b: 굵게, d: 흐리게, u: 밑줄 } */
export function paint(t, s) {
  if (!colorOn || !s) return t;
  const c = [];
  if (s.b) c.push(1);
  if (s.d) c.push(2);
  if (s.u) c.push(4);
  if (s.fg) c.push('38;2;' + rgb(s.fg));
  if (s.bg) c.push('48;2;' + rgb(s.bg));
  return c.length ? `\x1b[${c.join(';')}m${t}\x1b[0m` : t;
}

/** 화면에 내보낼 글: 제어문자(줄바꿈, tab, ESC)를 빈칸으로 바꾸고 NFC로 맞춘다. */
export const clean = (t) => String(t ?? '').normalize('NFC').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ');
export const seg = (t, s) => ({ t: clean(t), s });
const segW = (segs) => segs.reduce((n, g) => n + width(g.t), 0);

/** 조각들을 정확히 w칸으로: 넘치면 …로 자르고 모자라면 빈칸으로 채운다. base는 빈칸에도 입히는 style. */
export function fit(segs, w, base) {
  let out = '', used = 0;
  for (const g of segs) {
    if (used >= w) break;
    let t = g.t;
    const over = used + width(t) > w;
    if (over) t = cut(t, w - used - 1) + '…';
    out += paint(t, base ? { ...base, ...g.s } : g.s);
    used += width(t);
    if (over) break;
  }
  if (used < w) out += paint(' '.repeat(w - used), base);
  return out;
}

/** 왼쪽 조각과 오른쪽 조각을 양 끝에 붙여 w칸으로. 자리가 모자라면 왼쪽을 자른다. */
export function lr(left, right, w, base) {
  const rw = segW(right);
  if (rw === 0 || rw + 4 > w) return fit(left, w, base);
  return fit(left, w - rw - 1, base) + paint(' ', base) + fit(right, rw, base);
}

/** 글을 w칸 줄들로 나눈다. 빈칸에서 끊을 수 있으면 거기서 끊는다. */
export function wrap(text, w) {
  const out = [];
  let rest = clean(text).replace(/\s+/g, ' ').trim();
  if (w < 4) return rest ? [rest] : [];
  while (width(rest) > w) {
    let head = cut(rest, w);
    const sp = head.lastIndexOf(' ');
    if (sp > head.length * 0.5) head = head.slice(0, sp);
    out.push(head.trimEnd());
    rest = rest.slice(head.length).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}
