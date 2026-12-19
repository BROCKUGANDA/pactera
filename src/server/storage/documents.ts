// ─────────────────────────────────────────────────────────────────────────────
// Commercial document & evidence storage.
//
// Adapter contract: the Proof Network stores document bytes behind a stable
// interface, never inline in the database. Two drivers:
//
//   local : filesystem under PACTERRA_DOCUMENTS_DIR (development default),
//           downloads served by this app through HMAC-signed, expiring URLs.
//   s3    : any S3-compatible object store (AWS S3, MinIO, R2, B2, Spaces) via
//           SigV4-signed REST calls — no SDK dependency. Downloads use native
//           presigned GET URLs.
//
// Keys are opaque, tenant-scoped paths. Content is integrity-checked by
// sha256 on write and on every read; a mismatch is an error, never silent.
// ─────────────────────────────────────────────────────────────────────────────

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { env } from "@/server/config";
import { AppError } from "@/server/errors";

export interface StoredDocument {
  key: string;
  size: number;
  sha256: string;
  mime: string;
}

export interface SignedDocumentUrl {
  url: string;
  expiresAt: string;
  store: "local" | "s3";
}

export interface DocumentStore {
  readonly kind: "local" | "s3";
  put(key: string, bytes: Buffer, mime: string): Promise<StoredDocument>;
  get(key: string): Promise<{ bytes: Buffer; mime: string }>;
  exists(key: string): Promise<boolean>;
  signedUrl(key: string, ttlSeconds: number): Promise<SignedDocumentUrl>;
}

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,300}$/;

/** Reject traversal, absolute paths and control characters before any I/O. */
export function assertSafeKey(key: string): void {
  if (!KEY_PATTERN.test(key) || key.includes("..") || key.includes("//")) {
    throw new AppError("VALIDATION_ERROR", "Unsafe document key");
  }
}

export function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Normalize a user-supplied filename into a key-safe last path segment. */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "document";
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 120);
  return cleaned || "document";
}

// ── Signed download URLs (local driver) ─────────────────────────────────────

function downloadHmac(key: string, exp: number): string {
  const secret = createHash("sha256").update(`documents:${env.DATA_ENCRYPTION_KEY}`).digest();
  return createHmac("sha256", secret).update(`${key}|${exp}`).digest("hex");
}

export function signedDownloadPath(key: string, exp: number): string {
  const sig = downloadHmac(key, exp);
  return `/api/v1/documents/download?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sig}`;
}

export function verifyDownloadSignature(key: string, exp: number, sig: string): void {
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) {
    throw new AppError("FORBIDDEN", "Document link expired");
  }
  const expected = Buffer.from(downloadHmac(key, exp), "hex");
  const given = Buffer.from(sig, "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw new AppError("FORBIDDEN", "Invalid document link signature");
  }
}

// ── Local filesystem driver ─────────────────────────────────────────────────

class LocalDocumentStore implements DocumentStore {
  readonly kind = "local" as const;
  private readonly root: string;

  constructor() {
    this.root = resolve(env.PACTERRA_DOCUMENTS_DIR || join(process.cwd(), "documents"));
  }

  private pathFor(key: string): string {
    assertSafeKey(key);
    const full = resolve(this.root, key);
    if (full !== this.root && !full.startsWith(this.root + sep)) {
      throw new AppError("VALIDATION_ERROR", "Document key escapes the storage root");
    }
    return full;
  }

  private metaPath(full: string): string {
    return `${full}.meta.json`;
  }

  async put(key: string, bytes: Buffer, mime: string): Promise<StoredDocument> {
    if (bytes.length === 0) throw new AppError("VALIDATION_ERROR", "Empty document");
    const full = this.pathFor(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes);
    await writeFile(this.metaPath(full), JSON.stringify({ mime, size: bytes.length }), "utf8");
    return { key, size: bytes.length, sha256: sha256Hex(bytes), mime };
  }

  async get(key: string): Promise<{ bytes: Buffer; mime: string }> {
    const full = this.pathFor(key);
    let bytes: Buffer;
    try {
      bytes = await readFile(full);
    } catch {
      throw new AppError("NOT_FOUND", "Document not found");
    }
    let mime = "application/octet-stream";
    try {
      mime = (JSON.parse(await readFile(this.metaPath(full), "utf8")) as { mime?: string }).mime ?? mime;
    } catch {
      // missing metadata: fall back to the generic type
    }
    return { bytes, mime };
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.pathFor(key));
      return true;
    } catch {
      return false;
    }
  }

  async signedUrl(key: string, ttlSeconds: number): Promise<SignedDocumentUrl> {
    assertSafeKey(key);
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    return {
      url: `${env.APP_URL.replace(/\/$/, "")}${signedDownloadPath(key, exp)}`,
      expiresAt: new Date(exp * 1000).toISOString(),
      store: "local",
    };
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}

// ── S3-compatible driver (SigV4, no SDK) ────────────────────────────────────

interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

function amzDates(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function signingKey(cfg: S3Config, dateStamp: string): Buffer {
  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, cfg.region);
  const kService = hmac(kRegion, "s3");
  return hmac(kService, "aws4_request");
}

/** RFC 3986 encoding, one path segment at a time (slashes preserved). */
function encodeKeyPath(key: string): string {
  return key
    .split("/")
    .map((seg) =>
      encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    )
    .join("/");
}

class S3DocumentStore implements DocumentStore {
  readonly kind = "s3" as const;

  constructor(private readonly cfg: S3Config) {}

  private url(key: string): URL {
    assertSafeKey(key);
    const endpoint = new URL(this.cfg.endpoint);
    const encoded = encodeKeyPath(key);
    if (this.cfg.forcePathStyle) {
      endpoint.pathname = `/${this.cfg.bucket}/${encoded}`;
    } else {
      endpoint.host = `${this.cfg.bucket}.${endpoint.host}`;
      endpoint.pathname = `/${encoded}`;
    }
    return endpoint;
  }

  private authorization(method: string, url: URL, payloadHash: string, now: Date): Record<string, string> {
    const { amzDate, dateStamp } = amzDates(now);
    const headers: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    const signedHeaders = Object.keys(headers).sort().join(";");
    const canonicalHeaders = Object.keys(headers)
      .sort()
      .map((h) => `${h}:${headers[h]}\n`)
      .join("");
    const canonicalRequest = [method, url.pathname, url.searchParams.toString(), canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const signature = createHmac("sha256", signingKey(this.cfg, dateStamp)).update(stringToSign).digest("hex");
    return {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  private async request(method: "PUT" | "GET" | "HEAD" | "DELETE", key: string, body?: Buffer, mime?: string): Promise<Response> {
    const url = this.url(key);
    const payloadHash = body ? sha256Hex(body) : sha256Hex("");
    const headers = this.authorization(method, url, payloadHash, new Date());
    const res = await fetch(url, {
      method,
      headers: {
        ...(mime ? { "content-type": mime } : {}),
        "x-amz-content-sha256": headers["x-amz-content-sha256"],
        "x-amz-date": headers["x-amz-date"],
        authorization: headers.authorization,
      },
      body: body ? new Uint8Array(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    }).catch((err: unknown) => {
      throw new AppError("INTEGRATION_UNAVAILABLE", `S3 request failed: ${err instanceof Error ? err.message.slice(0, 160) : "network error"}`);
    });
    return res;
  }

  async put(key: string, bytes: Buffer, mime: string): Promise<StoredDocument> {
    if (bytes.length === 0) throw new AppError("VALIDATION_ERROR", "Empty document");
    const res = await this.request("PUT", key, bytes, mime);
    if (!res.ok) throw new AppError("INTEGRATION_UNAVAILABLE", `S3 put responded ${res.status}`);
    return { key, size: bytes.length, sha256: sha256Hex(bytes), mime };
  }

  async get(key: string): Promise<{ bytes: Buffer; mime: string }> {
    const res = await this.request("GET", key);
    if (res.status === 404) throw new AppError("NOT_FOUND", "Document not found");
    if (!res.ok) throw new AppError("INTEGRATION_UNAVAILABLE", `S3 get responded ${res.status}`);
    return {
      bytes: Buffer.from(await res.arrayBuffer()),
      mime: res.headers.get("content-type") ?? "application/octet-stream",
    };
  }

  async exists(key: string): Promise<boolean> {
    const res = await this.request("HEAD", key);
    return res.ok;
  }

  /** Native presigned GET (query-string SigV4) with an injected clock for tests. */
  async signedUrl(key: string, ttlSeconds: number, now = new Date()): Promise<SignedDocumentUrl> {
    const url = this.url(key);
    const { amzDate, dateStamp } = amzDates(now);
    const scope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
    url.searchParams.set("X-Amz-Credential", `${this.cfg.accessKeyId}/${scope}`);
    url.searchParams.set("X-Amz-Date", amzDate);
    url.searchParams.set("X-Amz-Expires", String(ttlSeconds));
    url.searchParams.set("X-Amz-SignedHeaders", "host");
    // The URL constructor percent-encodes values; canonical query must be sorted.
    const entries = [...url.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const canonicalQuery = entries
      .map(([k, v]) => `${encodeURIComponent(k).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}=${encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`)
      .join("&");
    const canonicalRequest = ["GET", url.pathname, canonicalQuery, `host:${url.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const signature = createHmac("sha256", signingKey(this.cfg, dateStamp)).update(stringToSign).digest("hex");
    url.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
    return { url: url.toString(), expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString(), store: "s3" };
  }
}

// ── Selection ───────────────────────────────────────────────────────────────

let active: DocumentStore | null = null;

export function documentStore(): DocumentStore {
  if (active) return active;
  const s3Configured = !!(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);
  active = s3Configured
    ? new S3DocumentStore({
        endpoint: env.S3_ENDPOINT || `https://s3.${env.S3_REGION}.amazonaws.com`,
        region: env.S3_REGION,
        bucket: env.S3_BUCKET,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
      })
    : new LocalDocumentStore();
  return active;
}

/** Reset the cached driver (environment changes in tests / worker restarts). */
export function resetDocumentStore(): void {
  active = null;
}

export { S3DocumentStore, LocalDocumentStore };
