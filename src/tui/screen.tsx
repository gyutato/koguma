// layout이 만든 화면 한 장을 ink로 그린다. 크기는 prop으로 받는다(--once와 테스트에서도 같은 component).
// 줄마다 고정 폭 Box 하나: 넘치는 글은 ink가 …로 자르고, 채우기(┄, 고른 줄의 빈칸)도 ink의 flex가 남은 칸에 맞춘다.
// 모든 Text에 theme의 style을 준다. dark와 light에서는 그래서 fg 없이 나가는 글자가 없다.
import { createContext, useContext, type ReactNode } from 'react';
import { Box, Text } from 'ink';
import type { RegionModel, Row, Screen as ScreenModel, Span } from './layout.ts';
import type { Role, TextStyle, Theme } from './theme.ts';

const ThemeContext = createContext<Theme | null>(null);

function useTheme(): Theme {
  const t = useContext(ThemeContext);
  if (!t) throw new Error('theme이 없습니다');
  return t;
}

/** 조각의 style: 고른 줄이면 sel, 반전이면 inverse, 아니면 역할. */
function spanStyle(th: Theme, s: Span, sel: boolean): TextStyle {
  if (sel) return th.sel(s.role);
  return s.inv ? th.inverse(s.role) : th.style(s.role);
}

/**
 * 바깥 Text에 줄 style 가운데 안쪽 조각이 덮어쓸 수 있는 색, 배경, 반전만 남긴다.
 * ink의 안쪽 Text는 바깥의 dim과 굵게를 끌 수 없어, 남기면 줄의 모든 조각에 번진다(terminal theme의 faint가 dim이다).
 */
function outerStyle({ dimColor: _dim, bold: _bold, ...rest }: TextStyle): TextStyle {
  return rest;
}

function Spans({ spans, sel, base }: { spans: Span[]; sel: boolean; base: Role }) {
  const th = useTheme();
  // 바깥 Text의 style은 ink가 잘랐을 때 붙이는 …에도 입혀진다(terminal theme에서는 dim이 빠져 기본 글자색)
  return (
    <Text wrap="truncate-end" {...outerStyle(sel ? th.sel(base) : th.style(base))}>
      {spans.map((s, i) => <Text key={i} {...spanStyle(th, s, sel)}>{s.t}</Text>)}
    </Text>
  );
}

export function RowView({ row, width }: { row: Row; width: number }) {
  const th = useTheme();
  const sel = row.sel === true;
  const fill = sel ? { ch: ' ', role: 'text' as Role } : row.fill;
  const right = row.right?.length ? row.right : null;
  return (
    <Box width={width} height={1} flexShrink={0} overflow="hidden">
      <Box flexGrow={fill ? 0 : 1} flexShrink={1} overflow="hidden">
        <Spans spans={row.left} sel={sel} base="faint" />
      </Box>
      {fill ? (
        // flexBasis 0: 채우기는 남는 칸만 쓴다. 높이 1에 hard wrap이라 남는 칸 수만큼만 보인다
        <Box flexGrow={1} flexShrink={1} flexBasis={0} height={1} overflow="hidden">
          <Text wrap="hard" {...(sel ? th.sel('text') : th.style(fill.role))}>{fill.ch.repeat(width)}</Text>
        </Box>
      ) : null}
      {right ? (
        <Box flexShrink={0}>
          <Spans spans={right} sel={sel} base="faint" />
        </Box>
      ) : null}
    </Box>
  );
}

function Rows({ rows, width }: { rows: Row[]; width: number }) {
  return (
    <>
      {rows.map((r, i) => <RowView key={i} row={r} width={width} />)}
    </>
  );
}

const BLANK: Row = { left: [] };

function Region({ region, width }: { region: RegionModel; width: number }) {
  return (
    <Box flexDirection="column" width={width} flexShrink={0}>
      <RowView row={region.label} width={width} />
      <Rows rows={region.rows} width={width} />
    </Box>
  );
}

/** 넓은 화면에서 왼쪽 줄기와 TRAIL 사이의 세로선. */
function Divider({ height }: { height: number }) {
  const th = useTheme();
  return (
    <Box flexDirection="column" width={1} flexShrink={0}>
      {Array.from({ length: height }, (_, i) => <Text key={i} {...th.style('line')}>│</Text>)}
    </Box>
  );
}

function Column({ width, children }: { width: number; children: ReactNode }) {
  return <Box flexDirection="column" width={width} flexShrink={0}>{children}</Box>;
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
        <RowView row={s.message} width={Math.max(1, s.cols)} />
      </Box>
    );
  }
  const stemH = s.bodyH - 1;
  const stem = (
    <Column width={s.leftW}>
      <RowView row={BLANK} width={s.leftW} />
      {s.attn ? <Region region={s.attn} width={s.leftW} /> : null}
      {s.board ? <><RowView row={BLANK} width={s.leftW} /><Region region={s.board} width={s.leftW} /></> : null}
    </Column>
  );
  return (
    <Box flexDirection="column" width={s.cols} height={s.rows}>
      <RowView row={s.header[0]} width={s.cols} />
      <RowView row={s.header[1]} width={s.cols} />
      <Box flexDirection="row" width={s.cols} height={s.bodyH} overflow="hidden">
        {s.mode === 'trail' && s.trail ? (
          <Column width={s.leftW}>
            <RowView row={BLANK} width={s.leftW} />
            <Region region={s.trail} width={s.leftW} />
          </Column>
        ) : stem}
        {s.mode === 'wide' ? (
          <>
            <Box width={2} flexShrink={0} />
            <Divider height={s.bodyH} />
            <Box width={1} flexShrink={0} />
            <Column width={s.trailW}>
              <RowView row={BLANK} width={s.trailW} />
              {s.trail ? <Region region={s.trail} width={s.trailW} /> : <Box height={stemH} />}
            </Column>
          </>
        ) : null}
      </Box>
      <RowView row={s.footer} width={s.cols} />
    </Box>
  );
}
