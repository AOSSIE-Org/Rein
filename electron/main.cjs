const { app, BrowserWindow, utilityProcess, dialog } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');

let mainWindow;
let serverProcess;
let isShuttingDown = false;
let isQuitting = false;
const shutdownPromises = new WeakMap();
let serverHost = '0.0.0.0';
let serverPort = 3000;

  // Log file
  const logPath = path.join(path.dirname(process.execPath), 'rein-server.log');
  const log = (msg) => {
    const line = `[${new Date().toISOString()}] ${msg}\n`;
    process.stdout.write(line);
    try { fs.appendFileSync(logPath, line); } catch (_) {}
  };
// Load server config (port/host overrides)
try {
  const userDataDir = app.getPath('userData');
  const candidates = [
    path.join(userDataDir, 'server-config.json'),
    process.resourcesPath && path.join(process.resourcesPath, 'src', 'server-config.json'),
    path.join(__dirname, '..', 'src', 'server-config.json'),
    path.join(process.cwd(), 'src', 'server-config.json'),
  ].filter(Boolean);

  for (const configPath of candidates) {
    if (fs.existsSync(configPath)) {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (config.host) serverHost = config.host;
      if (config.frontendPort) serverPort = config.frontendPort;
      break;
    }
  }
} catch (e) {}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

function waitForServer(url, timeoutMs = 30000, requestTimeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      fn(val);
    };

    const deadlineTimer = setTimeout(() => {
      settle(reject, new Error(`Server did not respond within ${timeoutMs}ms`));
    }, timeoutMs);

    const check = () => {
      if (settled) return;
      const req = http.get(url, () => settle(resolve));
      req.setTimeout(requestTimeoutMs, () => req.destroy());
      req.on('error', () => {
        if (!settled) setTimeout(check, 500);
      });
    };
    check();
  });
}

function getDevServerUrl(isPackaged = app.isPackaged, env = process.env) {
  return !isPackaged && env.VITE_DEV_SERVER_URL ? env.VITE_DEV_SERVER_URL : undefined;
}

function resolveServerPath(
  resourcesPath = process.resourcesPath || '',
  baseDir = path.join(__dirname, '..'),
  existsSyncFn = fs.existsSync
) {
  const packagedPath = path.join(
    resourcesPath,
    'app.asar.unpacked',
    '.output',
    'server',
    'index.mjs'
  );
  if (existsSyncFn(packagedPath)) return packagedPath;

  const localBuildPath = path.join(baseDir, '.output', 'server', 'index.mjs');
  if (existsSyncFn(localBuildPath)) return localBuildPath;

  return packagedPath;
}

function resolveIconPath(
  resourcesPath = process.resourcesPath || '',
  baseDir = path.join(__dirname, '..'),
  existsSyncFn = fs.existsSync
) {
  const packagedIcon = path.join(
    resourcesPath,
    'app.asar.unpacked',
    '.output',
    'public',
    'app_icon',
    'Icon512.png'
  );
  if (existsSyncFn(packagedIcon)) return packagedIcon;

  const localIcon = path.join(baseDir, 'public', 'app_icon', 'Icon512.png');
  return existsSyncFn(localIcon) ? localIcon : undefined;
}

function startServer() {
  return new Promise((resolve, reject) => {
    const serverPath = resolveServerPath();

    if (!fs.existsSync(serverPath)) {
      const msg = `Server not found: ${serverPath}`;
      log(`[ERROR] ${msg}`);
      return reject(new Error(msg));
    }

    log(`Starting server: ${serverPath}`);

    serverProcess = utilityProcess.fork(serverPath, [], {
      stdio: 'pipe',
      env: {
        ...process.env,
        HOST: serverHost,
        PORT: serverPort.toString(),
        REIN_DATA_DIR: app.getPath('userData'),
      },
    });

    let serverLog = '';
    const append = (chunk) => {
      serverLog += chunk;
      process.stdout.write(chunk);
      try { fs.appendFileSync(logPath, chunk); } catch (_) {}
    };

    if (serverProcess.stdout) serverProcess.stdout.on('data', d => append(d.toString()));
    if (serverProcess.stderr) serverProcess.stderr.on('data', d => append(d.toString()));

    // Track whether waitForServer has already signalled readiness so the exit
    // handler can distinguish a post-ready crash from a pre-ready crash.
    let ready = false;

    serverProcess.on('exit', (code) => {
      if (serverProcess) {
        serverProcess = null;
      }
      log(`Server exited with code ${code}`);
      if (!isShuttingDown) {
        try {
          fs.writeFileSync(
            path.join(path.dirname(process.execPath), 'server-crash.log'),
            `Exit code: ${code}\n\n${serverLog}`
          );
        } catch (_) {}
      }
      // Reject startServer if the process died before becoming ready, giving
      // the caller the real exit code rather than a generic timeout message.
      if (!ready) {
        reject(new Error(`Server process exited with code ${code} before becoming ready`));
      }
    });

    waitForServer(`http://localhost:${serverPort}`, 30000)
      .then(() => { ready = true; resolve(); })
      .catch(reject);
  });
}

function createWindow() {
  if (mainWindow) return;

  const iconPath = resolveIconPath();

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: true,
    icon: iconPath,
  });

  const targetUrl = getDevServerUrl() || `http://localhost:${serverPort}`;
  mainWindow.loadURL(targetUrl);

  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    process.stdout.write(`[LOAD FAILED] ${code} ${desc}\n`);
  });
}

app.whenReady().then(async () => {
  if (!getDevServerUrl()) {
    try {
      await startServer();
    } catch (err) {
      if (isShuttingDown) return;
      process.stdout.write(`[FATAL] Server failed to start: ${err.message}\n`);
      dialog.showErrorBox('Rein failed to start', err.message);
      app.quit();
      return;
    }
  }
  createWindow();
});

function stopServerProcess(
  proc = serverProcess,
  timeoutMs = 5000,
  onShutdownStart = () => {
    isShuttingDown = true;
  },
  gracePeriodMs = 3000,
) {
  if (!proc) return Promise.resolve();
  const existing = shutdownPromises.get(proc);
  if (existing) return existing;

  onShutdownStart();
  const promise = new Promise((resolve) => {
    let settled = false;
    let forceKillTimer;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (forceKillTimer) clearTimeout(forceKillTimer);
      proc.off?.('exit', onExit);
      if (proc === serverProcess) {
        serverProcess = null;
      }
      resolve();
    };

    const onExit = () => finish();

    // Ask the utility process to run stopServer() (stopping GStreamer and
    // WebRTC) before falling back to forced termination.
    proc.once('exit', onExit);

    forceKillTimer = setTimeout(() => {
      log(`Server did not exit within ${timeoutMs}ms, forcing termination`);
      try {
        proc.kill();
      } catch (_) {}
      // Electron escalates SIGTERM to SIGKILL after ~2s on POSIX, so keep
      // waiting briefly for the exit event before finishing.
      forceKillTimer = setTimeout(finish, gracePeriodMs);
    }, timeoutMs);

    try {
      if (typeof proc.postMessage === 'function') {
        proc.postMessage({ type: 'shutdown' });
      } else {
        proc.kill();
      }
    } catch (_) {
      try {
        proc.kill();
      } catch (_) {}
      finish();
    }
  });

  shutdownPromises.set(proc, promise);
  return promise;
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (!serverProcess) return;
  event.preventDefault();
  if (isQuitting) return;
  isQuitting = true;
  stopServerProcess().finally(() => {
    app.quit();
  });
});

module.exports = { getDevServerUrl, resolveServerPath, resolveIconPath, stopServerProcess };