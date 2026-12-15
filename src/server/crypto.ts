import crypto from "node:crypto";

const KEY_CACHE = new Map<string, Buffer>();

function keyFor(secret: string): Buffer {
  let k = KEY_CACHE.get(secret);
  if (!k) {
    k = crypto.createHash("sha256").update(secret).digest();
    KEY_CACHE.set(secret, k);
  }
  return k;
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function hmacHex(secret: string, input: string): string {
  return crypto.createHmac("sha256", keyFor(secret)).update(input).digest("hex");
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

/** AES-256-GCM encryption for the DevVault (testnet key custody only). */
export function encryptSecret(plaintext: string, secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFor(secret), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
}

export function decryptSecret(payload: string, secret: string): string {
  const [ivB64, tagB64, dataB64] = payload.split(".");
  if (!ivB64 || !tagB64 || !dataB64) throw new Error("Malformed encrypted payload");
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFor(secret), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

/** Tamper-evident audit chaining: hash_n = sha256(seq | actor | action | resource | after | hash_{n-1}) */
export function auditChainHash(row: {
  seq: number;
  actorType: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  after: string;
  prevHash: string;
}): string {
  return sha256Hex(
    [
      row.seq,
      row.actorType,
      row.actorId,
      row.action,
      row.resourceType,
      row.resourceId,
      row.after,
      row.prevHash,
    ].join("|")
  );
}
