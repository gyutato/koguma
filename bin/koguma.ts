#!/usr/bin/env node
process.removeAllListeners('warning');
process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.error(w); });
const { main } = await import('../src/cli.ts');
await main(process.argv.slice(2));
