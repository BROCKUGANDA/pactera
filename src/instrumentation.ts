// Next.js instrumentation — runs once at server startup.
// Preloads DevVault key registry so custodial testnet refs resolve after restart.
// OpenTelemetry/Sentry activation lives here too (env-gated, Phase 8).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV === "test") return;
  try {
    const { preloadDevKeys } = await import("@/server/stellar/network");
    await preloadDevKeys();
  } catch (err) {
    console.warn("[instrumentation] DevVault preload failed (keys resolve lazily on demand):", err);
  }

  // Observability (env-gated, optional packages): OpenTelemetry traces when
  // OTEL_EXPORTER_OTLP_ENDPOINT is set; Sentry when SENTRY_DSN is set. Variable
  // specifiers keep the build green without the optional packages installed.
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    try {
      const sdkSpec = "@opentelemetry/sdk-node";
      const autoSpec = "@opentelemetry/auto-instrumentations-node";
      const sdkMod = (await import(/* webpackIgnore: true */ sdkSpec)) as {
        NodeSDK: new (opts: Record<string, unknown>) => { start(): void };
      };
      const autoMod = (await import(/* webpackIgnore: true */ autoSpec)) as {
        getNodeAutoInstrumentations: () => unknown;
      };
      const sdk = new sdkMod.NodeSDK({ instrumentations: [autoMod.getNodeAutoInstrumentations()] });
      sdk.start();
    } catch (err) {
      console.warn("[instrumentation] OpenTelemetry start failed (continuing without traces):", err instanceof Error ? err.message : err);
    }
  }
  if (process.env.SENTRY_DSN) {
    try {
      const sentrySpec = "@sentry/node";
      const sentry = (await import(/* webpackIgnore: true */ sentrySpec)) as {
        init: (opts: Record<string, unknown>) => void;
      };
      sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 0.1 });
    } catch (err) {
      console.warn("[instrumentation] Sentry init failed (continuing without error reporting):", err instanceof Error ? err.message : err);
    }
  }
}
