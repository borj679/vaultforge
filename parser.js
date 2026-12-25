'use strict';

// VaultForge parser — pure functions, no I/O, no network.
// Reads a "### METAMASK ###" style dump and normalizes every MetaMask vault
// it can find into a canonical shape, then emits the two formats that the
// cyclone-github/metamask_pwn tools accept.

/** Try to read one vault out of a JSON string. Returns normalized vault or null. */
function tryVaultJSON(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const { data, iv, salt } = obj;
  if (typeof data !== 'string' || typeof iv !== 'string' || typeof salt !== 'string') return null;
  if (!data || !iv || !salt) return null;

  let iterations = null;
  let algorithm = null;
  if (obj.keyMetadata && obj.keyMetadata.params && typeof obj.keyMetadata.params.iterations === 'number') {
    iterations = obj.keyMetadata.params.iterations;
    algorithm = typeof obj.keyMetadata.algorithm === 'string' ? obj.keyMetadata.algorithm : 'PBKDF2';
  }
  return { data, iv, salt, iterations, algorithm, source: 'json' };
}

/** Try to read one vault out of a `$metamask$...` hash line. */
function parseMetamaskHash(line) {
  if (!line.startsWith('$metamask$')) return null;
  const parts = line.split('$'); // ['', 'metamask', ...]
  // new format: $metamask$<iters>$salt$iv$data       -> 6 parts
  //   (the iteration field may be a bare number or `rounds=<iters>`, which is
  //    what VaultForge itself writes for hashcat module 26600)
  // old format: $metamask$salt$iv$data               -> 5 parts (fixed 10000 iters)
  if (parts.length === 6) {
    let itField = parts[2];
    if (itField.startsWith('rounds=')) itField = itField.slice('rounds='.length);
    const iterations = parseInt(itField, 10);
    if (!Number.isFinite(iterations)) return null;
    return { iterations, algorithm: 'PBKDF2', salt: parts[3], iv: parts[4], data: parts[5], source: 'hash' };
  }
  if (parts.length === 5) {
    return { iterations: null, algorithm: null, salt: parts[2], iv: parts[3], data: parts[4], source: 'hash' };
  }
  return null;
}

// --- Encoding normalization -------------------------------------------------
// MetaMask vaults normally store salt/iv/data as base64, which is what both
// hashcat (module 26600) and the integrated decryptor expect. Some dumps and
// older/legacy vaults store them as hex instead. We detect that and convert to
// base64 so the user can feed the file "as is" and it just works downstream.

/** A pure, even-length hex string. */
function looksHex(s) {
  return typeof s === 'string' && s.length > 0 && s.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(s);
}

/**
 * A vault is hex-encoded only when ALL THREE fields are pure even-length hex.
 * A real base64 ciphertext blob (hundreds of bytes) virtually always contains
 * `+`, `/`, `=` or mixed case outside [0-9a-f], so this misclassifies nothing
 * in practice while never mistaking a base64 vault for hex.
 */
function detectEncoding(v) {
  return (looksHex(v.salt) && looksHex(v.iv) && looksHex(v.data)) ? 'hex' : 'base64';
}

function hexToB64(s) { return Buffer.from(s, 'hex').toString('base64'); }

/** Return a vault whose salt/iv/data are guaranteed base64, tagging the origin. */
function normalizeVault(v) {
  if (detectEncoding(v) === 'hex') {
    return Object.assign({}, v, {
      salt: hexToB64(v.salt),
      iv: hexToB64(v.iv),
      data: hexToB64(v.data),
      encoding: 'hex',
    });
  }
  return Object.assign({}, v, { encoding: 'base64' });
}

function dedupKey(v) {
  return [v.data, v.iv, v.salt, v.iterations == null ? 'old' : v.iterations].join('|');
}

function addVault(result, vault, seen) {
  const v = normalizeVault(vault); // canonical: salt/iv/data always base64
  const key = dedupKey(v);
  if (seen.has(key)) return false;
  seen.add(key);
  result.vaults.push(v);
  return true;
}

/**
 * Parse a dump file's full text.
 * @returns {{host:?string, date:?string, declaredTotal:?number, vaults:Array}}
 */
function parseDump(text) {
  const result = { host: null, date: null, declaredTotal: null, vaults: [] };
  const seen = new Set();
  const lines = String(text).split(/\r?\n/);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    let m;
    if ((m = line.match(/^host:\s*(.+)$/i))) { result.host = m[1].trim(); continue; }
    if ((m = line.match(/^(?:fecha|date):\s*(.+)$/i))) { result.date = m[1].trim(); continue; }
    if ((m = line.match(/^total:\s*(\d+)/i))) { result.declaredTotal = parseInt(m[1], 10); continue; }

    // A whole-line vault JSON is the authoritative source.
    const v = tryVaultJSON(line);
    if (v) { addVault(result, v, seen); continue; }

    // A `$metamask$...` hash line.
    const h = parseMetamaskHash(line);
    if (h) { addVault(result, h, seen); continue; }

    // JSON embedded mid-line (e.g. prefixed by a label): grab from the first brace.
    const brace = line.indexOf('{');
    if (brace > 0) {
      const v2 = tryVaultJSON(line.slice(brace));
      if (v2) { addVault(result, v2, seen); continue; }
    }
  }

  return result;
}

/** Canonical MetaMask vault JSON (one object), ready for metamask_decryptor -h. */
function toVaultJSON(v) {
  const obj = { data: v.data, iv: v.iv, salt: v.salt };
  if (v.iterations != null) {
    obj.keyMetadata = { algorithm: v.algorithm || 'PBKDF2', params: { iterations: v.iterations } };
  }
  return JSON.stringify(obj);
}

/**
 * hashcat line for the official module 26600, which reads a dynamic iteration
 * count from a `rounds=` field: $metamask$rounds=<iters>$<salt>$<iv>$<data>.
 * Old vaults without keyMetadata use the fixed 10000 iterations.
 */
function toHashcat(v) {
  const iters = v.iterations != null ? v.iterations : 10000;
  return `$metamask$rounds=${iters}$${v.salt}$${v.iv}$${v.data}`;
}

/** Build the full text body for a given format ('decryptor' | 'hashcat'). */
function buildOutput(vaults, format) {
  const fn = format === 'hashcat' ? toHashcat : toVaultJSON;
  return vaults.map(fn).join('\n') + '\n';
}

/** Approximate decoded byte length of the base64 ciphertext, for display. */
function dataBytes(v) {
  try {
    return Buffer.from(v.data, 'base64').length;
  } catch {
    return 0;
  }
}

module.exports = { parseDump, toVaultJSON, toHashcat, buildOutput, dataBytes };
