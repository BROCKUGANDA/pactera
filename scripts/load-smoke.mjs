// Load smoke test — sequential + concurrent health checks with latency
// percentiles. Manual tool (not CI): run against a dev/prod server:
//   node scripts/load-smoke.mjs [baseUrl]   (default http://localhost:3000)

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const path = "/api/v1/public/health";

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function timedFetch() {
  const start = performance.now();
  const res = await fetch(`${base}${path}`);
  await res.text();
  return { ms: performance.now() - start, ok: res.ok };
}

async function main() {
  console.log(`load-smoke against ${base}${path}`);

  const sequential = [];
  for (let i = 0; i < 50; i++) sequential.push(await timedFetch());
  const seqSorted = sequential.map((r) => r.ms).sort((a, b) => a - b);
  console.log(
    `sequential 50: ok=${sequential.filter((r) => r.ok).length}/50 p50=${percentile(seqSorted, 50).toFixed(1)}ms p95=${percentile(seqSorted, 95).toFixed(1)}ms max=${seqSorted[seqSorted.length - 1].toFixed(1)}ms`
  );

  const concurrent = await Promise.all(Array.from({ length: 50 }, timedFetch));
  const conSorted = concurrent.map((r) => r.ms).sort((a, b) => a - b);
  console.log(
    `concurrent 50: ok=${concurrent.filter((r) => r.ok).length}/50 p50=${percentile(conSorted, 50).toFixed(1)}ms p95=${percentile(conSorted, 95).toFixed(1)}ms max=${conSorted[conSorted.length - 1].toFixed(1)}ms`
  );

  const failures = sequential.filter((r) => !r.ok).length + concurrent.filter((r) => !r.ok).length;
  if (failures > 0) {
    console.error(`SMOKE FAILED: ${failures} non-2xx responses`);
    process.exit(1);
  }
  console.log("SMOKE OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
