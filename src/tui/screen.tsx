// layout이 만든 화면 한 장을 ink로 그린다. 크기는 prop으로 받는다(--once와 테스트에서도 같은 component).
// 줄마다 고정 폭 칸(Cell)을 가로로 놓는다. 넘치는 글은 ink가 …로 자르고, 채우기(선)는 ink의 flex가 남은 칸에 맞춘다.
// 모든 Text에 theme의 style을 준다. dark와 light에서는 그래서 fg 없이 나가는 글자가 없다.
import { createContext, useContext } from 'react';
import { Box, Text } from 'ink';
import type { Cell, Line, Screen as ScreenModel, Span } from './layout.ts';
import type { Bg, Role, Theme } from './theme.ts';
import { width } from './text.ts';

/** 바탕이 있는 칸의 빈 자리를 칠하는 채우기 */
const PAINT: { ch: string; role: Role } = { ch: ' ', role: 'text' };

/**
 * 조각들을 정확히 w칸으로 맞춘다: 넘치면 …로 자르고 모자라면 빈칸을 붙인다.
 * 바탕이 있는 칸에 쓴다. terminal theme의 반전은 글자에만 걸리므로, ink의 자르기가 넓은 글자 앞에 남기는 한 칸까지 글자로 채워야 면이 끊기지 않는다.
 */
function fitSpans(spans: Span[], w: number): Span[] {
  const total = spans.reduce((n, x) => n + width(x.t), 0);
  if (total <= w) return [...spans, { t: ' '.repeat(w - total), role: 'text' }];
  // 넘친다: w-1칸까지 채우고 …를 붙인다. 넓은 글자가 걸려 남는 한 칸은 빈칸으로 채운다
  const out: Span[] = [];
  let used = 0;
  for (const s of spans) {
    const sw = width(s.t);
    if (used + sw <= w - 1) { out.push(s); used += sw; continue; }
    let t = '';
    for (const ch of s.t) {
      if (used + width(t + ch) > w - 1) break;
      t += ch;
    }
    out.push({ t: `${t}…`, role: s.role });
    used += width(t) + 1;
    break;
  }
  if (used < w) out.push({ t: ' '.repeat(w - used), role: 'text' });
  return out;
}

const ThemeContext = createContext<Theme | null>(null);

function useTheme(): Theme {
  const t = useContext(ThemeContext);
  if (!t) throw new Error('theme이 없습니다');
  return t;
}

/**
 * 조각들. 글자색은 놓인 바탕(bg) 위의 색이고, 바탕 style은 조각마다 다시 준다(terminal theme의 반전이 조각마다 걸리도록).
 * 바깥 Text의 style은 ink가 잘랐을 때 붙이는 …에도 입혀진다. 바깥은 text 역할로 둔다: ink의 안쪽 Text는 바깥의 dim과 굵게를
 * 끌 수 없어, faint(terminal theme의 dim)를 주면 줄의 모든 조각에 번진다.
 */
function Spans({ spans, bg }: { spans: Span[]; bg: Bg | undefined }) {
  const th = useTheme();
  const base = bg ? th.bg(bg) : {};
  return (
    <Text wrap="truncate-end" {...th.fg('text', bg)} {...base}>
      {spans.map((s, i) => <Text key={i} {...th.fg(s.role, bg)} {...base}>{s.t}</Text>)}
    </Text>
  );
}

function CellView({ c }: { c: Cell }) {
  const th = useTheme();
  if (c.w <= 0) return null;
  const base = c.bg ? th.bg(c.bg) : {};
  const boxBg = base.backgroundColor ? { backgroundColor: base.backgroundColor } : {};
  const right = c.right?.length ? c.right : null;
  if (c.bg && !c.fill) {
    // 바탕 칸: 한 줄의 글자로 칸을 꼭 채운다(위 fitSpans의 이유)
    const rw = right ? right.reduce((n, s) => n + width(s.t), 0) : 0;
    return (
      <Box width={c.w} height={1} flexShrink={0} overflow="hidden" {...boxBg}>
        <Spans spans={[...fitSpans(c.left, Math.max(0, c.w - rw)), ...(right ?? [])]} bg={c.bg} />
      </Box>
    );
  }
  // 바탕이 있는 칸은 빈 자리까지 칠해야 한다: terminal theme(반전)에서는 Box가 칠하지 못하므로 빈칸 채우기를 둔다
  const fill = c.fill ?? (c.bg ? PAINT : null);
  return (
    <Box width={c.w} height={1} flexShrink={0} overflow="hidden" {...boxBg}>
      <Box flexGrow={fill ? 0 : 1} flexShrink={1} overflow="hidden">
        <Spans spans={c.left} bg={c.bg} />
      </Box>
      {fill ? (
        // flexBasis 0: 채우기는 남는 칸만 쓴다. 높이 1에 hard wrap이라 남는 칸 수만큼만 보인다
        <Box flexGrow={1} flexShrink={1} flexBasis={0} height={1} overflow="hidden">
          <Text wrap="hard" {...th.fg(fill.role, c.bg)} {...base}>{fill.ch.repeat(c.w)}</Text>
        </Box>
      ) : null}
      {right ? (
        <Box flexShrink={0}>
          <Spans spans={right} bg={c.bg} />
        </Box>
      ) : null}
    </Box>
  );
}

function LineView({ line, width: w }: { line: Line; width: number }) {
  return (
    <Box width={w} height={1} flexShrink={0} overflow="hidden">
      {line.map((c, i) => <CellView key={i} c={c} />)}
    </Box>
  );
}

export function Screen({ screen, theme }: { screen: ScreenModel; theme: Theme }) {
  return (
    <ThemeContext.Provider value={theme}>
      <ScreenBody screen={screen} />
    </ThemeContext.Provider>
  );
}

function ScreenBody({ screen: s }: { screen: ScreenModel }) {
  if (s.kind === 'small') {
    return (
      <Box flexDirection="column" width={Math.max(1, s.cols)} height={Math.max(1, s.rows)}>
        <LineView line={s.message} width={Math.max(1, s.cols)} />
      </Box>
    );
  }
  return (
    <Box flexDirection="column" width={s.cols} height={s.rows}>
      {s.lines.map((l, i) => <LineView key={i} line={l} width={s.cols} />)}
    </Box>
  );
}
