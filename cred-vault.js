/* ====================================================================
   STOCK RADAR — CREDENTIAL VAULT (v1.0)

   At-rest encryption for owner broker/exchange secrets.

   - AES-256-GCM (authenticated encryption) with a per-install random
     32-byte key stored in data/.vault-key (created 0600 on first use).
   - Encrypted values are tagged  enc:v1:<ivHex>:<tagHex>:<ctHex>
     so legacy plaintext JSON values keep working (read-through) and
     are upgraded to ciphertext the next time the module saves.
   - The vault only protects secrets at rest on disk. It never sends
     anything anywhere, never logs plaintext, and there is deliberately
     NO decrypt-to-client route: the server modules decrypt in memory
     only to sign requests to the owner's own broker/exchange.
   - Losing data/.vault-key makes saved secrets unreadable (fail closed:
     callers receive '' and the owner re-enters the keys). It never
     falls back to a hard-coded key.
   ==================================================================== */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KEY_FILE = path.join(__dirname, 'data', '.vault-key');
const PREFIX = 'enc:v1:';
const KEY_BYTES = 32;

let _key = null;

function loadOrCreateKey() {
  if (_key) return _key;
  try {
    if (fs.existsSync(KEY_FILE)) {
      const k = fs.readFileSync(KEY_FILE);
      if (Buffer.isBuffer(k) && k.length === KEY_BYTES) { _key = k; return _key; }
      /* wrong size: do not overwrite an unknown file — fail closed */
      throw new Error('vault key file has an invalid length');
    }
  } catch (e) {
    if (e && /invalid length/.test(e.message)) throw e;
    /* unreadable key file: fall through to creation only if absent */
  }
  _key = crypto.randomBytes(KEY_BYTES);
  try {
    fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
    fs.writeFileSync(KEY_FILE, _key, { mode: 0o600 });
    try { fs.chmodSync(KEY_FILE, 0o600); } catch (e) { /* windows */ }
  } catch (e) {
    /* read-only disk: keep the key in memory for this process only */
  }
  return _key;
}

function isEncrypted(v) {
  return typeof v === 'string' && v.indexOf(PREFIX) === 0;
}

function encrypt(plain) {
  if (plain === null || plain === undefined || plain === '') return plain;
  const s = String(plain);
  if (isEncrypted(s)) return s; /* idempotent */
  const key = loadOrCreateKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + iv.toString('hex') + ':' + tag.toString('hex') + ':' + ct.toString('hex');
}

function decrypt(value) {
  if (value === null || value === undefined || value === '') return value;
  if (!isEncrypted(value)) return value; /* legacy plaintext read-through */
  try {
    const parts = String(value).slice(PREFIX.length).split(':');
    if (parts.length !== 3) return '';
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const ct = Buffer.from(parts[2], 'hex');
    if (iv.length !== 12 || tag.length !== 16) return '';
    const key = loadOrCreateKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch (e) {
    /* wrong key / tampered ciphertext: fail closed, never return garbage */
    return '';
  }
}

/* Return a shallow clone of obj with the named string fields encrypted. */
function encryptFields(obj, fields) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Object.assign({}, obj);
  (fields || []).forEach(function (f) {
    if (out[f] !== undefined && out[f] !== null && out[f] !== '') out[f] = encrypt(out[f]);
  });
  return out;
}

/* Decrypt named fields in place on a freshly parsed config object. */
function decryptFields(obj, fields) {
  if (!obj || typeof obj !== 'object') return obj;
  (fields || []).forEach(function (f) {
    if (obj[f] !== undefined && obj[f] !== null && obj[f] !== '') obj[f] = decrypt(obj[f]);
  });
  return obj;
}

/* Encrypt every apiKey/apiSecret/passphrase inside a { exchange: {…} }
   style key map (crypto-exchange cfg.keys). */
function encryptKeyMap(keys) {
  if (!keys || typeof keys !== 'object') return keys;
  const out = {};
  Object.keys(keys).forEach(function (ex) {
    const k = keys[ex] || {};
    out[ex] = encryptFields(k, ['apiKey', 'apiSecret', 'passphrase']);
  });
  return out;
}

function decryptKeyMap(keys) {
  if (!keys || typeof keys !== 'object') return keys;
  Object.keys(keys).forEach(function (ex) {
    const k = keys[ex];
    if (k && typeof k === 'object') decryptFields(k, ['apiKey', 'apiSecret', 'passphrase']);
  });
  return keys;
}

module.exports = {
  version: '1.0',
  KEY_FILE: KEY_FILE,
  PREFIX: PREFIX,
  isEncrypted: isEncrypted,
  encrypt: encrypt,
  decrypt: decrypt,
  encryptFields: encryptFields,
  decryptFields: decryptFields,
  encryptKeyMap: encryptKeyMap,
  decryptKeyMap: decryptKeyMap
};
