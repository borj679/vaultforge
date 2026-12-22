'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs/promises');
const fssync = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { autoUpdater } = require('electron-updater');
const { parseDump, buildOutput, dataBytes } = require('./parser');

let win = null;
let child = null;           // running engine process
let sessionVaults = null;   // normalized vaults currently loaded (for stage 2)
const workDir = path.join(os.tmpdir(), 'vaultforge-work');

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 720,
    minHeight: 580,
    frame: false,
    resizable: true,
    maximizable: true,
    backgroundColor: '#0E1518',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('maximize', () => send('win:state', { maximized: true }));
  win.on('unmaximize', () => send('win:state', { maximized: false }));
}

app.whenReady().then(() => {
  try { fssync.mkdirSync(workDir, { recursive: true }); } catch {}
  createWindow();
});
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
app.on('before-quit', () => { killEngine(); cleanWork(); });

// ---- Window controls ----
ipcMain.on('win:minimize', () => win && win.minimize());
ipcMain.on('win:maximize', () => { if (!win) return; if (win.isMaximized()) win.unmaximize(); else win.maximize(); });
ipcMain.on('win:close', () => win && win.close());

// ---- Auto-update (GitHub releases) ----
// Runs only in the packaged (installed) app, and only when the user presses the
// button. The renderer stays offline (its CSP blocks all network); the update
// check happens here in the main process.
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = false;
function upSend(type, extra) { send('update:status', Object.assign({ type }, extra || {})); }
autoUpdater.on('checking-for-update', () => upSend('checking'));
autoUpdater.on('update-available', (i) => upSend('available', { version: i && i.version }));
autoUpdater.on('update-not-available', () => upSend('none'));
autoUpdater.on('download-progress', (p) => upSend('progress', { percent: p && p.percent }));
autoUpdater.on('update-downloaded', (i) => upSend('downloaded', { version: i && i.version }));
autoUpdater.on('error', (e) => upSend('error', { message: e == null ? 'desconocido' : (e.message || String(e)) }));

ipcMain.handle('update:check', async () => {
  if (!app.isPackaged) return { dev: true };
  try { await autoUpdater.checkForUpdates(); return { ok: true }; }
  catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});
ipcMain.handle('update:install', async () => { try { autoUpdater.quitAndInstall(); } catch {} return true; });
ipcMain.handle('app:version', async () => app.getVersion());

// ---- Binary resolution ----
function decryptorPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'metamask_decryptor.exe')
    : path.join(__dirname, 'bin', 'metamask_decryptor.exe');
}

// ---- Persistent settings + saved hashcat session ----
function userDir() { return app.getPath('userData'); }
function settingsPath() { return path.join(userDir(), 'settings.json'); }
function loadSettings() { try { return JSON.parse(fssync.readFileSync(settingsPath(), 'utf8')); } catch { return {}; } }
function saveSettings(obj) { try { fssync.writeFileSync(settingsPath(), JSON.stringify(obj || {}, null, 2)); } catch {} }

// hashcat can checkpoint a run to disk and resume it later (even after a reboot).
// We keep the hash, wordlist and restore file in a stable folder so the saved
// scan survives the app closing or the PC being powered off.
function hcSessionDir() { const d = path.join(userDir(), 'hc-session'); try { fssync.mkdirSync(d, { recursive: true }); } catch {} return d; }
function restoreFile() { return path.join(hcSessionDir(), 'vf.restore'); }
function clearSession() { for (const f of ['vf.restore', 'vault.txt', 'words.txt']) { try { fssync.unlinkSync(path.join(hcSessionDir(), f)); } catch {} } }

ipcMain.handle('settings:get', async () => loadSettings());
ipcMain.handle('settings:set', async (_e, obj) => { saveSettings(obj); return true; });
ipcMain.handle('session:status', async () => ({ saved: fssync.existsSync(restoreFile()) }));
ipcMain.handle('session:clear', async () => { clearSession(); return true; });

// ============================================================
//  STAGE 1 — Convert
// ============================================================

function preview(s) {
  if (!s) return '';
  return s.length <= 14 ? s : `${s.slice(0, 6)}…${s.slice(-6)}`;
}

function toDisplay(parsed, filePath) {
  return {
    file: path.basename(filePath),
    filePath,
    host: parsed.host,
    date: parsed.date,
    declaredTotal: parsed.declaredTotal,
    vaults: parsed.vaults.map((v, i) => ({
      index: i + 1,
      iterations: v.iterations,
      algorithm: v.algorithm,
      saltPreview: preview(v.salt),
      ivPreview: preview(v.iv),
      bytes: dataBytes(v),
      source: v.source,
    })),
  };
}

async function handleFile(filePath) {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    const parsed = parseDump(text);
    sessionVaults = parsed.vaults;
    return { ok: true, data: toDisplay(parsed, filePath) };
  } catch (err) {
    sessionVaults = null;
    return { ok: false, error: err.message };
  }
}

ipcMain.handle('file:open', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Elegir volcado de vaults',
    filters: [{ name: 'Texto', extensions: ['txt'] }, { name: 'Todos', extensions: ['*'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  return handleFile(res.filePaths[0]);
});
ipcMain.handle('file:drop', async (_e, filePath) => handleFile(filePath));
ipcMain.handle('file:clear', async () => { sessionVaults = null; return true; });

ipcMain.handle('export', async (_e, format) => {
  if (!sessionVaults || !sessionVaults.length) return { ok: false, error: 'No hay vaults cargados.' };
  const suffix = format === 'hashcat' ? '_hashcat' : '_decryptor';
  const res = await dialog.showSaveDialog(win, {
    title: format === 'hashcat' ? 'Guardar para hashcat' : 'Guardar para el decryptor',
    defaultPath: `vaults${suffix}.txt`,
    filters: [{ name: 'Texto', extensions: ['txt'] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  await fs.writeFile(res.filePath, buildOutput(sessionVaults, format), 'utf8');
  return { ok: true, path: res.filePath, count: sessionVaults.length };
});

ipcMain.handle('export:both', async () => {
  if (!sessionVaults || !sessionVaults.length) return { ok: false, error: 'No hay vaults cargados.' };
  const res = await dialog.showOpenDialog(win, {
    title: 'Elegir carpeta de salida',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
  const dir = res.filePaths[0];
  const written = [];
  for (const [fmt, name] of [['decryptor', 'vaults_decryptor.txt'], ['hashcat', 'vaults_hashcat.txt']]) {
    const p = path.join(dir, name);
    await fs.writeFile(p, buildOutput(sessionVaults, fmt), 'utf8');
    written.push(p);
  }
  return { ok: true, dir, written, count: sessionVaults.length };
});

ipcMain.handle('reveal', async (_e, filePath) => { if (filePath) shell.showItemInFolder(filePath); return true; });

// Expose the current vault count to stage 2
ipcMain.handle('vaults:info', async () => {
  if (!sessionVaults || !sessionVaults.length) return { count: 0 };
  const anyNew = sessionVaults.some((v) => v.iterations != null);
  return {
    count: sessionVaults.length,
    format: anyNew ? 'new' : 'old',
    hashcatMode: 26600,
  };
});

// ============================================================
//  STAGE 2 — Decrypt (engine runner)
// ============================================================

// Load a vault file explicitly for stage 2 (re-parses any dump/converted file).
ipcMain.handle('vaults:load', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Elegir fichero de vaults',
    filters: [{ name: 'Texto', extensions: ['txt'] }, { name: 'Todos', extensions: ['*'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const text = await fs.readFile(res.filePaths[0], 'utf8');
  const parsed = parseDump(text);
  if (!parsed.vaults.length) return { ok: false, error: 'No se encontró ningún vault.' };
  sessionVaults = parsed.vaults;
  return { ok: true, file: path.basename(res.filePaths[0]), count: parsed.vaults.length };
});

ipcMain.handle('pick:file', async (_e, kind) => {
  const cfg = {
    wordlist: { title: 'Elegir diccionario', filters: [{ name: 'Texto', extensions: ['txt', 'lst', 'dic'] }, { name: 'Todos', extensions: ['*'] }] },
    rules: { title: 'Elegir reglas', filters: [{ name: 'Reglas', extensions: ['rule', 'rules', 'txt'] }, { name: 'Todos', extensions: ['*'] }] },
    hashcat: { title: 'Localizar hashcat.exe', filters: [{ name: 'Ejecutable', extensions: ['exe', 'bin'] }, { name: 'Todos', extensions: ['*'] }] },
  }[kind] || { title: 'Elegir archivo', filters: [{ name: 'Todos', extensions: ['*'] }] };
  const res = await dialog.showOpenDialog(win, { ...cfg, properties: ['openFile'] });
  if (res.canceled || !res.filePaths[0]) return null;
  return res.filePaths[0];
});

function send(channel, payload) { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }

function killEngine() {
  if (!child) return;
  const pid = child.pid;
  child = null;
  try { spawn('taskkill', ['/pid', String(pid), '/T', '/F']); } catch {}
}

function cleanWork() {
  for (const f of ['vault.txt', 'wordlist.txt']) {
    try { fssync.unlinkSync(path.join(workDir, f)); } catch {}
  }
}

ipcMain.handle('engine:stop', async () => { killEngine(); return true; });

// After hashcat finds the password, run the integrated decryptor once with that
// single password to also recover the seed phrase. Uses its own short-lived
// process so it never interferes with the main engine or the Stop button.
function decryptOnce(password) {
  return new Promise((resolve) => {
    (async () => {
      try {
        const bin = decryptorPath();
        if (!fssync.existsSync(bin)) return resolve({ ok: false, error: 'binario integrado no encontrado' });
        const vf = path.join(workDir, 'reveal_vault.txt');
        const wf = path.join(workDir, 'reveal_wl.txt');
        await fs.writeFile(vf, buildOutput(sessionVaults, 'decryptor'), 'utf8');
        await fs.writeFile(wf, password + '\n', 'utf8');
        const p = spawn(bin, ['-h', vf, '-w', wf, '-t', '2', '-s', '0'], { cwd: workDir, windowsHide: true });
        let out = '';
        p.stdout.on('data', (d) => { out += d.toString(); });
        p.stderr.on('data', (d) => { out += d.toString(); });
        p.on('error', (e) => resolve({ ok: false, error: e.message }));
        p.on('close', () => {
          try { fssync.unlinkSync(vf); } catch {}
          try { fssync.unlinkSync(wf); } catch {}
          const seed = out.match(/Seed Phrase:\s*'([^']*)'/);
          const pass = out.match(/Vault Password:\s*'([^']*)'/);
          resolve({ ok: !!(seed || pass), seed: seed ? seed[1] : null, password: pass ? pass[1] : password });
        });
      } catch (e) { resolve({ ok: false, error: e.message }); }
    })();
  });
}

ipcMain.handle('engine:reveal-seed', async (_e, password) => {
  if (!sessionVaults || !sessionVaults.length) return { ok: false, error: 'No hay vaults cargados.' };
  if (!password) return { ok: false, error: 'Sin contraseña.' };
  return decryptOnce(password);
});

ipcMain.handle('engine:start', async (_e, opts) => {
  if (child) return { ok: false, error: 'Ya hay un proceso en marcha.' };
  if (!sessionVaults || !sessionVaults.length) return { ok: false, error: 'No hay vaults cargados.' };

  const engine = opts.engine === 'hashcat' ? 'hashcat' : 'decryptor';
  const rf = restoreFile();
  const resume = engine === 'hashcat' && opts.resume && fssync.existsSync(rf);

  let bin, args, cwd;

  if (resume) {
    // Resume a previously saved hashcat scan. hashcat reads the hash, wordlist
    // and progress straight from the restore file, so no inputs are needed here.
    bin = opts.hashcatPath;
    if (!bin || !fssync.existsSync(bin)) return { ok: false, error: 'Indica la ruta de hashcat.exe.' };
    args = ['--session=vaultforge', `--restore-file-path=${rf}`, '--restore'];
    cwd = path.dirname(bin);
    send('engine:log', { stream: 'sys', text: 'Reanudando el escaneo guardado…\n' });
  } else {
    // hashcat's MetaMask plugin refuses multiple hashes that share a salt. Vaults
    // from the same wallet share a salt (and thus the same password), so for hashcat
    // we keep one hash per distinct salt; the chained seed step then uses every vault.
    let engineVaults = sessionVaults;
    if (engine === 'hashcat') {
      const seenSalt = new Set();
      engineVaults = sessionVaults.filter((v) => (seenSalt.has(v.salt) ? false : seenSalt.add(v.salt)));
    }

    // Materialize the vault file in the format the chosen engine needs.
    const vaultFile = path.join(workDir, 'vault.txt');
    try {
      await fs.writeFile(vaultFile, buildOutput(engineVaults, engine === 'hashcat' ? 'hashcat' : 'decryptor'), 'utf8');
    } catch (err) {
      return { ok: false, error: `No se pudo preparar el vault: ${err.message}` };
    }

    // Materialize the wordlist.
    let wordlistFile = opts.wordlist && opts.wordlist.path;
    if (opts.wordlist && opts.wordlist.mode === 'text') {
      const lines = String(opts.wordlist.text || '').replace(/\r/g, '').split('\n').filter((l) => l.length > 0);
      if (!lines.length) return { ok: false, error: 'Escribe al menos una contraseña candidata.' };
      wordlistFile = path.join(workDir, 'wordlist.txt');
      try { await fs.writeFile(wordlistFile, lines.join('\n') + '\n', 'utf8'); }
      catch (err) { return { ok: false, error: `No se pudo crear el diccionario: ${err.message}` }; }
    }
    if (!wordlistFile) return { ok: false, error: 'Falta el diccionario.' };
    if (!fssync.existsSync(wordlistFile)) return { ok: false, error: 'El diccionario no existe.' };

    const rulesFile = opts.rules || null;

    if (engine === 'decryptor') {
      bin = decryptorPath();
      if (!fssync.existsSync(bin)) return { ok: false, error: 'No se encuentra metamask_decryptor.exe integrado.' };
      args = ['-h', vaultFile, '-w', wordlistFile, '-t', String(opts.threads || os.cpus().length), '-s', '3'];
      if (rulesFile) args.push('-r', rulesFile);
      cwd = workDir;
    } else {
      bin = opts.hashcatPath;
      if (!bin || !fssync.existsSync(bin)) return { ok: false, error: 'Indica la ruta de hashcat.exe.' };
      // Copy the inputs into a stable session folder so a saved scan can be
      // resumed later with --restore, even after the PC is powered off. A
      // chosen wordlist file already lives on disk, so we reference it directly.
      const sess = hcSessionDir();
      clearSession();
      const sVault = path.join(sess, 'vault.txt');
      let sWords = wordlistFile;
      try {
        await fs.writeFile(sVault, buildOutput(engineVaults, 'hashcat'), 'utf8');
        if (opts.wordlist && opts.wordlist.mode === 'text') {
          sWords = path.join(sess, 'words.txt');
          await fs.copyFile(wordlistFile, sWords);
        }
      } catch (err) {
        return { ok: false, error: `No se pudo preparar la sesión: ${err.message}` };
      }
      // Official hashcat module 26600 handles both old and new MetaMask vaults;
      // the iteration count travels in the hash via `rounds=` (see toHashcat).
      const workload = ['1', '2', '3', '4'].includes(String(opts.workload)) ? String(opts.workload) : '3';
      args = ['-m', '26600', '-a', '0', sVault, sWords, '-O', '-w', workload,
              '--session=vaultforge', `--restore-file-path=${rf}`,
              '--status', '--status-timer=5', '--potfile-disable'];
      if (rulesFile) args.push('-r', rulesFile);
      cwd = path.dirname(bin);
      send('engine:log', { stream: 'sys', text: `hashcat -m 26600 · carga GPU -w ${workload} (formato rounds=)\n` });
    }
  }

  send('engine:log', { stream: 'sys', text: `$ ${path.basename(bin)} ${args.join(' ')}\n` });

  try {
    child = spawn(bin, args, { cwd, windowsHide: true });
  } catch (err) {
    child = null;
    return { ok: false, error: `No se pudo iniciar: ${err.message}` };
  }

  child.stdout.on('data', (d) => send('engine:log', { stream: 'out', text: d.toString() }));
  child.stderr.on('data', (d) => send('engine:log', { stream: 'err', text: d.toString() }));
  child.on('error', (err) => { send('engine:log', { stream: 'warn', text: `Error: ${err.message}\n` }); });
  child.on('close', (code) => {
    const naturalExit = child !== null; // false when we killed it (pause / save & exit)
    child = null;
    // A natural finish (password cracked or wordlist exhausted) makes the saved
    // session useless, so drop it; a user pause keeps it for resuming.
    if (engine === 'hashcat' && naturalExit) clearSession();
    send('engine:done', { code, stopped: !naturalExit });
    cleanWork();
  });

  return { ok: true, engine, resumed: resume };
});
