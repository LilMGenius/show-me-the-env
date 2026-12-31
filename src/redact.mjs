// Everything agenv writes about a run passes through here first: credential-named keys lose their
// values, strings shaped like a private key, a token or a planted canary are replaced by a label,
// and the home directory becomes {HOME}. A journal can then be read, shared or attached to an
// issue without carrying a secret or the machine's identity.
import { portable } from './canonical.mjs';

const SECRET_KEYS = /^(tokens?|password|passwd|secrets?|api[-_]?key|access[-_]?token|refresh[-_]?token|credentials?|private[-_]?key|authorization|cookie)$/i;
const SECRET_SHAPES = [
  ['private-key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END[^-]*-----|$)/g],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g],
  ['npm-token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['api-key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g],
  ['bearer', /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g],
  ['canary', /\bAGENV_CANARY_[A-Z0-9]{8,}\b/g],
  ['github-pat', /\bgithub_pat_\w{60,}/g],
  ['aws-key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['google-key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
];

export function redactString(s) {
  return SECRET_SHAPES.reduce((out, [label, shape]) => out.replace(shape, '[redacted:' + label + ']'), s);
}

// What a file that must never leave this machine looks like: by its name (a credential file) or by its text (a key or token).
// A file about to be copied or sent is checked here, so one place says what a secret looks like.
const SECRET_FILE_NAME = /(^|\/)(\.env(\..*)?|\.npmrc|\.netrc|auth\.json|credentials(\.\w+)?|id_(rsa|dsa|ecdsa|ed25519))$|\.(pem|key|p12|pfx|keystore|jks)$/i;

export function secretNamed(relativePath) {
  return SECRET_FILE_NAME.test(relativePath.replaceAll('\\', '/'));
}

// A path that says where secrets are kept: a folder or file named for secrets or credentials, or an environment file under any name
// (.envrc, .env-prod, prod.env). A copy leaves such a path out even when its text shows no key, since that is where a key would be.
const SECRET_PLACE = /(^|\/)[^/]*(secret|credential)[^/]*(\/|$)|(^|\/)(\.env[^/]*|[^/]+\.env)$/i;

export function secretPlaced(relativePath) {
  return SECRET_PLACE.test(relativePath.replaceAll('\\', '/'));
}

// String.search ignores the lastIndex a global pattern keeps, so one shape list serves both redaction and detection.
export function looksSecret(text) {
  return SECRET_SHAPES.some(([, shape]) => text.search(shape) !== -1);
}

// What a program printed after it was given a secret, with that secret taken out as it is and as JSON, a URL or base64 spell it.
export function redactValue(text, value) {
  const spellings = [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), Buffer.from(value).toString('base64')];
  return [...new Set(spellings)].filter(Boolean).sort((a, b) => b.length - a.length).reduce((out, s) => out.replaceAll(s, '[redacted:secret]'), text);
}

export function redact(value, home) {
  const walk = (v) => {
    if (typeof v === 'string') return redactString(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEYS.test(k) ? '[redacted:key]' : walk(x)]));
    return v;
  };
  return walk(portable(value, home));
}
