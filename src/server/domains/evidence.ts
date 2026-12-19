// ─────────────────────────────────────────────────────────────────────────────
// Proof Network — evidence submission, integrity hashes, signatures, bundles,
// verification, challenges, corrections.
//
// Honest boundary (enforced in copy and data): a content hash proves document
// integrity against that hash. It does NOT prove real-world truth. Physical
// claims require accountable attestations from identified issuers and review.
// ─────────────────────────────────────────────────────────────────────────────

import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { emitEvent, EVENT_TOPICS } from "@/server/events";
import { sha256Hex, randomToken } from "@/server/crypto";
import { formatXlmMinor, notifyAgreementParties } from "@/server/email/dispatch";
import type { Actor } from "@/server/rbac";
import { OBLIGATION_TRANSITIONS } from "@/server/state-machines";
import { EvidenceRequirement } from "@/server/domains/agreements";
import { sorobanRail } from "@/server/stellar/executor";
import { keypairForRef } from "@/server/stellar/network";
import { documentStore, sanitizeFilename, sha256Hex as sha256BytesHex } from "@/server/storage/documents";

/** Max decoded document size accepted inline (base64 in a 1MB JSON body). */
export const MAX_DOCUMENT_BYTES = 512 * 1024;

export interface EvidenceDocumentInput {
  filename: string;
  mime: string;
  base64: string;
}

export interface SubmitEvidenceInput {
  obligationId: string;
  bundleName: string;
  items: {
    kind: "ATTESTATION" | "DOCUMENT" | "INSPECTION" | "SERIALS" | "DECLARATION" | "ACCEPTANCE";
    title: string;
    content: string;
    requirementKey: string;
    document?: EvidenceDocumentInput;
  }[];
}

/** Compute canonical evidence hash over (kind|title|requirementKey|content). */
export function evidenceHash(item: { kind: string; title: string; requirementKey: string; content: string }): string {
  return sha256Hex(`${item.kind}|${item.title}|${item.requirementKey}|${item.content}`);
}

/**
 * Sign the content hash with the org's custodial testnet attestation key when
 * one exists (signed attestations). Signature covers hash only — never secrets.
 */
async function signHash(hash: string, orgId: string): Promise<{ signature: string; signedBy: string }> {
  const ref = `attest_${orgId}`;
  try {
    const { keypairForRef } = await import("@/server/stellar/network");
    const kp = keypairForRef(ref);
    return { signature: Buffer.from(kp.sign(Buffer.from(hash, "hex"))).toString("base64"), signedBy: kp.publicKey() };
  } catch {
    return { signature: "", signedBy: "" };
  }
}

export async function submitProofBundle(input: SubmitEvidenceInput, actor: Actor, ip?: string): Promise<{
  bundleId: string; completeness: number; missingRequirements: string[];
}> {
  const obligation = await prisma.obligation.findUnique({
    where: { id: input.obligationId },
    include: { agreement: true },
  });
  if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
  const agreement = obligation.agreement;
  if (![agreement.orgId, agreement.supplierOrgId, agreement.verifierOrgId ?? ""].includes(actor.orgId)) {
    throw new AppError("TENANT_ISOLATION", "Not a participant of this agreement");
  }

  // Suppliers submit; verifiers may submit inspection evidence.
  if (actor.orgId !== agreement.supplierOrgId && actor.orgId !== agreement.verifierOrgId && actor.orgId !== agreement.orgId) {
    throw new AppError("TENANT_ISOLATION", "Only agreement participants may submit evidence");
  }
  const spec = OBLIGATION_TRANSITIONS.submitEvidence;
  if (!spec.from.includes(obligation.status)) {
    throw new AppError("STATE_TRANSITION_INVALID", `Obligation in state ${obligation.status} cannot accept evidence`);
  }

  const requirements = JSON.parse(obligation.evidenceReq || "[]") as EvidenceRequirement[];
  const providedKeys = new Set(input.items.map((i) => i.requirementKey));
  const missing = requirements.filter((r) => r.required && !providedKeys.has(r.key)).map((r) => r.key);
  const completeness = requirements.length === 0
    ? 100
    : Math.round((requirements.filter((r) => providedKeys.has(r.key)).length / requirements.length) * 100);

  const bundle = await prisma.proofBundle.create({
    data: {
      obligationId: obligation.id,
      name: input.bundleName || `Bundle ${randomToken(3)}`,
      status: missing.length === 0 ? "SUBMITTED" : "INCOMPLETE",
      completeness,
      submittedAt: missing.length === 0 ? new Date() : null,
    },
  });

  const createdRows: { id: string; contentHash: string }[] = [];
  for (const item of input.items) {
    const hash = evidenceHash(item);
    const sig = await signHash(hash, actor.orgId);
    // Optional document bytes go to the object store, never into the DB row:
    // the row keeps the key + sha256 so integrity is re-verifiable on download.
    let doc: { key: string; mime: string; size: number; sha256: string } | null = null;
    if (item.document) {
      const bytes = Buffer.from(item.document.base64, "base64");
      if (bytes.length === 0) throw new AppError("VALIDATION_ERROR", `Document "${item.document.filename}" is empty or not valid base64`);
      if (bytes.length > MAX_DOCUMENT_BYTES) {
        throw new AppError("VALIDATION_ERROR", `Document "${item.document.filename}" exceeds ${MAX_DOCUMENT_BYTES} bytes`);
      }
      const key = `evidence/${actor.orgId}/${randomToken(10)}/${sanitizeFilename(item.document.filename)}`;
      const stored = await documentStore().put(key, bytes, item.document.mime || "application/octet-stream");
      doc = { key: stored.key, mime: stored.mime, size: stored.size, sha256: stored.sha256 };
    }
    const row = await prisma.evidence.create({
      data: {
        bundleId: bundle.id,
        obligationId: obligation.id,
        kind: item.kind,
        title: item.title,
        content: item.content.slice(0, 10000),
        contentHash: hash,
        signature: sig.signature,
        issuerOrgId: actor.orgId,
        issuerUserId: actor.type === "USER" ? actor.id : null,
        requirementKey: item.requirementKey,
        status: "SUBMITTED",
        ...(doc ? { documentKey: doc.key, documentMime: doc.mime, documentSize: doc.size, documentHash: doc.sha256 } : {}),
      },
    });
    createdRows.push({ id: row.id, contentHash: row.contentHash });
  }

  // Soroban rail: mirror evidence state + anchor content hashes on-chain.
  // Best-effort additive proof — the DB bundle above is already persisted;
  // failures are logged and audited, never silently swallowed.
  if (agreement.executor === "soroban" && agreement.contractId) {
    try {
      const rail = sorobanRail();
      await rail.submitEvidence({
        agreementId: agreement.contractId,
        obligationKey: obligation.key,
        bundleRef: bundle.id,
      });
      const issuerKeypair = keypairForRef(`treasury_${actor.orgId}`);
      for (const row of createdRows) {
        const anchored = await rail.anchorEvidence({
          agreementId: agreement.contractId,
          obligationKey: obligation.key,
          bundleRef: bundle.id,
          issuerKeypair,
          contentHashHex: row.contentHash,
        });
        // Empty txHash + alreadyAnchored means the identical content hash was
        // anchored previously (idempotent re-sync) — keep any existing hash.
        if (anchored.txHash) {
          await prisma.evidence.update({
            where: { id: row.id },
            data: { anchorTxHash: anchored.txHash },
          });
        }
      }
    } catch (err) {
      console.warn("[evidence] soroban sync failed (DB bundle persisted):", err);
      await audit({
        orgId: actor.orgId, actor, action: "evidence.onchain_sync_failed",
        resourceType: "proof_bundle", resourceId: bundle.id,
        after: { obligation: obligation.key, error: err instanceof Error ? err.message.slice(0, 200) : "unknown" },
        ip,
      }).catch(() => undefined);
    }
  }

  await prisma.obligation.update({
    where: { id: obligation.id },
    data: { status: "EVIDENCE_SUBMITTED", statusReason: `Proof bundle submitted (completeness ${completeness}%)` },
  });

  await audit({
    orgId: actor.orgId, actor, action: "evidence.bundle_submitted",
    resourceType: "proof_bundle", resourceId: bundle.id,
    after: { obligation: obligation.key, items: input.items.length, completeness, missing },
    ip,
  });
  await emitEvent({
    topic: EVENT_TOPICS.evidenceSubmitted, orgId: agreement.orgId,
    aggregateType: "obligation", aggregateId: obligation.id,
    payload: { bundleId: bundle.id, completeness, missing, obligationKey: obligation.key },
  });
  const submittedData = {
    reference: agreement.reference,
    agreementTitle: agreement.title,
    agreementId: agreement.id,
    milestone: obligation.key,
    bundleReference: bundle.id,
  };
  void notifyAgreementParties(agreement.id, "buyer", "evidence.submitted", submittedData);
  if (agreement.verifierOrgId) {
    void notifyAgreementParties(agreement.id, "verifier", "evidence.submitted", submittedData);
  }
  return { bundleId: bundle.id, completeness, missingRequirements: missing };
}

export async function reviewBundle(bundleId: string, actor: Actor, decision: { approve: boolean; reason: string }, ip?: string): Promise<{ status: string }> {
  const bundle = await prisma.proofBundle.findUnique({
    where: { id: bundleId },
    include: { obligation: { include: { agreement: true, bundles: true } }, evidences: true },
  });
  if (!bundle) throw new AppError("NOT_FOUND", "Bundle not found");
  const agreement = bundle.obligation.agreement;
  // Buyer and designated verifier review; supplier cannot self-verify.
  if (![agreement.buyerOrgId, agreement.verifierOrgId ?? ""].includes(actor.orgId)) {
    throw new AppError("TENANT_ISOLATION", "Only the buyer or designated verifier may review evidence");
  }
  if (bundle.status !== "SUBMITTED" && bundle.status !== "INCOMPLETE") {
    throw new AppError("STATE_TRANSITION_INVALID", `Bundle in state ${bundle.status} cannot be reviewed`);
  }
  if (bundle.completeness < 100) {
    throw new AppError("SETTLEMENT_INELIGIBLE", `Bundle incomplete (${bundle.completeness}%) — missing required evidence`);
  }
  const openChallenges = await prisma.challenge.count({ where: { bundleId, status: "OPEN" } });
  if (openChallenges > 0) {
    throw new AppError("SETTLEMENT_INELIGIBLE", "Bundle has open challenges — resolve them first");
  }

  if (decision.approve) {
    await prisma.$transaction([
      ...bundle.evidences.map((e) =>
        prisma.evidence.update({
          where: { id: e.id },
          data: { status: "VERIFIED", verifiedById: actor.type === "USER" ? actor.id : null, decidedAt: new Date(), statusReason: decision.reason || "Verified" },
        })
      ),
      prisma.proofBundle.update({ where: { id: bundleId }, data: { status: "COMPLETE" } }),
      prisma.obligation.update({ where: { id: bundle.obligationId }, data: { status: "VERIFIED", statusReason: "Evidence verified by authorized reviewer" } }),
    ]);
    if (agreement.executor === "soroban" && agreement.contractId) {
      try {
        await sorobanRail().verifyObligation({
          verifierKeypair: keypairForRef(`treasury_${actor.orgId}`),
          agreementId: agreement.contractId,
          obligationKey: bundle.obligation.key,
        });
      } catch (err) {
        console.warn("[evidence] soroban verify sync failed (DB verification persisted):", err);
      }
    }
    await audit({
      orgId: actor.orgId, actor, action: "evidence.bundle_verified",
      resourceType: "proof_bundle", resourceId: bundleId,
      after: { obligation: bundle.obligation.key, reviewer: actor.id, reason: decision.reason },
      ip,
    });
    await emitEvent({
      topic: EVENT_TOPICS.evidenceVerified, orgId: agreement.orgId,
      aggregateType: "obligation", aggregateId: bundle.obligationId,
      payload: { bundleId, obligationKey: bundle.obligation.key },
    });
    void notifyAgreementParties(agreement.id, "supplier", "evidence.verified", {
      reference: agreement.reference,
      agreementTitle: agreement.title,
      agreementId: agreement.id,
      milestone: bundle.obligation.key,
      amount: formatXlmMinor(bundle.obligation.allocationMinor),
    });
    return { status: "COMPLETE" };
  }

  await prisma.$transaction([
    ...bundle.evidences.map((e) =>
      prisma.evidence.update({
        where: { id: e.id },
        data: { status: "REJECTED", decidedAt: new Date(), statusReason: decision.reason || "Rejected by reviewer" },
      })
    ),
    prisma.proofBundle.update({ where: { id: bundleId }, data: { status: "CHALLENGED" } }),
    prisma.obligation.update({ where: { id: bundle.obligationId }, data: { status: "IN_PROGRESS", statusReason: `Evidence rejected: ${decision.reason}` } }),
  ]);
  await audit({
    orgId: actor.orgId, actor, action: "evidence.bundle_rejected",
    resourceType: "proof_bundle", resourceId: bundleId,
    after: { obligation: bundle.obligation.key, reason: decision.reason },
    ip,
  });
  await emitEvent({
    topic: EVENT_TOPICS.evidenceRejected, orgId: agreement.orgId,
    aggregateType: "obligation", aggregateId: bundle.obligationId,
    payload: { bundleId, reason: decision.reason },
  });
  void notifyAgreementParties(agreement.id, "supplier", "evidence.rejected", {
    reference: agreement.reference,
    agreementTitle: agreement.title,
    agreementId: agreement.id,
    milestone: bundle.obligation.key,
    reason: decision.reason,
  });
  return { status: "CHALLENGED" };
}

export async function openChallenge(input: { bundleId?: string; evidenceId?: string; reason: string }, actor: Actor): Promise<{ id: string }> {
  const target = input.bundleId
    ? await prisma.proofBundle.findUnique({ where: { id: input.bundleId }, include: { obligation: { include: { agreement: true } } } })
    : input.evidenceId
      ? await prisma.evidence.findUnique({ where: { id: input.evidenceId }, include: { obligation: { include: { agreement: true } } } })
      : null;
  if (!target) throw new AppError("NOT_FOUND", "Challenge target not found");
  const agreement = (target as { obligation: { agreement: { buyerOrgId: string; supplierOrgId: string; orgId: string; verifierOrgId: string } } }).obligation.agreement;
  if (![agreement.buyerOrgId, agreement.supplierOrgId, agreement.verifierOrgId ?? "", agreement.orgId].includes(actor.orgId)) {
    throw new AppError("TENANT_ISOLATION", "Not a participant of this agreement");
  }
  if (!input.reason || input.reason.length < 8) {
    throw new AppError("VALIDATION_ERROR", "Challenge requires a substantive reason");
  }
  const challenge = await prisma.challenge.create({
    data: {
      bundleId: input.bundleId ?? null,
      evidenceId: input.evidenceId ?? null,
      openedByOrgId: actor.orgId,
      reason: input.reason,
    },
  });
  if (input.bundleId) {
    await prisma.proofBundle.update({ where: { id: input.bundleId }, data: { status: "CHALLENGED" } });
    await prisma.obligation.update({
      where: { id: (target as { obligationId: string }).obligationId },
      data: { status: "IN_REVIEW", statusReason: `Challenge opened: ${input.reason}` },
    });
  }
  await audit({
    orgId: actor.orgId, actor, action: "evidence.challenged",
    resourceType: "challenge", resourceId: challenge.id,
    after: { bundleId: input.bundleId, evidenceId: input.evidenceId, reason: input.reason },
  });
  await emitEvent({
    topic: EVENT_TOPICS.bundleChallenged, orgId: agreement.orgId,
    aggregateType: "bundle", aggregateId: input.bundleId ?? input.evidenceId ?? "",
    payload: { reason: input.reason },
  });
  return { id: challenge.id };
}

export async function resolveChallenge(challengeId: string, actor: Actor, uphold: boolean, resolution: string): Promise<{ status: string }> {
  const challenge = await prisma.challenge.findUnique({ where: { id: challengeId } });
  if (!challenge) throw new AppError("NOT_FOUND", "Challenge not found");
  if (challenge.status !== "OPEN") throw new AppError("STATE_TRANSITION_INVALID", "Challenge already resolved");
  const bundle = challenge.bundleId
    ? await prisma.proofBundle.findUnique({ where: { id: challenge.bundleId }, include: { obligation: { include: { agreement: true } } } })
    : null;
  // Resolve the agreement from the evidence itself when there is no bundle —
  // evidence-only challenges must be tenant-checked identically.
  let agreement = bundle?.obligation.agreement;
  if (!agreement && challenge.evidenceId) {
    const evidenceRow = await prisma.evidence.findUnique({
      where: { id: challenge.evidenceId },
      include: { obligation: { include: { agreement: true } } },
    });
    agreement = evidenceRow?.obligation.agreement;
  }
  if (!agreement) throw new AppError("NOT_FOUND", "Challenge target agreement not found");
  if (![agreement.buyerOrgId, agreement.verifierOrgId ?? "", agreement.orgId].includes(actor.orgId)) {
    throw new AppError("TENANT_ISOLATION", "Only buyer or verifier may resolve challenges");
  }
  await prisma.challenge.update({
    where: { id: challengeId },
    data: { status: uphold ? "UPHELD" : "WITHDRAWN", resolution, resolvedAt: new Date() },
  });
  if (bundle && !uphold) {
    await prisma.proofBundle.update({ where: { id: bundle.id }, data: { status: "SUBMITTED" } });
    await prisma.obligation.update({
      where: { id: bundle.obligationId },
      data: { status: "EVIDENCE_SUBMITTED", statusReason: "Challenge withdrawn — bundle back in review" },
    });
  }
  await audit({
    orgId: actor.orgId, actor, action: "evidence.challenge_resolved",
    resourceType: "challenge", resourceId: challengeId,
    after: { uphold, resolution },
  });
  return { status: uphold ? "UPHELD" : "WITHDRAWN" };
}

export async function verifyIntegrity(evidenceId: string, orgId: string): Promise<{
  hashValid: boolean; signatureValid: boolean | null; signerAddress: string | null;
  document: { attached: boolean; bytesValid: boolean | null; size: number; mime: string } | null;
}> {
  const evidence = await prisma.evidence.findUnique({ where: { id: evidenceId } });
  if (!evidence) throw new AppError("NOT_FOUND", "Evidence not found");
  const obligation = await prisma.obligation.findUnique({ where: { id: evidence.obligationId }, include: { agreement: true } });
  if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
  const agreement = obligation.agreement;
  if (![agreement.orgId, agreement.buyerOrgId, agreement.supplierOrgId, agreement.verifierOrgId ?? ""].includes(orgId)) {
    throw new AppError("TENANT_ISOLATION", "Evidence belongs to another agreement");
  }
  const hashValid = evidenceHash({
    kind: evidence.kind, title: evidence.title, requirementKey: evidence.requirementKey, content: evidence.content,
  }) === evidence.contentHash;

  let signatureValid: boolean | null = null;
  let signerAddress: string | null = null;
  if (evidence.signature && evidence.issuerOrgId) {
    try {
      const { keypairForRef } = await import("@/server/stellar/network");
      const kp = keypairForRef(`attest_${evidence.issuerOrgId}`);
      signerAddress = kp.publicKey();
      signatureValid = kp.verify(Buffer.from(evidence.contentHash, "hex"), Buffer.from(evidence.signature, "base64"));
    } catch {
      signatureValid = null;
    }
  }

  // Attached document bytes are re-hashed from the store: integrity is proven
  // against what is actually stored, not against the metadata row.
  let document: { attached: boolean; bytesValid: boolean | null; size: number; mime: string } | null = null;
  if (evidence.documentKey) {
    document = { attached: true, bytesValid: null, size: evidence.documentSize, mime: evidence.documentMime };
    try {
      const stored = await documentStore().get(evidence.documentKey);
      document.bytesValid = sha256BytesHex(stored.bytes) === evidence.documentHash;
    } catch {
      document.bytesValid = false; // unreadable document is a failed integrity check
    }
  }
  return { hashValid, signatureValid, signerAddress, document };
}

/**
 * Expiring download URL for an attached evidence document. Participants of the
 * agreement only; the URL itself is the capability (signed / presigned).
 */
export async function evidenceDocumentUrl(
  evidenceId: string,
  orgId: string,
  ttlSeconds = 300
): Promise<{ url: string; expiresAt: string; store: string; mime: string; size: number; sha256: string }> {
  const evidence = await prisma.evidence.findUnique({ where: { id: evidenceId } });
  if (!evidence) throw new AppError("NOT_FOUND", "Evidence not found");
  if (!evidence.documentKey) throw new AppError("NOT_FOUND", "No document attached to this evidence");
  const obligation = await prisma.obligation.findUnique({ where: { id: evidence.obligationId }, include: { agreement: true } });
  if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
  const agreement = obligation.agreement;
  if (![agreement.orgId, agreement.buyerOrgId, agreement.supplierOrgId, agreement.verifierOrgId ?? ""].includes(orgId)) {
    throw new AppError("TENANT_ISOLATION", "Evidence belongs to another agreement");
  }
  const signed = await documentStore().signedUrl(evidence.documentKey, ttlSeconds);
  return {
    url: signed.url,
    expiresAt: signed.expiresAt,
    store: signed.store,
    mime: evidence.documentMime,
    size: evidence.documentSize,
    sha256: evidence.documentHash,
  };
}

/** Bytes for a verified signed download (local driver serves these itself). */
export async function readStoredDocument(key: string): Promise<{ bytes: Buffer; mime: string }> {
  const stored = await documentStore().get(key);
  return stored;
}

export async function listBundlesForOrg(orgId: string) {
  const agreements = await prisma.agreement.findMany({
    where: { OR: [{ orgId }, { buyerOrgId: orgId }, { supplierOrgId: orgId }, { verifierOrgId: orgId }] },
    select: { id: true },
  });
  const ids = agreements.map((a) => a.id);
  return prisma.proofBundle.findMany({
    where: { obligation: { agreementId: { in: ids } } },
    include: {
      obligation: { include: { agreement: { select: { reference: true, title: true, orgId: true, buyerOrgId: true, supplierOrgId: true } } } },
      evidences: true,
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

export async function submitCorrectedEvidence(evidenceId: string, newContent: string, reason: string, actor: Actor): Promise<{ newEvidenceId: string }> {
  const original = await prisma.evidence.findUnique({ where: { id: evidenceId } });
  if (!original) throw new AppError("NOT_FOUND", "Evidence not found");
  const obligation = await prisma.obligation.findUnique({ where: { id: original.obligationId }, include: { agreement: true } });
  if (!obligation) throw new AppError("NOT_FOUND", "Obligation not found");
  if (original.issuerOrgId !== actor.orgId) {
    throw new AppError("TENANT_ISOLATION", "Only the issuing organization may correct its evidence");
  }
  const item = { kind: original.kind, title: `${original.title} (corrected)`, requirementKey: original.requirementKey, content: newContent };
  const hash = evidenceHash(item);
  const sig = await signHash(hash, actor.orgId);
  const corrected = await prisma.evidence.create({
    data: {
      bundleId: original.bundleId,
      obligationId: original.obligationId,
      kind: original.kind,
      title: item.title,
      content: newContent.slice(0, 10000),
      contentHash: hash,
      signature: sig.signature,
      issuerOrgId: actor.orgId,
      issuerUserId: actor.type === "USER" ? actor.id : null,
      requirementKey: original.requirementKey,
      status: "SUBMITTED",
      supersedesId: original.id,
    },
  });
  await prisma.evidence.update({
    where: { id: evidenceId },
    data: { status: "CORRECTED", statusReason: `Superseded by ${corrected.id}: ${reason}` },
  });
  await audit({
    orgId: actor.orgId, actor, action: "evidence.corrected",
    resourceType: "evidence", resourceId: corrected.id,
    after: { supersedes: original.id, reason },
  });
  return { newEvidenceId: corrected.id };
}
