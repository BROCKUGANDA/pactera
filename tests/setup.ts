// Test environment — an isolated SQLite database so tests never touch demo data.
process.env.DATABASE_URL = "file:./db/test.db";
process.env.SESSION_SECRET = "test-session-secret-for-pacterra-tests-32";
process.env.DATA_ENCRYPTION_KEY = "test-data-encryption-key-for-tests-32c";
process.env.WORKER_TOKEN = "test-worker-token-for-pacterra-tests-32ch";
// Valid-format testnet G... (public key only, generated for tests — no secret attached).
process.env.PLATFORM_TREASURY_ADDRESS = "GB6OEV5B72WHWGOPIKCA326YDX7DHQ6EPMPJ4OQCAPOJQSSCAVY6RGSU";
// NODE_ENV is managed by vitest (set to "test" automatically)
process.env.STELLAR_NETWORK = "testnet";
// Local document store in a disposable temp dir (never the repo tree).
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PACTERRA_DOCUMENTS_DIR = join(tmpdir(), "pacterra-test-documents");
