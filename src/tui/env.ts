// ink(와 그 안의 chalk, React)를 import하기 전에 정해야 하는 환경. 이 module을 ink보다 먼저 import한다.
// - NODE_ENV: 없으면 React의 development build가 load되어 느리다.
// - FORCE_COLOR=3: chalk는 import할 때 색 수준을 정한다. COLORTERM이 없는 곳(tmux, ssh)에서
//   truecolor가 256색으로 낮춰지거나, pipe(--once)에서 굵게와 반전까지 사라지는 것을 막는다.
//   NO_COLOR는 chalk가 보지 않으므로 theme 쪽에서 처리한다(theme.ts의 chooseTheme).
process.env['NODE_ENV'] ??= 'production';
process.env['FORCE_COLOR'] = '3';
