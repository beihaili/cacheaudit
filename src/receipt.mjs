import {
  createHash,
  createPrivateKey,
  createPublicKey,
  KeyObject,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { sanitizeText } from './redact.mjs';

// RFC 8410 ASN.1 DER prefixes for raw 32-byte Ed25519 private (PKCS#8) and public (SPKI) keys.
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const PRIVATE_PEM_PATTERN = /BEGIN\s+[A-Z0-9 ]*PRIVATE\s+KEY/i;

function rejectIfPrivateKeyPem(text) {
  if (PRIVATE_PEM_PATTERN.test(text)) {
    throw new Error('Refusing private key PEM where a public Ed25519 key is expected');
  }
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sortForJson(value) {
  if (Array.isArray(value)) {
    return value.map(sortForJson);
  }
  if (value && typeof value === 'object') {
    const out = Object.create(null);
    for (const k of Object.keys(value).sort()) {
      const v = value[k];
      if (v !== undefined) {
        out[k] = sortForJson(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Deterministic JSON serialization (recursively sorted object keys, omitting undefined)
 * so Ed25519 signatures verify identically across runtimes.
 */
export function canonicalJson(value) {
  return JSON.stringify(sortForJson(value));
}

function decodeStrictBase64Url(raw, expectedBytes) {
  const s = String(raw ?? '').trim();
  const unpadded = s.replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(unpadded)) return null;
  if (s.length - unpadded.length > 2) return null;
  const buf = Buffer.from(unpadded, 'base64url');
  if (buf.length !== expectedBytes) return null;
  if (buf.toString('base64url') !== unpadded) return null;
  return buf;
}

function decodeStrictBase64(raw, expectedBytes) {
  const s = String(raw ?? '').trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 !== 0) return null;
  const buf = Buffer.from(s, 'base64');
  if (buf.length !== expectedBytes) return null;
  if (buf.toString('base64') !== s) return null;
  return buf;
}

function decodeRaw32Bytes(raw) {
  const s = String(raw ?? '').trim();
  if (/^[0-9a-f]{64}$/i.test(s)) {
    return Buffer.from(s, 'hex');
  }
  const fromB64Url = decodeStrictBase64Url(s, 32);
  if (fromB64Url) return fromB64Url;
  const fromB64 = decodeStrictBase64(s, 32);
  if (fromB64) return fromB64;
  return null;
}

export function decodeEd25519Signature(signature) {
  if (typeof signature !== 'string') return null;
  const s = signature.trim();
  if (!s) return null;
  if (/^[0-9a-f]{128}$/i.test(s)) {
    return Buffer.from(s, 'hex');
  }
  const fromB64Url = decodeStrictBase64Url(s, 64);
  if (fromB64Url) return fromB64Url;
  const fromB64 = decodeStrictBase64(s, 64);
  if (fromB64) return fromB64;
  return null;
}

function finalizePublicKeyObject(keyObject) {
  if (!(keyObject instanceof KeyObject) || keyObject.type !== 'public') {
    throw new Error('Ed25519 public key must be a public KeyObject');
  }
  if (keyObject.asymmetricKeyType !== 'ed25519') {
    throw new Error(
      `Unsupported key algorithm "${keyObject.asymmetricKeyType || 'unknown'}"; expected Ed25519`
    );
  }
  const spkiDer = keyObject.export({ format: 'der', type: 'spki' });
  if (
    spkiDer.length !== ED25519_SPKI_PREFIX.length + 32 ||
    !spkiDer.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
  ) {
    throw new Error('Malformed Ed25519 SPKI public key encoding');
  }
  const raw32 = spkiDer.subarray(spkiDer.length - 32);
  const publicKeyHex = raw32.toString('hex');
  const publicKeySpkiPem = keyObject.export({ format: 'pem', type: 'spki' }).toString().trim();
  const keyId = sha256Hex(raw32).slice(0, 16);
  return {
    keyObject,
    keyId,
    publicKeyHex,
    publicKeySpkiPem,
  };
}

function parsePublicKeyObject(obj, keyIdHint) {
  if (!isPlainObject(obj)) {
    throw new Error('Invalid Ed25519 public key descriptor');
  }

  // JWK OKP Ed25519
  if (obj.kty === 'OKP') {
    if (obj.crv !== 'Ed25519' || typeof obj.x !== 'string') {
      throw new Error('JWK must use kty="OKP", crv="Ed25519", and a valid "x" coordinate');
    }
    if (obj.d !== undefined) {
      throw new Error('Refusing private JWK ("d" field present) where a public key is expected');
    }
    const raw32 = decodeStrictBase64Url(obj.x, 32);
    if (!raw32) {
      throw new Error('Invalid Ed25519 JWK "x" public key coordinate');
    }
    const der = Buffer.concat([ED25519_SPKI_PREFIX, raw32]);
    return finalizePublicKeyObject(createPublicKey({ key: der, format: 'der', type: 'spki' }));
  }

  // Gateway key descriptor fields
  if (typeof obj.publicKeySpkiPem === 'string' && obj.publicKeySpkiPem.trim()) {
    return parseEd25519PublicKey(obj.publicKeySpkiPem, { keyId: keyIdHint });
  }
  if (typeof obj.publicKeyHex === 'string' && obj.publicKeyHex.trim()) {
    return parseEd25519PublicKey(obj.publicKeyHex, { keyId: keyIdHint });
  }
  if (typeof obj.publicKey === 'string' && obj.publicKey.trim()) {
    return parseEd25519PublicKey(obj.publicKey, { keyId: keyIdHint });
  }
  if (isPlainObject(obj.publicKey)) {
    return parsePublicKeyObject(obj.publicKey, keyIdHint);
  }
  if (isPlainObject(obj.receiptPublicKey)) {
    return parsePublicKeyObject(obj.receiptPublicKey, keyIdHint);
  }
  if (typeof obj.receiptPublicKey === 'string' && obj.receiptPublicKey.trim()) {
    return parseEd25519PublicKey(obj.receiptPublicKey, { keyId: keyIdHint });
  }
  if (isPlainObject(obj.receipt)) {
    return parsePublicKeyObject(obj.receipt, keyIdHint);
  }

  // JWKS / multi-key set
  if (Array.isArray(obj.keys)) {
    const candidates = [];
    for (const entry of obj.keys) {
      try {
        const parsed = parseEd25519PublicKey(entry, { keyId: keyIdHint });
        const explicitId =
          isPlainObject(entry) && typeof (entry.kid || entry.keyId) === 'string'
            ? String(entry.kid || entry.keyId).trim()
            : null;
        candidates.push({ parsed, explicitId });
      } catch {
        // Ignore non-Ed25519 keys in mixed JWKS sets.
      }
    }
    if (candidates.length === 0) {
      throw new Error('No valid Ed25519 public keys found in key set');
    }
    if (keyIdHint) {
      const matched = candidates.find(
        (c) => c.parsed.keyId === keyIdHint || c.explicitId === keyIdHint
      );
      if (matched) return matched.parsed;
      throw new Error(`No Ed25519 public key matched keyId "${keyIdHint}" in key set`);
    }
    if (candidates.length === 1) {
      return candidates[0].parsed;
    }
    throw new Error('Multiple Ed25519 public keys in key set; supply a receipt with keyId to select one');
  }

  throw new Error(
    'Unrecognized Ed25519 public key JSON object; expected JWK, { publicKeyHex }, { publicKeySpkiPem }, or { keys: [...] }'
  );
}

/**
 * Parse a trusted Ed25519 public key from KeyObject, SPKI PEM, 64-hex raw key,
 * 32-byte base64url/base64 raw key, JWK, or gateway well-known key descriptor JSON.
 */
export function parseEd25519PublicKey(input, options = {}) {
  const keyIdHint = typeof options.keyId === 'string' ? options.keyId.trim() : undefined;

  if (input instanceof KeyObject) {
    return finalizePublicKeyObject(input);
  }
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    const buf = Buffer.from(input);
    if (buf.length === 32) {
      const der = Buffer.concat([ED25519_SPKI_PREFIX, buf]);
      return finalizePublicKeyObject(createPublicKey({ key: der, format: 'der', type: 'spki' }));
    }
    return finalizePublicKeyObject(createPublicKey({ key: buf, format: 'der', type: 'spki' }));
  }
  if (isPlainObject(input)) {
    return parsePublicKeyObject(input, keyIdHint);
  }
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Missing Ed25519 public key');
  }

  const s = input.trim();
  rejectIfPrivateKeyPem(s);

  if (s.includes('BEGIN PUBLIC KEY')) {
    return finalizePublicKeyObject(createPublicKey(s));
  }

  if (s.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(s);
    } catch {
      throw new Error('Invalid JSON in Ed25519 public key input');
    }
    return parsePublicKeyObject(parsed, keyIdHint);
  }

  const raw32 = decodeRaw32Bytes(s);
  if (raw32) {
    const der = Buffer.concat([ED25519_SPKI_PREFIX, raw32]);
    return finalizePublicKeyObject(createPublicKey({ key: der, format: 'der', type: 'spki' }));
  }

  throw new Error(
    'Invalid Ed25519 public key: expected SPKI PEM, 64-char hex, 32-byte base64url, JWK, or key descriptor JSON'
  );
}

/**
 * Compute the canonical 16-char lowercase hex keyId (first 64 bits of SHA-256 of the raw 32-byte public key).
 */
export function computeEd25519KeyId(publicKeyInput) {
  return parseEd25519PublicKey(publicKeyInput).keyId;
}

function parseEd25519PrivateKey(input) {
  if (input instanceof KeyObject) {
    if (input.type !== 'private' || input.asymmetricKeyType !== 'ed25519') {
      throw new Error('Signing key must be an Ed25519 private KeyObject');
    }
    return input;
  }
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    const buf = Buffer.from(input);
    if (buf.length !== 32) {
      throw new Error('Raw Ed25519 signing seed must be exactly 32 bytes');
    }
    const der = Buffer.concat([ED25519_PKCS8_PREFIX, buf]);
    return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  }
  if (typeof input === 'string') {
    const s = input.trim();
    if (s.startsWith('-----BEGIN ')) {
      const key = createPrivateKey(s);
      if (key.asymmetricKeyType !== 'ed25519') {
        throw new Error(`Unsupported signing key algorithm "${key.asymmetricKeyType}"; expected Ed25519`);
      }
      return key;
    }
    if (/^[0-9a-f]{64}$/i.test(s)) {
      const der = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(s, 'hex')]);
      return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    }
  }
  throw new Error('Invalid Ed25519 private key: expected KeyObject, 32-byte seed, 64-hex seed, or PKCS#8 PEM');
}

/**
 * Create a canonical Ed25519 signed receipt compatible with offline verification.
 * Useful for gateways, integrations, and deterministic unit testing.
 */
export function signReceipt(payload, privateKeyInput, options = {}) {
  if (!isPlainObject(payload)) {
    throw new Error('Receipt payload must be a plain JSON object');
  }
  const privKey = parseEd25519PrivateKey(privateKeyInput);
  const pubInfo = finalizePublicKeyObject(createPublicKey(privKey));
  const embedKeyId = options.embedKeyId !== false;
  const encoding = options.encoding || 'base64url';
  if (!['base64url', 'base64', 'hex'].includes(encoding)) {
    throw new Error(`Unsupported signature encoding "${encoding}"`);
  }

  const fullPayload = embedKeyId ? { ...payload, keyId: pubInfo.keyId } : { ...payload };
  const msg = Buffer.from(canonicalJson(fullPayload), 'utf8');
  const signature = cryptoSign(null, msg, privKey).toString(encoding);

  return {
    alg: 'Ed25519',
    keyId: pubInfo.keyId,
    payload: fullPayload,
    signature,
  };
}

function normalizeTimestampIso(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return normalizeTimestampIso(Number(trimmed));
    }
    const ms = Date.parse(trimmed);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  return null;
}

function extractReceiptMeta(payload, secrets = []) {
  if (!isPlainObject(payload)) {
    return {
      receiptId: null,
      receiptType: null,
      issuedAt: null,
      issuer: null,
    };
  }
  const rawId = payload.id ?? payload.receiptId ?? payload.probeRunId ?? null;
  const rawType = payload.type ?? payload.kind ?? payload.mode ?? null;
  const rawIssuer = payload.issuer ?? payload.gateway ?? payload.provider ?? null;
  const issuedAt =
    normalizeTimestampIso(payload.issuedAt) ||
    normalizeTimestampIso(payload.timestamp) ||
    normalizeTimestampIso(payload.paidAt);

  return {
    receiptId: rawId !== null && rawId !== undefined ? sanitizeText(String(rawId), secrets).slice(0, 64) : null,
    receiptType: rawType !== null && rawType !== undefined ? sanitizeText(String(rawType), secrets).slice(0, 32) : null,
    issuedAt,
    issuer: rawIssuer !== null && rawIssuer !== undefined ? sanitizeText(String(rawIssuer), secrets).slice(0, 64) : null,
  };
}

function makeFailure(reason, summary, extra = {}) {
  return {
    verified: false,
    status: 'invalid',
    alg: 'Ed25519',
    keyId: extra.keyId ?? null,
    publicKeyFingerprint: extra.keyId ? `ed25519:${extra.keyId}` : null,
    receiptId: extra.receiptId ?? null,
    receiptType: extra.receiptType ?? null,
    issuedAt: extra.issuedAt ?? null,
    issuer: extra.issuer ?? null,
    reason,
    summary,
  };
}

/**
 * Offline Ed25519 receipt verification using pure Node built-in node:crypto.
 * Never makes network calls and never auto-trusts a public key embedded inside an untrusted receipt.
 */
export function verifyReceipt(receipt, publicKeyInput, options = {}) {
  const secrets = Array.isArray(options.secrets) ? options.secrets : [];

  if (!isPlainObject(receipt)) {
    return makeFailure('invalid_receipt_format', 'Receipt must be a JSON object.');
  }

  const meta = extractReceiptMeta(receipt.payload, secrets);

  if (typeof receipt.alg !== 'string' || receipt.alg.toLowerCase() !== 'ed25519') {
    return makeFailure(
      'unsupported_algorithm',
      `Unsupported receipt signature algorithm "${String(receipt.alg ?? '')}"; only Ed25519 is accepted.`,
      meta
    );
  }

  if (!isPlainObject(receipt.payload)) {
    return makeFailure('missing_payload', 'Receipt is missing a valid JSON object payload.', meta);
  }

  if (typeof receipt.signature !== 'string' || !receipt.signature.trim()) {
    return makeFailure('missing_signature', 'Receipt is missing an Ed25519 signature.', meta);
  }

  if (publicKeyInput === undefined || publicKeyInput === null || publicKeyInput === '') {
    return makeFailure(
      'missing_public_key',
      'A trusted Ed25519 public key is required for offline receipt verification.',
      meta
    );
  }

  const keyIdHint =
    typeof receipt.keyId === 'string' && receipt.keyId.trim()
      ? receipt.keyId.trim()
      : typeof receipt.payload.keyId === 'string' && receipt.payload.keyId.trim()
        ? receipt.payload.keyId.trim()
        : undefined;

  let parsedKey;
  try {
    parsedKey = parseEd25519PublicKey(publicKeyInput, { keyId: keyIdHint });
  } catch (err) {
    return makeFailure(
      'invalid_public_key',
      sanitizeText(err?.message || 'Invalid Ed25519 public key.', secrets),
      meta
    );
  }

  // Enforce strict keyId binding whenever keyId is present in envelope, payload, or options.
  if (receipt.keyId !== undefined) {
    if (typeof receipt.keyId !== 'string' || receipt.keyId !== parsedKey.keyId) {
      return makeFailure(
        'key_id_mismatch',
        `Receipt keyId does not match trusted public key (${parsedKey.keyId}).`,
        { ...meta, keyId: parsedKey.keyId }
      );
    }
  }

  if (receipt.payload.keyId !== undefined) {
    if (typeof receipt.payload.keyId !== 'string' || receipt.payload.keyId !== parsedKey.keyId) {
      return makeFailure(
        'key_id_mismatch',
        `Receipt payload keyId does not match trusted public key (${parsedKey.keyId}).`,
        { ...meta, keyId: parsedKey.keyId }
      );
    }
    if (receipt.keyId !== undefined && receipt.keyId !== receipt.payload.keyId) {
      return makeFailure(
        'key_id_mismatch',
        'Receipt envelope keyId does not match payload keyId.',
        { ...meta, keyId: parsedKey.keyId }
      );
    }
  }

  if (options.expectedKeyId && parsedKey.keyId !== String(options.expectedKeyId).trim()) {
    return makeFailure(
      'expected_key_id_mismatch',
      `Trusted keyId (${parsedKey.keyId}) does not match expected keyId.`,
      { ...meta, keyId: parsedKey.keyId }
    );
  }

  const sigBuf = decodeEd25519Signature(receipt.signature);
  if (!sigBuf) {
    return makeFailure(
      'invalid_signature_encoding',
      'Receipt signature is not a valid 64-byte base64url, base64, or hex Ed25519 signature.',
      { ...meta, keyId: parsedKey.keyId }
    );
  }

  let canonicalPayload;
  try {
    canonicalPayload = canonicalJson(receipt.payload);
  } catch {
    return makeFailure(
      'unserializable_payload',
      'Receipt payload could not be canonically serialized for verification.',
      { ...meta, keyId: parsedKey.keyId }
    );
  }

  let sigOk = false;
  try {
    sigOk = cryptoVerify(
      null,
      Buffer.from(canonicalPayload, 'utf8'),
      parsedKey.keyObject,
      sigBuf
    );
  } catch {
    sigOk = false;
  }

  if (!sigOk) {
    return makeFailure(
      'signature_mismatch',
      'Ed25519 cryptographic signature verification failed (payload tampered or wrong public key).',
      { ...meta, keyId: parsedKey.keyId }
    );
  }

  // Optional cross-binding against an audit report when the receipt explicitly asserts matching fields.
  const report = isPlainObject(options.report) ? options.report : null;
  if (report) {
    if (
      typeof receipt.payload.mode === 'string' &&
      typeof report.mode === 'string' &&
      receipt.payload.mode !== report.mode
    ) {
      return makeFailure(
        'receipt_report_mismatch',
        `Receipt mode "${receipt.payload.mode}" does not match report mode "${report.mode}".`,
        { ...meta, keyId: parsedKey.keyId }
      );
    }
    if (
      typeof receipt.payload.probeRunId === 'string' &&
      typeof report.probeRunId === 'string' &&
      receipt.payload.probeRunId !== report.probeRunId
    ) {
      return makeFailure(
        'receipt_report_mismatch',
        'Receipt probeRunId does not match the audited probe run.',
        { ...meta, keyId: parsedKey.keyId }
      );
    }
    if (
      typeof receipt.payload.verdict === 'string' &&
      typeof report.verdict === 'string' &&
      receipt.payload.verdict !== report.verdict
    ) {
      return makeFailure(
        'receipt_report_mismatch',
        `Receipt verdict "${receipt.payload.verdict}" does not match report verdict "${report.verdict}".`,
        { ...meta, keyId: parsedKey.keyId }
      );
    }
    if (
      typeof receipt.payload.keyFingerprint === 'string' &&
      typeof report.keyFingerprint === 'string' &&
      receipt.payload.keyFingerprint.startsWith('sha256:') &&
      report.keyFingerprint.startsWith('sha256:') &&
      receipt.payload.keyFingerprint !== report.keyFingerprint
    ) {
      return makeFailure(
        'key_fingerprint_mismatch',
        'Receipt keyFingerprint does not match the audited API key fingerprint.',
        { ...meta, keyId: parsedKey.keyId }
      );
    }
  }

  // Optional max-age freshness check.
  if (typeof options.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs) && options.maxAgeMs > 0) {
    const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
    const issuedMs = meta.issuedAt ? Date.parse(meta.issuedAt) : NaN;
    if (Number.isNaN(issuedMs) || nowMs - issuedMs > options.maxAgeMs) {
      return makeFailure(
        'receipt_expired',
        'Receipt timestamp is missing or older than the allowed verification window.',
        { ...meta, keyId: parsedKey.keyId }
      );
    }
  }

  return {
    verified: true,
    status: 'verified',
    alg: 'Ed25519',
    keyId: parsedKey.keyId,
    publicKeyFingerprint: `ed25519:${parsedKey.keyId}`,
    receiptId: meta.receiptId,
    receiptType: meta.receiptType,
    issuedAt: meta.issuedAt,
    issuer: meta.issuer,
    reason: null,
    summary: `Ed25519 signature verified offline against key ${parsedKey.keyId}.`,
  };
}

/**
 * Boolean convenience wrapper for verifyReceipt().
 */
export function verifySignedReceipt(receipt, publicKeyInput, options = {}) {
  return verifyReceipt(receipt, publicKeyInput, options).verified;
}

/**
 * Load a signed receipt object from a JSON file path or raw JSON string.
 */
export function loadReceiptFromFileOrJson(input) {
  if (isPlainObject(input)) {
    return isPlainObject(input.receipt) && !input.signature ? input.receipt : input;
  }
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Missing receipt file path or JSON string');
  }
  const trimmed = input.trim();
  let rawJson;
  if (trimmed.startsWith('{')) {
    rawJson = trimmed;
  } else {
    const canStatPath = !trimmed.includes('\0') && !trimmed.includes('\n') && !trimmed.includes('\r');
    if (!canStatPath || !existsSync(trimmed)) {
      const hint = canStatPath && trimmed.length <= 160 ? `: ${trimmed}` : '';
      throw new Error(`Receipt file not found${hint}`);
    }
    rawJson = readFileSync(trimmed, 'utf8');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Receipt input is not valid JSON');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Receipt JSON must be an object');
  }
  if (isPlainObject(parsed.receipt) && !parsed.signature) {
    return parsed.receipt;
  }
  return parsed;
}

/**
 * Load a trusted Ed25519 public key from a file path (.pem, .json, .hex) or inline string.
 */
export function loadPublicKeyFromFileOrString(input) {
  if (input instanceof KeyObject || isPlainObject(input) || Buffer.isBuffer(input) || input instanceof Uint8Array) {
    return input;
  }
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Missing Ed25519 public key');
  }
  const trimmed = input.trim();
  rejectIfPrivateKeyPem(trimmed);

  if (
    trimmed.includes('BEGIN PUBLIC KEY') ||
    trimmed.startsWith('{') ||
    /^[0-9a-f]{64}$/i.test(trimmed)
  ) {
    return trimmed;
  }

  const canStatPath = !trimmed.includes('\0') && !trimmed.includes('\n') && !trimmed.includes('\r');
  if (canStatPath && existsSync(trimmed)) {
    const fileContent = readFileSync(trimmed, 'utf8').trim();
    rejectIfPrivateKeyPem(fileContent);
    return fileContent;
  }

  // Standard Base64 (44 chars with trailing '=') legitimately contains '/' in ~49% of 32-byte keys.
  if (decodeStrictBase64(trimmed, 32)) {
    return trimmed;
  }
  // Base64url (43 chars, no '/') is accepted when it contains no path separators.
  if (!trimmed.includes('/') && !trimmed.includes('\\') && decodeStrictBase64Url(trimmed, 32)) {
    return trimmed;
  }

  if (!canStatPath || trimmed.length > 160 || trimmed.includes('BEGIN ')) {
    throw new Error(
      'Unrecognized inline Ed25519 public key (expected SPKI PEM, 64-char hex, 32-byte base64/base64url, JWK, or file path)'
    );
  }
  throw new Error(`Public key file not found or unrecognized inline key: ${trimmed}`);
}
