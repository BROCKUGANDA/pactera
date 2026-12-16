// Sync prisma/schema.postgres.prisma from prisma/schema.prisma, replacing
// only the datasource provider (sqlite -> postgresql). Run after any schema
// change. Production deploys copy schema.postgres.prisma over schema.prisma
// in the deployment artifact, then `prisma db push` against DATABASE_URL.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "prisma", "schema.prisma"), "utf8");
if (!src.includes('provider = "sqlite"')) {
  console.error("sync-postgres-schema: expected provider = \"sqlite\" in prisma/schema.prisma");
  process.exit(1);
}
const out = src.replace('provider = "sqlite"', 'provider = "postgresql"');
writeFileSync(join(root, "prisma", "schema.postgres.prisma"), out);
console.log("wrote prisma/schema.postgres.prisma (provider=postgresql)");
