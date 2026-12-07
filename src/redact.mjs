import { createHash } from 'node:crypto';

const GENERIC_KEY_PATTERNS = [
  /(authorization\s*[:=]\s*bearer\s+)[^\s"',;&]+/gi,
  /(x-api-key\s*[:=]\s*)[^\s"',;&]+/gi,
  /(api[_-]?key\s*[:=]\s*)[^\s"',;&]+/gi,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g,
];

/**
 * Produce a non-reversible short fingerprint of an API key for audit logs.
 * Never reveals any substring of the original secret.
 */
export function fingerprintSecret(secret) {
  if (typeof secret !== 'string' || secret.length === 0) {
    return null;
  }
  const digest = createHash('sha256').update(secret).digest('hex').slice(0, 12);
  return `sha256:${digest}`;
}

/**
 * Mask a secret without echoing any raw portion of it.
 */
export function redactSecret(secret) {
  if (typeof secret !== 'string' || secret.length === 0) {
    return '[EMPTY]';
  }
  return `[REDACTED len=${secret.length} ${fingerprintSecret(secret)}]`;
}

/**
 * Remove known secrets and common auth token patterns from arbitrary text.
 */
export function sanitizeText(input, secrets = []) {
  if (typeof input !== 'string') {
    return '';
  }
  let output = input;
  const uniqueSecrets = [...new Set(secrets.filter((s) => typeof s === 'string' && s.length >= 4))]
    .sort((a, b) => b.length - a.length);

  for (const secret of uniqueSecrets) {
    output = output.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      output = output.split(encoded).join('[REDACTED]');
    }
  }

  for (const pattern of GENERIC_KEY_PATTERNS) {
    output = output.replace(pattern, (...args) => {
      // If the regex has a capture group for the header prefix, preserve only the prefix.
      const prefix = typeof args[1] === 'string' ? args[1] : '';
      if (prefix && !args[0].startsWith('Bearer ') && !args[0].startsWith('sk-')) {
        return `${prefix}[REDACTED]`;
      }
      if (args[0].startsWith('Bearer ')) {
        return 'Bearer [REDACTED]';
      }
      return '[REDACTED]';
    });
  }

  return output;
}

/**
 * Strip embedded URL credentials and sensitive query parameters before logging.
 */
export function sanitizeUrl(rawUrl, secrets = []) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username) parsed.username = '';
    if (parsed.password) parsed.password = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (/key|token|secret|auth|sig/i.test(key)) {
        parsed.searchParams.set(key, 'REDACTED');
      }
    }
    return sanitizeText(parsed.toString(), secrets);
  } catch {
    return sanitizeText(String(rawUrl ?? ''), secrets);
  }
}

/**
 * Validate that a target URL uses http(s) and does not embed credentials.
 */
export function validateEndpointUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid endpoint URL: ${sanitizeUrl(rawUrl)}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported endpoint protocol "${parsed.protocol}"; expected http: or https:`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Endpoint URL must not embed credentials');
  }
  return parsed;
}
