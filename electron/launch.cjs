const { spawn } = require('node:child_process');
const electronBinary = require('electron');

function buildLaunchConfig(argv = process.argv.slice(2), baseEnv = process.env) {
  const isDev = argv.includes('--dev');
  const args = ['.', ...argv.filter((arg) => arg !== '--dev')];
  const env = { ...baseEnv };
  delete env.ELECTRON_RUN_AS_NODE;

  if (isDev && !env.VITE_DEV_SERVER_URL) {
    env.VITE_DEV_SERVER_URL = 'http://localhost:3000';
  }

  return { args, env };
}

function launchElectron(
  argv = process.argv.slice(2),
  baseEnv = process.env,
  spawnFn = spawn,
  proc = process,
) {
  const { args, env } = buildLaunchConfig(argv, baseEnv);
  const child = spawnFn(electronBinary, args, { stdio: 'inherit', env });

  const forwardSignal = (signal) => {
    if (!child.killed) {
      child.kill(signal);
    }
  };

  proc.on('SIGINT', forwardSignal);
  proc.on('SIGTERM', forwardSignal);

  child.on('exit', (code) => {
    proc.off('SIGINT', forwardSignal);
    proc.off('SIGTERM', forwardSignal);
    proc.exit(code ?? 1);
  });

  return child;
}

if (require.main === module) {
  launchElectron();
}

module.exports = { buildLaunchConfig, launchElectron };
