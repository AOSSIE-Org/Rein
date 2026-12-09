const { spawn } = require('node:child_process');
const electronBinary = require('electron');

const isDev = process.argv.includes('--dev');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

if (isDev && !env.VITE_DEV_SERVER_URL) {
  env.VITE_DEV_SERVER_URL = 'http://localhost:3000';
}

const child = spawn(electronBinary, ['.'], { stdio: 'inherit', env });
child.on('exit', (code) => process.exit(code ?? 0));
