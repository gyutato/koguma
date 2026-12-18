// `koguma board`의 진입. CLI는 이 module만 dynamic import한다.
// env.ts를 맨 먼저 import한다: JSX를 쓰는 module은 tsc가 맨 위에 react/jsx-runtime import를 넣으므로,
// 이 파일에는 JSX를 두지 않고 env.ts 다음에 구현(run.tsx)을 불러온다.
import './env.ts';
export { run, renderOnce, pickTheme, type BoardArgs, type BoardIO } from './run.tsx';
export type { Source } from './source.ts';
export type { View } from './view.ts';
