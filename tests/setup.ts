// Test environment — an isolated SQLite database so tests never touch demo data.
process.env.DATABASE_URL = "file:./db/test.db";
process.env.SESSION_SECRET = "test-session-secret-for-pacterra-tests-32";
process.env.DATA_ENCRYPTION_KEY = "test-data-encryption-key-for-tests-32c";
// NODE_ENV is managed by vitest (set to "test" automatically)
process.env.STELLAR_NETWORK = "testnet";
