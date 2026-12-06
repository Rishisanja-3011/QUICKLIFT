import { spawn } from 'node:child_process';

const children = [
  ['--env-file-if-exists=server/.env.local', '--watch', 'server/index.ts'],
  ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', process.env.QUICKLIFT_WEB_PORT || '3000'],
].map(args => spawn(process.execPath, args, { stdio: 'inherit' }));

function stop() {
  for (const child of children) child.kill();
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
for (const child of children) {
  child.once('exit', code => {
    process.exitCode = code ?? 0;
    stop();
  });
}
