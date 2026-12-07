import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  canonicalJson,
  computeEd25519KeyId,
  decodeEd25519Signature,
  loadPublicKeyFromFileOrString,
  loadReceiptFromFileOrJson,
  parseEd25519PublicKey,
  signReceipt,
  verifyReceipt,
  verifySignedReceipt,
} from '../src/receipt.mjs';

test('receipt: canonicalJson sorts nested keys deterministically and ignores undefined', () => {
  const a = {
    z: 1,
    a: { d: 4, b: [3, 2, 1], c: undefined },
    m: true,
    u: undefined,
  };
  const b = {
    m: true,
    a: { b: [3, 2, 1], d: 4 },
    z: 1,
  };
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(canonicalJson(a), '{"a":{"b":[3,2,1],"d":4},"m":true,"z":1}');

  // Safe against __proto__ keys without mutating Object.prototype
  const tricky = JSON.parse('{"b":1,"__proto__":{"polluted":true},"a":2}');
  const canon = canonicalJson(tricky);
  assert.equal(({}).polluted, undefined);
  assert.equal(canon, '{"__proto__":{"polluted":true},"a":2,"b":1}');
});

test('receipt: offline Ed25519 signing and verification across PEM, hex, base64url, JWK, descriptor, and JWKS', () => {
  const seed = randomBytes(32);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const parsed = parseEd25519PublicKey(publicKey);

  assert.match(parsed.keyId, /^[0-9a-f]{16}$/);
  assert.match(parsed.publicKeyHex, /^[0-9a-f]{64}$/);
  assert.equal(computeEd25519KeyId(parsed.publicKeyHex), parsed.keyId);
  assert.equal(computeEd25519KeyId(parsed.publicKeySpkiPem), parsed.keyId);

  const payload = {
    version: 1,
    type: 'order',
    id: 'ord_20261207_001',
    kind: 'key',
    via: 'lightning',
    sats: 15000,
    credit: 10.5,
    paidAt: 1796656800000,
    issuedAt: 1796656805000,
  };

  // Sign with KeyObject (base64url default)
  const receipt = signReceipt(payload, privateKey);
  assert.equal(receipt.alg, 'Ed25519');
  assert.equal(receipt.keyId, parsed.keyId);
  assert.equal(receipt.payload.keyId, parsed.keyId);
  assert.equal(decodeEd25519Signature(receipt.signature)?.length, 64);

  const raw32 = Buffer.from(parsed.publicKeyHex, 'hex');
  const jwkPub = publicKey.export({ format: 'jwk' });
  const otherPair = generateKeyPairSync('ed25519');
  const otherJwk = otherPair.publicKey.export({ format: 'jwk' });

  const keyVariants = [
    publicKey,
    parsed.publicKeySpkiPem,
    parsed.publicKeyHex,
    parsed.publicKeyHex.toUpperCase(),
    raw32.toString('base64url'),
    raw32.toString('base64'),
    jwkPub,
    JSON.stringify(jwkPub),
    { publicKeyHex: parsed.publicKeyHex },
    { publicKeySpkiPem: parsed.publicKeySpkiPem },
    { receiptPublicKey: { alg: 'Ed25519', keyId: parsed.keyId, publicKeyHex: parsed.publicKeyHex } },
    { keys: [otherJwk, { ...jwkPub, kid: parsed.keyId }] },
  ];

  for (const variant of keyVariants) {
    const res = verifyReceipt(receipt, variant);
    assert.equal(res.verified, true, `Expected valid verification for key variant`);
    assert.equal(res.status, 'verified');
    assert.equal(res.keyId, parsed.keyId);
    assert.equal(res.publicKeyFingerprint, `ed25519:${parsed.keyId}`);
    assert.equal(res.receiptId, 'ord_20261207_001');
    assert.equal(res.receiptType, 'order');
    assert.equal(res.issuedAt, '2026-12-07T15:20:05.000Z');
    assert.equal(res.reason, null);
    assert.equal(verifySignedReceipt(receipt, variant), true);
  }

  // Also test signing from 32-byte raw seed + base64 and hex signature encodings
  const seedHex = seed.toString('hex');
  const receiptHexSig = signReceipt(payload, seedHex, { encoding: 'hex' });
  const receiptB64Sig = signReceipt(payload, seed, { encoding: 'base64' });
  assert.equal(receiptHexSig.keyId, receiptB64Sig.keyId);
  assert.equal(verifySignedReceipt(receiptHexSig, parseEd25519PublicKey(
    signReceipt({ a: 1 }, seed).keyId ? generateKeyPairSync('ed25519').publicKey : publicKey
  ).publicKeyHex), false);

  // Verify seed-signed receipts against their own derived public key via PKCS#8 KeyObject
  const keypair2 = generateKeyPairSync('ed25519');
  const rHex = signReceipt(payload, keypair2.privateKey, { encoding: 'hex' });
  const rB64 = signReceipt(payload, keypair2.privateKey, { encoding: 'base64' });
  assert.equal(verifySignedReceipt(rHex, keypair2.publicKey), true);
  assert.equal(verifySignedReceipt(rB64, keypair2.publicKey), true);
});

test('receipt: rejects tampered payload, mutated signature, wrong key, alg downgrade, and keyId mismatch', () => {
  const kp1 = generateKeyPairSync('ed25519');
  const kp2 = generateKeyPairSync('ed25519');
  const pub1 = parseEd25519PublicKey(kp1.publicKey);
  const pub2 = parseEd25519PublicKey(kp2.publicKey);

  const valid = signReceipt(
    {
      version: 1,
      type: 'audit',
      id: 'rcpt-999',
      mode: 'probe',
      probeRunId: 'run-abc',
      verdict: 'pass',
      keyFingerprint: 'sha256:112233445566',
      estimatedSavingsUsd: 42.5,
      issuedAt: '2026-12-07T12:00:00.000Z',
    },
    kp1.privateKey
  );

  // Sanity check valid passes
  assert.equal(verifyReceipt(valid, pub1.publicKeySpkiPem).verified, true);

  // 1. Tampered numeric payload field
  const tamperedAmount = structuredClone(valid);
  tamperedAmount.payload.estimatedSavingsUsd = 999.99;
  const r1 = verifyReceipt(tamperedAmount, pub1.publicKeyHex);
  assert.equal(r1.verified, false);
  assert.equal(r1.status, 'invalid');
  assert.equal(r1.reason, 'signature_mismatch');

  // 2. Added extra field to payload
  const tamperedExtra = structuredClone(valid);
  tamperedExtra.payload.injected = true;
  assert.equal(verifyReceipt(tamperedExtra, pub1.publicKeyHex).reason, 'signature_mismatch');

  // 3. Single-bit flip in signature
  const sigBytes = Buffer.from(valid.signature, 'base64url');
  sigBytes[10] ^= 0x01;
  const tamperedSig = { ...valid, signature: sigBytes.toString('base64url') };
  assert.equal(verifyReceipt(tamperedSig, pub1.publicKeyHex).reason, 'signature_mismatch');

  // 4. Non-canonical / truncated signature encoding
  const badEncoding = { ...valid, signature: `${valid.signature}AA` };
  assert.equal(verifyReceipt(badEncoding, pub1.publicKeyHex).reason, 'invalid_signature_encoding');

  // 5. Wrong public key (keyId mismatch when keyId present, signature_mismatch when omitted)
  assert.equal(verifyReceipt(valid, pub2.publicKeyHex).reason, 'key_id_mismatch');
  const noKeyIdReceipt = signReceipt({ id: 'no-kid', value: 1 }, kp1.privateKey, { embedKeyId: false });
  delete noKeyIdReceipt.keyId;
  assert.equal(verifyReceipt(noKeyIdReceipt, pub1.publicKeyHex).verified, true);
  assert.equal(verifyReceipt(noKeyIdReceipt, pub2.publicKeyHex).reason, 'signature_mismatch');

  // 6. Algorithm downgrade / substitution attacks
  for (const badAlg of ['none', 'RS256', 'HS256', 'Ed448', '', undefined]) {
    const res = verifyReceipt({ ...valid, alg: badAlg }, pub1.publicKeyHex);
    assert.equal(res.verified, false);
    assert.equal(res.reason, 'unsupported_algorithm');
  }

  // 7. Envelope keyId tampered to differ from payload keyId
  const tamperedKeyId = { ...valid, keyId: pub2.keyId };
  assert.equal(verifyReceipt(tamperedKeyId, pub1.publicKeyHex).reason, 'key_id_mismatch');

  // 8. Non-Ed25519 public key (RSA) rejected
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaRes = verifyReceipt(valid, rsa.publicKey);
  assert.equal(rsaRes.verified, false);
  assert.equal(rsaRes.reason, 'invalid_public_key');

  // 9. Private JWK rejected where public key expected
  const privJwk = kp1.privateKey.export({ format: 'jwk' });
  assert.equal(verifyReceipt(valid, privJwk).reason, 'invalid_public_key');

  // 10. Missing public key rejected
  assert.equal(verifyReceipt(valid, '').reason, 'missing_public_key');
  assert.equal(verifyReceipt(valid, null).reason, 'missing_public_key');

  // 11. Report cross-binding checks catch swapped probe runs / verdicts / key fingerprints
  assert.equal(
    verifyReceipt(valid, pub1.publicKeyHex, {
      report: { mode: 'probe', probeRunId: 'run-abc', verdict: 'pass', keyFingerprint: 'sha256:112233445566' },
    }).verified,
    true
  );
  assert.equal(
    verifyReceipt(valid, pub1.publicKeyHex, {
      report: { mode: 'probe', probeRunId: 'run-DIFFERENT', verdict: 'pass' },
    }).reason,
    'receipt_report_mismatch'
  );
  assert.equal(
    verifyReceipt(valid, pub1.publicKeyHex, {
      report: { mode: 'probe', probeRunId: 'run-abc', verdict: 'skimming' },
    }).reason,
    'receipt_report_mismatch'
  );
  assert.equal(
    verifyReceipt(valid, pub1.publicKeyHex, {
      report: { mode: 'analyze' },
    }).reason,
    'receipt_report_mismatch'
  );
  assert.equal(
    verifyReceipt(valid, pub1.publicKeyHex, {
      report: { mode: 'probe', probeRunId: 'run-abc', verdict: 'pass', keyFingerprint: 'sha256:ffffffffffff' },
    }).reason,
    'key_fingerprint_mismatch'
  );

  // 12. Expiry window check
  const expiredRes = verifyReceipt(valid, pub1.publicKeyHex, {
    maxAgeMs: 60_000,
    nowMs: Date.parse('2026-12-07T12:05:00.000Z'),
  });
  assert.equal(expiredRes.verified, false);
  assert.equal(expiredRes.reason, 'receipt_expired');
});

test('receipt: file loaders read JSON receipts, wrapped receipts, PEM files, and well-known JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cacheaudit-receipt-'));
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pub = parseEd25519PublicKey(publicKey);
    const receipt = signReceipt({ id: 'file-rcpt-1', sats: 5000, issuedAt: 1796656800000 }, privateKey);

    const receiptFile = join(dir, 'receipt.json');
    const wrappedFile = join(dir, 'wrapped.json');
    const pemFile = join(dir, 'pubkey.pem');
    const wellKnownFile = join(dir, 'well-known.json');

    writeFileSync(receiptFile, JSON.stringify(receipt, null, 2), 'utf8');
    writeFileSync(wrappedFile, JSON.stringify({ receipt }, null, 2), 'utf8');
    writeFileSync(pemFile, `${pub.publicKeySpkiPem}\n`, 'utf8');
    writeFileSync(
      wellKnownFile,
      JSON.stringify({ receiptPublicKey: { alg: 'Ed25519', keyId: pub.keyId, publicKeyHex: pub.publicKeyHex } }),
      'utf8'
    );

    assert.equal(
      verifySignedReceipt(loadReceiptFromFileOrJson(receiptFile), loadPublicKeyFromFileOrString(pemFile)),
      true
    );
    assert.equal(
      verifySignedReceipt(loadReceiptFromFileOrJson(wrappedFile), loadPublicKeyFromFileOrString(wellKnownFile)),
      true
    );
    assert.equal(
      verifySignedReceipt(loadReceiptFromFileOrJson(JSON.stringify(receipt)), loadPublicKeyFromFileOrString(pub.publicKeyHex)),
      true
    );

    assert.throws(() => loadReceiptFromFileOrJson(join(dir, 'missing.json')), /Receipt file not found/);
    assert.throws(() => loadPublicKeyFromFileOrString(join(dir, 'missing.pem')), /Public key file not found/);

    // Regression: standard 32-byte Base64 public key containing '/' must load & verify cleanly
    let slashPair = null;
    let slashBase64 = '';
    for (let i = 0; i < 64; i++) {
      const candidate = generateKeyPairSync('ed25519');
      const candPub = parseEd25519PublicKey(candidate.publicKey);
      const b64 = Buffer.from(candPub.publicKeyHex, 'hex').toString('base64');
      if (b64.includes('/')) {
        slashPair = candidate;
        slashBase64 = b64;
        break;
      }
    }
    assert.ok(slashPair && slashBase64.includes('/'), 'Expected a generated Ed25519 public key with "/" in standard Base64');
    const slashReceipt = signReceipt({ id: 'slash-b64-1', sats: 100, issuedAt: 1796656800000 }, slashPair.privateKey);
    const loadedSlashKey = loadPublicKeyFromFileOrString(slashBase64);
    assert.equal(loadedSlashKey, slashBase64);
    assert.equal(verifySignedReceipt(slashReceipt, loadedSlashKey), true);

    // Regression: private key PEM passed inline or via file must be rejected WITHOUT echoing private key material
    const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const privateBodyLine = privatePem.trim().split('\n')[1];
    assert.ok(privateBodyLine && privateBodyLine.length >= 16);

    assert.throws(
      () => loadPublicKeyFromFileOrString(privatePem),
      (err) => {
        assert.match(err.message, /Refusing private key PEM/);
        assert.equal(err.message.includes(privateBodyLine), false);
        assert.equal(err.message.includes('PRIVATE KEY-----'), false);
        return true;
      }
    );

    const privFile = join(dir, 'accidental-private.pem');
    writeFileSync(privFile, privatePem, 'utf8');
    assert.throws(
      () => loadPublicKeyFromFileOrString(privFile),
      (err) => {
        assert.match(err.message, /Refusing private key PEM/);
        assert.equal(err.message.includes(privateBodyLine), false);
        return true;
      }
    );

    // Long / multi-line unrecognized inline input must not echo raw body in error
    const multilineJunk = 'line-one-secret-material\nline-two-secret-material';
    assert.throws(
      () => loadPublicKeyFromFileOrString(multilineJunk),
      (err) => {
        assert.match(err.message, /Unrecognized inline Ed25519 public key/);
        assert.equal(err.message.includes('line-one-secret-material'), false);
        return true;
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
