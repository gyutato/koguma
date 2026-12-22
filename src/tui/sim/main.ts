// `koguma spec sim`의 진입. env.ts가 먼저 돌아야 하므로 JSX를 쓰는 module은 그 뒤에 불러온다(../main.ts와 같다).
import '../env.ts';
export { run } from './run.tsx';
