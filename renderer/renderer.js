'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// ---- Window controls ----
$('#min').addEventListener('click', () => window.vf.minimize());
$('#max').addEventListener('click', () => window.vf.maximize());
$('#close').addEventListener('click', () => window.vf.close());
window.vf.onWinState(({ maximized }) => { $('#max').title = maximized ? 'Restaurar' : 'Maximizar'; });

// ---- Status ----
function setStatus(msg, kind, action) {
  const s = $('#status');
  s.textContent = msg;
  s.className = kind || '';
  const a = $('#status-action');
  if (action) { a.textContent = action.label; a.onclick = action.onClick; }
  else { a.textContent = ''; a.onclick = null; }
}

// ===================== TABS =====================
function switchTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $('#panel-convert').hidden = name !== 'convert';
  $('#panel-decrypt').hidden = name !== 'decrypt';
  if (name === 'decrypt') { refreshVaultInfo(); refreshSessionNote(); }
}
$$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

// ===================== STAGE 1: CONVERT =====================
const intake = $('#intake');
const results = $('#results');
const bay = $('#bay');

function showResults(data) {
  $('#filename').textContent = data.file;
  $('#s-host').textContent = data.host || '—';
  $('#s-count').textContent = String(data.vaults.length);
  $('#s-date').textContent = formatDate(data.date);
  const list = $('#vaultlist');
  list.innerHTML = '';
  data.vaults.forEach((v) => list.appendChild(renderVault(v)));
  intake.hidden = true;
  results.hidden = false;
  const extra = (data.declaredTotal != null && data.declaredTotal !== data.vaults.length)
    ? ` (el volcado declaraba ${data.declaredTotal})` : '';
  setStatus(`${data.vaults.length} vault(s) detectados${extra}.`, 'ok');
}

function renderVault(v) {
  const el = document.createElement('div');
  el.className = 'vault';
  const kdf = v.iterations != null
    ? `${v.algorithm || 'PBKDF2'} · ${v.iterations.toLocaleString('es-ES')} iter`
    : 'formato antiguo (sin iteraciones)';
  el.innerHTML = `
    <div class="vault-head">
      <span class="vault-id">vault <b>${String(v.index).padStart(2, '0')}</b></span>
      <span class="vault-kdf">${kdf}</span>
    </div>
    <div class="vault-fields">
      <div class="field"><span class="k">salt</span><span class="v"></span></div>
      <div class="field"><span class="k">iv</span><span class="v"></span></div>
      <div class="field"><span class="k">cifrado</span><span class="v">${formatBytes(v.bytes)}</span></div>
    </div>`;
  const vals = el.querySelectorAll('.field .v');
  vals[0].textContent = v.saltPreview;
  vals[1].textContent = v.ivPreview;
  return el;
}

function resetConvert() {
  results.hidden = true;
  intake.hidden = false;
  window.vf.clear();
  setStatus('Listo.');
}

async function loadResult(promise) {
  setStatus('Analizando…');
  const res = await promise;
  if (!res) { setStatus('Listo.'); return; }
  if (!res.ok) { setStatus(`No se pudo leer: ${res.error}`, 'err'); return; }
  if (!res.data.vaults.length) { setStatus('No se encontró ningún vault de MetaMask en ese archivo.', 'err'); return; }
  showResults(res.data);
}

bay.addEventListener('click', () => loadResult(window.vf.openDialog()));
bay.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); loadResult(window.vf.openDialog()); } });
$('#browse').addEventListener('click', (e) => { e.stopPropagation(); loadResult(window.vf.openDialog()); });
$('#clear').addEventListener('click', resetConvert);

['dragenter', 'dragover'].forEach((ev) => bay.addEventListener(ev, (e) => { e.preventDefault(); bay.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => bay.addEventListener(ev, (e) => { e.preventDefault(); bay.classList.remove('drag'); }));
bay.addEventListener('drop', (e) => {
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (!file) return;
  const p = window.vf.pathForFile(file);
  if (!p) { setStatus('No se pudo resolver la ruta del archivo.', 'err'); return; }
  loadResult(window.vf.openPath(p));
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

$$('.btn[data-format]').forEach((btn) => btn.addEventListener('click', async () => {
  handleExport(await window.vf.exportFormat(btn.dataset.format));
}));
$('#both').addEventListener('click', async () => {
  const res = await window.vf.exportBoth();
  if (res.ok) setStatus(`Guardados 2 ficheros (${res.count} vaults).`, 'ok', { label: 'Abrir carpeta', onClick: () => window.vf.reveal(res.written[0]) });
  else if (!res.canceled) setStatus(res.error || 'No se pudo guardar.', 'err');
});
$('#goDecrypt').addEventListener('click', () => switchTab('decrypt'));

function handleExport(res) {
  if (res.ok) setStatus(`Guardado: ${res.count} vault(s).`, 'ok', { label: 'Mostrar archivo', onClick: () => window.vf.reveal(res.path) });
  else if (!res.canceled) setStatus(res.error || 'No se pudo guardar.', 'err');
}

// ===================== STAGE 2: DECRYPT =====================
let running = false;
let activeEngine = null;
let wlMode = 'text';
let wordlistPath = null;
let rulesPath = null;
let hashcatPath = null;
let vaultFormat = null; // 'new' | 'old'

$('#threads').value = navigator.hardwareConcurrency || 4;

// ---- Persisted preferences ----
function persist() {
  window.vf.setSettings({
    hashcatPath,
    rulesPath,
    threads: parseInt($('#threads').value, 10) || undefined,
    workload: $('#workload').value,
    engine: currentEngine(),
    wlMode,
  });
}

async function loadSettings() {
  const s = (await window.vf.getSettings()) || {};
  if (s.hashcatPath) { hashcatPath = s.hashcatPath; const el = $('#hc-path'); el.textContent = s.hashcatPath; el.className = 'path-set'; }
  if (s.rulesPath) { rulesPath = s.rulesPath; const el = $('#rules-path'); el.textContent = s.rulesPath; el.className = 'path-set'; $('#clearRules').hidden = false; }
  if (s.threads) $('#threads').value = s.threads;
  if (s.workload) $('#workload').value = s.workload;
  if (s.engine) { const r = document.querySelector(`input[name="engine"][value="${s.engine}"]`); if (r) r.checked = true; }
  if (s.wlMode && s.wlMode !== wlMode) { const b = document.querySelector(`.seg-btn[data-wl="${s.wlMode}"]`); if (b) b.click(); }
  $$('.engine').forEach((lbl) => lbl.classList.toggle('selected', lbl.querySelector('input').checked));
  $('#hashcat-cfg').hidden = currentEngine() !== 'hashcat';
  updateHashcatNote();
  refreshSessionNote();
}

// ---- Saved hashcat scan ----
async function refreshSessionNote() {
  const st = await window.vf.sessionStatus();
  const show = st.saved && currentEngine() === 'hashcat' && !running;
  $('#resume-note').hidden = !show;
  if (!show) return;
  const cp = st.checkpoint;
  if (cp && cp.progress && cp.progress.total != null) {
    const p = cp.progress;
    const rem = cp.remaining;
    $('#resume-text').innerHTML = `⟳ Escaneo guardado de este vault: ${Number(p.done).toLocaleString('es-ES')}/${Number(p.total).toLocaleString('es-ES')} probadas`
      + (rem != null ? ` · quedan ${Number(rem).toLocaleString('es-ES')}` : '')
      + '. <b>Iniciar</b> continúa desde aquí.';
  } else {
    $('#resume-text').innerHTML = '⟳ Hay un escaneo guardado de este vault. <b>Iniciar</b> lo reanudará donde se quedó.';
  }
}
$('#freshStart').addEventListener('click', async () => {
  await window.vf.clearSession();
  refreshSessionNote();
  setStatus('Escaneo guardado descartado. «Iniciar» empezará de cero.', '');
});

async function refreshVaultInfo() {
  const info = await window.vf.vaultsInfo();
  const ready = info.count > 0;
  $('#vs-dot').classList.toggle('ready', ready);
  vaultFormat = info.format || null;
  const hexNote = info.anyHex ? ' · hex→base64 auto' : '';
  $('#vs-text').textContent = ready
    ? `${info.count} vault(s) listos · formato ${info.format === 'new' ? 'nuevo' : 'antiguo'}${hexNote} · hashcat -m 26600`
    : 'No hay vaults cargados. Conviértelos en la pestaña Convertir o carga un .txt.';
  $('#decrypt-body').style.opacity = ready ? '1' : '0.5';
  updateHashcatNote();
}

$('#loadVaults').addEventListener('click', async () => {
  const res = await window.vf.loadVaults();
  if (!res) return;
  if (!res.ok) { setStatus(res.error, 'err'); return; }
  setStatus(`${res.count} vault(s) cargados desde ${res.file}.`, 'ok');
  refreshVaultInfo();
});

// wordlist mode toggle
$$('.seg-btn').forEach((b) => b.addEventListener('click', () => {
  $$('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
  wlMode = b.dataset.wl;
  $('#wl-text').hidden = wlMode !== 'text';
  $('#wl-file').hidden = wlMode !== 'file';
  persist();
}));

$('#pickWordlist').addEventListener('click', async () => {
  const p = await window.vf.pick('wordlist');
  if (p) { wordlistPath = p; const el = $('#wl-path'); el.textContent = p; el.className = 'path-set'; }
});
$('#pickRules').addEventListener('click', async () => {
  const p = await window.vf.pick('rules');
  if (p) { rulesPath = p; const el = $('#rules-path'); el.textContent = p; el.className = 'path-set'; $('#clearRules').hidden = false; persist(); }
});
$('#clearRules').addEventListener('click', () => { rulesPath = null; const el = $('#rules-path'); el.textContent = 'Sin reglas'; el.className = 'path-empty'; $('#clearRules').hidden = true; persist(); });
$('#pickHashcat').addEventListener('click', async () => {
  const p = await window.vf.pick('hashcat');
  if (p) { hashcatPath = p; const el = $('#hc-path'); el.textContent = p; el.className = 'path-set'; persist(); }
});
$('#threads').addEventListener('change', persist);
$('#workload').addEventListener('change', persist);

// engine selection
$$('input[name="engine"]').forEach((r) => r.addEventListener('change', () => {
  const engine = currentEngine();
  $$('.engine').forEach((lbl) => lbl.classList.toggle('selected', lbl.querySelector('input').checked));
  $('#hashcat-cfg').hidden = engine !== 'hashcat';
  updateHashcatNote();
  refreshSessionNote();
  persist();
}));
function currentEngine() { return document.querySelector('input[name="engine"]:checked').value; }
function updateHashcatNote() {
  $('#hashcat-note').hidden = currentEngine() !== 'hashcat';
}

// ---- run ----
let outBuf = '';
let resultShown = false;

// The primary button is a single toggle: Iniciar ⇄ Pausar.
$('#start').addEventListener('click', () => { if (running) pause(); else start(); });
$('#save').addEventListener('click', saveNow);
$('#revealSessions').addEventListener('click', () => window.vf.revealSessions());
$('#clearLog').addEventListener('click', () => { $('#log').textContent = ''; });

function pause() { window.vf.stopEngine(); setStatus('Pausando… (el progreso queda guardado)', ''); }

// Write a readable checkpoint right now, without stopping the scan.
async function saveNow() {
  if (!running) return;
  const res = await window.vf.saveScan();
  if (!res || !res.ok) { setStatus(res && res.error ? res.error : 'No se pudo guardar.', 'err'); return; }
  const r = res.progress;
  const detail = r && r.total != null
    ? `Checkpoint guardado · ${Number(r.done).toLocaleString('es-ES')}/${Number(r.total).toLocaleString('es-ES')} probadas · quedan ${Number(res.remaining).toLocaleString('es-ES')}`
    : 'Checkpoint guardado (aún sin datos de progreso).';
  setStatus(detail, 'ok', { label: 'Ver archivo', onClick: () => window.vf.reveal(res.path) });
  appendLog(`\n[VaultForge] ${detail}\n`, 'l-ok');
}

function setRunningUI(on, resumed) {
  const startBtn = $('#start');
  startBtn.textContent = on ? 'Pausar' : 'Iniciar';
  startBtn.classList.toggle('is-running', on);
  const se = $('#save');
  se.hidden = !(on && activeEngine === 'hashcat');
  if (on) { $('#progress').classList.add('active'); $('#progress').textContent = resumed ? 'Reanudando…' : 'Trabajando…'; }
  else { $('#progress').classList.remove('active'); }
  refreshSessionNote();
}

async function start() {
  if (running) return;
  const engine = currentEngine();
  const opts = { engine, threads: parseInt($('#threads').value, 10) || undefined, rules: rulesPath, workload: $('#workload').value };

  // For hashcat, resume a saved scan automatically if one exists.
  if (engine === 'hashcat') {
    if (!hashcatPath) { setStatus('Indica dónde está hashcat.exe.', 'err'); return; }
    opts.hashcatPath = hashcatPath;
    const st = await window.vf.sessionStatus();
    opts.resume = !!st.saved;
  }

  if (!opts.resume) {
    if (wlMode === 'text') opts.wordlist = { mode: 'text', text: $('#candidates').value };
    else { if (!wordlistPath) { setStatus('Elige un diccionario primero.', 'err'); return; } opts.wordlist = { mode: 'file', path: wordlistPath }; }
  }

  // reset UI
  outBuf = ''; resultShown = false;
  $('#result').hidden = true;
  $('#log').textContent = '';
  $('#progress').textContent = ''; $('#progress').classList.remove('active');

  const res = await window.vf.startEngine(opts);
  if (!res.ok) { setStatus(res.error, 'err'); return; }
  activeEngine = engine;
  running = true;
  setRunningUI(true, res.resumed);
  setStatus(res.resumed ? 'Reanudando el escaneo…' : 'Descifrando…');
}

function appendLog(text, cls) {
  const log = $('#log');
  const nearBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
  if (cls) { const span = document.createElement('span'); span.className = cls; span.textContent = text; log.appendChild(span); }
  else { log.appendChild(document.createTextNode(text)); }
  if (nearBottom) log.scrollTop = log.scrollHeight;
}

window.vf.onLog((p) => {
  const cls = p.stream === 'sys' ? 'l-sys' : (p.stream === 'warn' ? 'l-warn' : null);
  appendLog(p.text, cls);
  outBuf += p.text;
  parseProgress();
  parseResult();
});

window.vf.onDone((p) => {
  running = false;
  setRunningUI(false);
  if (resultShown) {
    $('#progress').textContent = 'Completado.';
    setStatus('¡Vault descifrado!', 'ok');
  } else if (p.stopped || p.code === null) {
    $('#progress').textContent = 'Pausado.';
    if (activeEngine === 'hashcat') {
      setStatus('Pausado y guardado. Puedes cerrar la app o apagar el PC; al volver, carga este vault y pulsa «Iniciar» para continuar.', 'ok');
      appendLog('\n[VaultForge] Progreso guardado. Es seguro apagar el PC; se reanudará al pulsar «Iniciar».\n', 'l-ok');
    } else setStatus('Proceso detenido.', '');
  } else {
    $('#progress').textContent = 'Sin coincidencias.';
    setStatus('No se encontró la contraseña en el diccionario.', 'err');
    appendLog('\n[VaultForge] El proceso terminó sin encontrar la contraseña.\n', 'l-warn');
  }
});

function parseProgress() {
  // integrated decryptor
  const re = /Decrypted:\s*(\d+)\/(\d+)\s+([\d.]+)\s*h\/s\s+(\d+h:\d+m:\d+s)/g;
  let m, last = null;
  while ((m = re.exec(outBuf)) !== null) last = m;
  if (last) {
    $('#progress').textContent = `Descifrados ${last[1]}/${last[2]} · ${Number(last[3]).toLocaleString('es-ES')} h/s · ${last[4]}`;
    return;
  }
  // hashcat status block
  if (activeEngine === 'hashcat') {
    const prog = [...outBuf.matchAll(/Progress\.+:\s*(\d+)\/(\d+)\s*\(([\d.]+)%\)/g)].pop();
    const speed = [...outBuf.matchAll(/Speed\.#[*\d]+\.+:\s*([\d.]+\s*[kMGT]?H\/s)/g)].pop();
    if (prog) {
      const sp = speed ? ' · ' + speed[1].replace(/\s+/g, ' ').trim() : '';
      $('#progress').textContent = `${prog[3]}% · ${Number(prog[1]).toLocaleString('es-ES')}/${Number(prog[2]).toLocaleString('es-ES')}${sp}`;
    }
  }
}

function parseResult() {
  if (resultShown) return;
  // decryptor output
  const seed = outBuf.match(/Seed Phrase:\s*'([^']*)'/);
  const pass = outBuf.match(/Vault Password:\s*'([^']*)'/);
  if (pass) {
    showResult(pass[1], seed ? seed[1] : null);
    return;
  }
  // hashcat cracked line: $metamask$...:<plaintext>
  const hc = outBuf.match(/\$metamask\$[^\s:]+:(.+)/);
  if (hc) {
    const pw = hc[1].trim();
    showResult(pw, null);
    if (activeEngine === 'hashcat') chainSeed(pw); // use the password to also recover the seed
  }
}

// hashcat only yields the password; run the integrated engine once to get the seed.
async function chainSeed(password) {
  const field = $('#r-seed').closest('.result-field');
  field.hidden = false;
  $('#r-seed').textContent = 'obteniendo frase semilla…';
  appendLog('\n[VaultForge] Usando la contraseña para recuperar la frase semilla…\n', 'l-sys');
  const res = await window.vf.revealSeed(password);
  if (res && res.ok && res.seed) {
    $('#r-seed').textContent = res.seed;
    appendLog('[VaultForge] Frase semilla recuperada.\n', 'l-ok');
  } else {
    $('#r-seed').textContent = '(no se pudo extraer; desbloquea MetaMask con la contraseña)';
    appendLog('[VaultForge] No se pudo extraer la seed automáticamente.\n', 'l-warn');
  }
}

function showResult(password, seed) {
  resultShown = true;
  $('#r-pass').textContent = password || '(vacía)';
  if (seed) { $('#r-seed').textContent = seed; $('#r-seed').closest('.result-field').hidden = false; }
  else { $('#r-seed').closest('.result-field').hidden = true; }
  $('#result').hidden = false;
  appendLog('\n[VaultForge] Contraseña encontrada.\n', 'l-ok');
}

$$('.copy').forEach((b) => b.addEventListener('click', async () => {
  const text = $('#' + b.dataset.copy).textContent;
  try { await navigator.clipboard.writeText(text); b.textContent = 'Copiado'; b.classList.add('done'); setTimeout(() => { b.textContent = 'Copiar'; b.classList.remove('done'); }, 1400); } catch {}
}));

// ---- helpers ----
function formatBytes(n) { if (!n) return '—'; return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`; }
function formatDate(raw) {
  if (!raw) return '—';
  const d = new Date(raw);
  if (isNaN(d.getTime())) return raw;
  return d.toLocaleString('es-ES', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// ===================== UPDATES =====================
const upBtn = $('#checkUpdate');
let updateReady = false;
const UP_IDLE = '⟳ Buscar actualizaciones';

upBtn.addEventListener('click', async () => {
  if (updateReady) { window.vf.installUpdate(); return; }
  upBtn.disabled = true;
  upBtn.textContent = '⟳ Buscando…';
  const r = await window.vf.checkUpdate();
  if (r && r.dev) {
    setStatus('Las actualizaciones solo funcionan en la versión instalada (instalador), no en desarrollo.', '');
    resetUpBtn();
  } else if (r && r.error) {
    setStatus('No se pudo buscar actualizaciones: ' + r.error, 'err');
    resetUpBtn();
  }
  // otherwise, wait for onUpdate events
});

function resetUpBtn() { updateReady = false; upBtn.disabled = false; upBtn.textContent = UP_IDLE; }

window.vf.onUpdate((p) => {
  switch (p.type) {
    case 'checking':
      upBtn.textContent = '⟳ Buscando…'; break;
    case 'available':
      setStatus(`Actualización disponible: v${p.version}. Descargando…`, '');
      upBtn.disabled = true; upBtn.textContent = 'Descargando…'; break;
    case 'none':
      setStatus('Ya tienes la última versión.', 'ok'); resetUpBtn(); break;
    case 'progress':
      upBtn.disabled = true; upBtn.textContent = `Descargando… ${Math.round(p.percent || 0)}%`; break;
    case 'downloaded':
      updateReady = true; upBtn.disabled = false;
      upBtn.textContent = `Reiniciar e instalar v${p.version}`;
      setStatus(`Actualización v${p.version} lista. Pulsa «Reiniciar e instalar».`, 'ok'); break;
    case 'error':
      setStatus('Error al actualizar: ' + p.message, 'err'); resetUpBtn(); break;
  }
});

// ---- Init ----
loadSettings();
(async () => {
  try { const v = await window.vf.appVersion(); if (v) $('#verchip').textContent = 'v' + v; } catch {}
})();
