import crypto from 'node:crypto';

const CIPHER_ALGORITHM = 'aes-256-gcm';
const ENVELOPE_PREFIX = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const HKDF_SALT = Buffer.from('sidelineos-storage-s3:aes-256-gcm:salt:v1', 'utf8');
const HKDF_INFO = Buffer.from('storage-node-credentials', 'utf8');

let ephemeralFallbackSecret: Buffer | null = null;

export type EncryptionKeySource =
  | 'STORAGE_ENCRYPTION_KEY'
  | 'SESSION_SECRET'
  | 'EPHEMERAL_FALLBACK';

export interface CryptoEnv {
  STORAGE_ENCRYPTION_KEY?: string;
  SESSION_SECRET?: string;
}

function getFallbackSecret(): Buffer {
  if (!ephemeralFallbackSecret) {
    ephemeralFallbackSecret = crypto.randomBytes(32);
  }
  return ephemeralFallbackSecret;
}

export function detectEncryptionKeySource(
  env: CryptoEnv = process.env
): EncryptionKeySource {
  if (env.STORAGE_ENCRYPTION_KEY && env.STORAGE_ENCRYPTION_KEY.trim().length >= 16) {
    return 'STORAGE_ENCRYPTION_KEY';
  }
  if (env.SESSION_SECRET && env.SESSION_SECRET.trim().length >= 16) {
    return 'SESSION_SECRET';
  }
  return 'EPHEMERAL_FALLBACK';
}

/**
 * Leitet einen 256-Bit-AES-Schlüssel per HKDF-SHA256 aus `STORAGE_ENCRYPTION_KEY`
 * oder `SESSION_SECRET` ab. Bei unkonfigurierter Dev-/Testumgebung wird ein
 * sitzungslokaler In-Memory-Fallback verwendet (niemals fest codiert).
 */
export function deriveEncryptionKey(env: CryptoEnv = process.env): Buffer {
  const explicitKey = env.STORAGE_ENCRYPTION_KEY?.trim();
  const sessionSecret = env.SESSION_SECRET?.trim();
  const ikm =
    explicitKey && explicitKey.length >= 16
      ? Buffer.from(explicitKey, 'utf8')
      : sessionSecret && sessionSecret.length >= 16
        ? Buffer.from(sessionSecret, 'utf8')
        : getFallbackSecret();

  return Buffer.from(crypto.hkdfSync('sha256', ikm, HKDF_SALT, HKDF_INFO, 32));
}

/**
 * Verschlüsselt ein Klartext-Geheimnis mit AES-256-GCM und zufälligem 96-Bit-IV.
 * Ausgabeformat: `v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>`
 */
export function encryptSecret(plaintext: string, env: CryptoEnv = process.env): string {
  const key = deriveEncryptionKey(env);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(CIPHER_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [
    ENVELOPE_PREFIX,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

/**
 * Entschlüsselt ein mit `encryptSecret` erzeugtes AES-256-GCM-Geheimnis.
 */
export function decryptSecret(encoded: string, env: CryptoEnv = process.env): string {
  if (!encoded || typeof encoded !== 'string') {
    throw new Error('Verschlüsseltes Zugangsdatum fehlt.');
  }
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_PREFIX) {
    throw new Error('Ungültiges Verschlüsselungsformat für Storage-Zugangsdaten.');
  }

  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error('Beschädigter AES-256-GCM-Umschlag (IV oder Auth-Tag ungültig).');
  }

  const key = deriveEncryptionKey(env);
  const decipher = crypto.createDecipheriv(CIPHER_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  decipher.setAuthTag(authTag);

  try {
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString('utf8');
  } catch {
    throw new Error(
      'Zugangsdaten konnten nicht entschlüsselt werden. Prüfe SESSION_SECRET bzw. STORAGE_ENCRYPTION_KEY.'
    );
  }
}

/**
 * Maskiert einen Access Key für die sichere Anzeige im Frontend (Blueprint §6).
 * Gibt ausschließlich einen kurzen Präfix (und ggf. letzte 2 Zeichen) zurück.
 */
export function maskAccessKey(accessKey: string): string {
  const trimmed = accessKey.trim();
  if (!trimmed) return '••••';
  if (trimmed.length <= 4) return '••••';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}••••`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-2)}`;
}
