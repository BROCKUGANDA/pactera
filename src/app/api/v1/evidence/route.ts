import { route } from "@/server/api";
import {
  submitProofBundle,
  reviewBundle,
  openChallenge,
  resolveChallenge,
  verifyIntegrity,
  submitCorrectedEvidence,
} from "@/server/domains/evidence";
import { z } from "zod";

export const GET = route(async (ctx) => {
  const { listBundlesForOrg } = await import("@/server/domains/evidence");
  return { bundles: await listBundlesForOrg(ctx.orgId) };
}, { permission: "evidence.submit" });

export const POST = route(async (ctx) => {
  const input = await ctx.body(
    z.union([
      z.object({
        action: z.literal("submit_bundle"),
        obligationId: z.string(),
        bundleName: z.string().default(""),
        items: z.array(
          z.object({
            kind: z.enum(["ATTESTATION", "DOCUMENT", "INSPECTION", "SERIALS", "DECLARATION", "ACCEPTANCE"]),
            title: z.string().min(1).max(200),
            content: z.string().min(1).max(10000),
            requirementKey: z.string().min(1).max(64),
            // Optional document bytes (base64). Stored in the object store, not
            // the database; the DB keeps key + sha256 for integrity re-checks.
            document: z
              .object({
                filename: z.string().min(1).max(200),
                mime: z.string().max(120).default("application/octet-stream"),
                base64: z.string().min(1).max(700_000),
              })
              .optional(),
          })
        ).min(1).max(12),
      }),
      z.object({
        action: z.literal("review"),
        bundleId: z.string(),
        approve: z.boolean(),
        reason: z.string().max(1000).default(""),
      }),
      z.object({
        action: z.literal("challenge"),
        bundleId: z.string().optional(),
        evidenceId: z.string().optional(),
        reason: z.string().min(8).max(2000),
      }),
      z.object({
        action: z.literal("resolve_challenge"),
        challengeId: z.string(),
        uphold: z.boolean(),
        resolution: z.string().max(2000).default(""),
      }),
      z.object({
        action: z.literal("correct"),
        evidenceId: z.string(),
        content: z.string().min(1).max(10000),
        reason: z.string().min(3).max(1000),
      }),
    ])
  );

  switch (input.action) {
    case "submit_bundle": {
      const { action: _a, ...rest } = input;
      return submitProofBundle(rest, ctx.actor, ctx.ip);
    }
    case "review":
      return reviewBundle(input.bundleId, ctx.actor, { approve: input.approve, reason: input.reason }, ctx.ip);
    case "challenge":
      return openChallenge({ bundleId: input.bundleId, evidenceId: input.evidenceId, reason: input.reason }, ctx.actor);
    case "resolve_challenge":
      return resolveChallenge(input.challengeId, ctx.actor, input.uphold, input.resolution);
    case "correct":
      return submitCorrectedEvidence(input.evidenceId, input.content, input.reason, ctx.actor);
  }
}, { permission: "evidence.submit", rateLimit: { limit: 60, windowMs: 60000 } });

export const verifyRoute = route(async (ctx) => {
  return verifyIntegrity(ctx.params.id, ctx.orgId);
}, { permission: "evidence.submit" });
