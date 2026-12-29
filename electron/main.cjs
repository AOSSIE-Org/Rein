const { app, BrowserWindow, utilityProcess, dialog } = require('electron');
const path = require('path');
const http = require('http');
const net = require('net');
const { randomUUID } = require('crypto');
const fs = require('fs');

let mainWindow;
let serverProcess;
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

// Windows lets two servers share a port on different addresses, so one free
// address is not enough: every address localhost or the LAN can reach must be free.
const PROBE_HOSTS = ['127.0.0.1', '::1', '0.0.0.0', '::'];

function canListen(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', (err) => {
      // The host has no IPv6, so nothing can be using the port there
      resolve(err.code === 'EADDRNOTAVAIL' || err.code === 'EAFNOSUPPORT');
    });
    probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

async function isPortFree(port) {
  for (const host of PROBE_HOSTS) {
    if (!(await canListen(port, host))) return false;
  }
  return true;
}

async function findAvailablePort(startPort, isFree = isPortFree, maxAttempts = 20) {
  const lastPort = Math.min(startPort + maxAttempts - 1, 65535);
  for (let port = startPort; port <= lastPort; port++) {
    if (await isFree(port)) return port;
  }
  throw new Error(`No free port found between ${startPort} and ${lastPort}`);
}

// Another program can take the port between the free-port check and our server
// starting, so only a reply carrying this launch's ID counts as ready.
function waitForServer(url, launchId, timeoutMs = 30000, requestTimeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let probe;
    let retryTimer;
    const settle = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      clearTimeout(retryTimer);
      probe?.destroy();
      fn(val);
    };

    const deadlineTimer = setTimeout(() => {
      settle(reject, new Error(`Server did not respond within ${timeoutMs}ms`));
    }, timeoutMs);

    const check = () => {
      const req = http.get(url, (res) => {
        if (res.headers['x-rein-launch-id'] === launchId) settle(resolve);
        else req.destroy();
      });
      probe = req;
      req.setTimeout(requestTimeoutMs, () => req.destroy());
      // 'close' always follows, so retrying there keeps one probe open at a time
      req.on('error', () => {});
      req.on('close', () => {
        if (!settled) retryTimer = setTimeout(check, 500);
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
    const launchId = randomUUID();

    serverProcess = utilityProcess.fork(serverPath, [], {
      stdio: 'pipe',
      env: {
        ...process.env,
        HOST: serverHost,
        PORT: serverPort.toString(),
        REIN_DATA_DIR: app.getPath('userData'),
        REIN_LAUNCH_ID: launchId,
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
      log(`Server exited with code ${code}`);
      try {
        fs.writeFileSync(
          path.join(path.dirname(process.execPath), 'server-crash.log'),
          `Exit code: ${code}\n\n${serverLog}`
        );
      } catch (_) {}
      // Reject startServer if the process died before becoming ready, giving
      // the caller the real exit code rather than a generic timeout message.
      if (!ready) {
        reject(new Error(`Server process exited with code ${code} before becoming ready`));
      }
    });

    waitForServer(`http://localhost:${serverPort}`, launchId, 30000)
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
      const configuredPort = Number(serverPort);
      serverPort = await findAvailablePort(configuredPort);
      if (serverPort !== configuredPort) {
        log(`Port ${configuredPort} is in use, using ${serverPort} instead`);
      }
      await startServer();
    } catch (err) {
      process.stdout.write(`[FATAL] Server failed to start: ${err.message}\n`);
      dialog.showErrorBox('Rein failed to start', err.message);
      app.quit();
      return;
    }
  }
  createWindow();
});

app.on('window-all-closed', () => {
  if (serverProcess) serverProcess.kill();
  if (process.platform !== 'darwin') app.quit();
});

module.exports = {
  getDevServerUrl,
  resolveServerPath,
  resolveIconPath,
  isPortFree,
  findAvailablePort,
  waitForServer,
};