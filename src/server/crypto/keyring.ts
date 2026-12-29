import crypto from 'node:crypto';

export interface KeyringInit {
  activeKeyId: string;
  keys: Record<string, Buffer>;
}

const KEY_ID_PATTERN = /^[a-zA-Z0-9_-]{1,32}$/;

export function parseKeyMaterial(raw: string, keyId: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32 && b64.toString('base64') === trimmed.replace(/\s+/g, '')) {
    return b64;
  }
  throw new Error(
    `Invalid encryption key material for key '${keyId}'. Expected 64 hex chars (32 bytes) or 32-byte base64 string.`,
  );
}

/**
 * Multi-version AES-256-GCM Keyring supporting safe zero-downtime key rotation.
 *
 * Envelope formats:
 * - Current: `v2:<keyId>:<iv_b64>:<tag_b64>:<ciphertext_b64>` (keyId bound via GCM AAD)
 * - Legacy:  `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>` (mapped to legacyKeyId, default 'k1')
 *
 * Raw key bytes are NEVER exposed in logs, serialization, or API responses.
 */
export class Keyring {
  public readonly activeKeyId: string;
  private readonly keys: Map<string, Buffer>;
  private readonly legacyKeyId: string;

  constructor(init: KeyringInit, legacyKeyId = 'k1') {
    if (!KEY_ID_PATTERN.test(init.activeKeyId)) {
      throw new Error(`Invalid active key ID '${init.activeKeyId}'.`);
    }
    const entries = Object.entries(init.keys);
    if (entries.length === 0) {
      throw new Error('Keyring must contain at least one 32-byte encryption key.');
    }

    this.keys = new Map();
    for (const [id, key] of entries) {
      if (!KEY_ID_PATTERN.test(id)) {
        throw new Error(`Invalid key ID '${id}' in keyring.`);
      }
      if (!Buffer.isBuffer(key) || key.length !== 32) {
        throw new Error(`Key '${id}' must be exactly 32 bytes for AES-256-GCM.`);
      }
      this.keys.set(id, Buffer.from(key));
    }

    if (!this.keys.has(init.activeKeyId)) {
      throw new Error(`Active key ID '${init.activeKeyId}' is not present in the keyring.`);
    }

    this.activeKeyId = init.activeKeyId;
    this.legacyKeyId = legacyKeyId;
  }

  public static fromSingleKey(key: Buffer, keyId = 'k1'): Keyring {
    return new Keyring({ activeKeyId: keyId, keys: { [keyId]: key } }, keyId);
  }

  public static fromEnv(env: {
    keyringJson?: string;
    activeKeyId?: string;
    legacyMasterKey?: string;
    fallbackKey?: Buffer;
  }): { keyring: Keyring; isEphemeral: boolean } {
    if (env.keyringJson?.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(env.keyringJson);
      } catch {
        throw new Error('VANTA_KEYRING_JSON is not valid JSON.');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('VANTA_KEYRING_JSON must be a JSON object mapping key IDs to 32-byte hex/base64 keys.');
      }
      const keys: Record<string, Buffer> = {};
      for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof val !== 'string') {
          throw new Error(`Key '${id}' in VANTA_KEYRING_JSON must be a string.`);
        }
        keys[id] = parseKeyMaterial(val, id);
      }
      const activeKeyId = env.activeKeyId?.trim() || Object.keys(keys)[0]!;
      return { keyring: new Keyring({ activeKeyId, keys }, 'k1'), isEphemeral: false };
    }

    if (env.legacyMasterKey?.trim()) {
      const raw = env.legacyMasterKey.trim();
      const key = /^[0-9a-fA-F]{64}$/.test(raw)
        ? Buffer.from(raw, 'hex')
        : crypto.createHash('sha256').update(raw, 'utf8').digest();
      const id = env.activeKeyId?.trim() || 'k1';
      return { keyring: Keyring.fromSingleKey(key, id), isEphemeral: false };
    }

    if (env.fallbackKey) {
      return { keyring: Keyring.fromSingleKey(env.fallbackKey, 'k1'), isEphemeral: true };
    }

    throw new Error('No encryption key configured for Keyring.');
  }

  public listKeyIds(): string[] {
    return Array.from(this.keys.keys()).sort();
  }

  public hasKey(keyId: string): boolean {
    return this.keys.has(keyId);
  }

  public extractKeyId(ciphertext: string): string {
    const parts = ciphertext.split(':');
    if (parts[0] === 'v2' && parts.length === 5 && parts[1]) {
      return parts[1];
    }
    if (parts[0] === 'v1' && parts.length === 4) {
      return this.legacyKeyId;
    }
    throw new Error('Invalid encrypted secret envelope format.');
  }

  public encrypt(plaintext: string): { ciphertext: string; keyId: string } {
    const keyId = this.activeKeyId;
    const key = this.keys.get(keyId);
    if (!key) {
      throw new Error(`Active encryption key '${keyId}' is unavailable.`);
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    // Bind keyId as AAD so envelope key-ID tampering fails GCM verification
    cipher.setAAD(Buffer.from(`vanta:v2:${keyId}`, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      keyId,
      ciphertext: `v2:${keyId}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`,
    };
  }

  public decrypt(ciphertext: string): { plaintext: string; keyId: string } {
    const parts = ciphertext.split(':');
    if (parts[0] === 'v2' && parts.length === 5) {
      const keyId = parts[1]!;
      const key = this.keys.get(keyId);
      if (!key) {
        throw new Error(`Encryption key version '${keyId}' is missing from the active keyring.`);
      }
      const iv = Buffer.from(parts[2]!, 'base64');
      const tag = Buffer.from(parts[3]!, 'base64');
      const data = Buffer.from(parts[4]!, 'base64');
      if (iv.length !== 12 || tag.length !== 16) {
        throw new Error('Corrupted encrypted secret envelope (invalid IV or auth tag length).');
      }
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(`vanta:v2:${keyId}`, 'utf8'));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      return { plaintext, keyId };
    }

    if (parts[0] === 'v1' && parts.length === 4) {
      const keyId = this.legacyKeyId;
      const key = this.keys.get(keyId);
      if (!key) {
        throw new Error(`Legacy encryption key '${keyId}' is missing from the active keyring.`);
      }
      const iv = Buffer.from(parts[1]!, 'base64');
      const tag = Buffer.from(parts[2]!, 'base64');
      const data = Buffer.from(parts[3]!, 'base64');
      if (iv.length !== 12 || tag.length !== 16) {
        throw new Error('Corrupted legacy v1 secret envelope.');
      }
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      return { plaintext, keyId };
    }

    throw new Error('Invalid encrypted secret format.');
  }

  /**
   * Safety check: prevent exposing raw key material if accidentally logged/JSON-serialized.
   */
  public toJSON(): { activeKeyId: string; keyIds: string[] } {
    return { activeKeyId: this.activeKeyId, keyIds: this.listKeyIds() };
  }
}
