// Fingerprint / face unlock using a device passkey and the WebAuthn PRF extension.
// The passkey produces a secret only after biometric verification; that secret wraps the
// vault data key on this device. The master password keeps working as before.

import * as db from './db.js';
import * as C from './crypto.js';

const KEY = 'bio';

export function supported() {
  return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create && window.isSecureContext);
}

export async function isEnabled() {
  return !!(await db.get(KEY));
}

export async function disable() {
  await db.del(KEY);
}

async function keyFromPrf(prf) {
  const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode('kasa/bio/v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function friendly(e) {
  if (e && e.name === 'NotAllowedError') return new Error('İşlem iptal edildi ya da süresi doldu.');
  if (e && e.name === 'InvalidStateError') return new Error('Bu cihazda zaten bir Kasa anahtarı var. Önce kapatıp tekrar dene.');
  return e instanceof Error ? e : new Error(String(e));
}

const UNSUPPORTED = 'Bu cihaz ya da tarayıcı parmak iziyle açmayı desteklemiyor. Android\'de güncel Chrome ile deneyebilirsin.';

async function evaluate(credId, salt) {
  let cred;
  try {
    cred = await navigator.credentials.get({
      publicKey: {
        challenge: C.randomBytes(32),
        allowCredentials: [{ type: 'public-key', id: credId }],
        userVerification: 'required',
        timeout: 60000,
        extensions: { prf: { eval: { first: salt } } },
      },
    });
  } catch (e) {
    throw friendly(e);
  }
  const out = cred.getClientExtensionResults().prf?.results?.first;
  if (!out) throw new Error(UNSUPPORTED);
  return new Uint8Array(out);
}

// wrap(aesKey) must return the wrapped data key (see store.wrapDataKey).
export async function enable(wrap) {
  if (!supported()) throw new Error(UNSUPPORTED);
  const salt = C.randomBytes(32);
  let cred;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Kasa', id: location.hostname },
        user: { id: C.randomBytes(16), name: 'Kasa', displayName: 'Kasa' },
        challenge: C.randomBytes(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        attestation: 'none',
        timeout: 60000,
        extensions: { prf: { eval: { first: salt } } },
      },
    });
  } catch (e) {
    throw friendly(e);
  }
  const ext = cred.getClientExtensionResults().prf;
  if (!ext || ext.enabled === false) throw new Error(UNSUPPORTED);
  const credId = new Uint8Array(cred.rawId);
  // Some authenticators return the PRF output at creation, others only on the first use.
  const prf = ext.results && ext.results.first ? new Uint8Array(ext.results.first) : await evaluate(credId, salt);
  const box = await wrap(await keyFromPrf(prf));
  await db.set(KEY, { credId: C.toB64(credId), salt: C.toB64(salt), box, createdAt: Date.now() });
}

export async function unlockKey() {
  const saved = await db.get(KEY);
  if (!saved) throw new Error('Parmak izi ile açma bu cihazda kurulu değil.');
  const prf = await evaluate(C.fromB64(saved.credId), C.fromB64(saved.salt));
  return { key: await keyFromPrf(prf), box: saved.box };
}
