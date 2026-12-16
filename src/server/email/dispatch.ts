// Recipient resolution + notify entry points for domain flows.
// Contract for every caller: these helpers NEVER throw into the business
// flow — email is observability, not a transactional dependency. Wrap calls
// in `void` at call sites so requests never wait on Resend latency.

import { prisma } from "@/server/db";
import { sendBrandedEmail, type SendResult } from "@/server/email/send";
import type { EmailEventKey, EmailEventData } from "@/server/email/templates";

/** Format a 7-decimal XLM minor-unit integer for email display. */
export function formatXlmMinor(minor: string | bigint | number): string {
  try {
    const v = BigInt(minor.toString());
    const whole = v / 10_000_000n;
    const frac = (v % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
    return `${whole.toLocaleString("en-US")}${frac ? `.${frac}` : ""} XLM`;
  } catch {
    return `${minor} XLM`;
  }
}

type RecipientResult = Promise<SendResult>;
const SKIPPED: SendResult = { status: "skipped", error: "dispatch failed internally" };

function fire(p: Promise<SendResult>): RecipientResult {
  return p.catch((err) => {
    console.warn("[email:dispatch]", err instanceof Error ? err.message : err);
    return SKIPPED;
  });
}

export async function orgAdminEmails(orgId: string): Promise<string[]> {
  const memberships = await prisma.membership.findMany({
    where: { orgId, role: { in: ["OWNER", "ADMIN"] } },
    select: { user: { select: { email: true } } },
  });
  return memberships.map((m) => m.user.email);
}

export async function orgMemberEmails(orgId: string): Promise<string[]> {
  const memberships = await prisma.membership.findMany({
    where: { orgId },
    select: { user: { select: { email: true } } },
  });
  return memberships.map((m) => m.user.email);
}

export async function userEmail(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  return user?.email ?? null;
}

export interface AgreementPartyOrgIds {
  buyerOrgId: string;
  supplierOrgId: string;
  verifierOrgId: string | null;
}

export async function agreementPartyEmails(
  agreementId: string,
  audience: "buyer" | "supplier" | "verifier" | "all" | "counterparty-of"
): Promise<string[]> {
  const agreement = await prisma.agreement.findUnique({
    where: { id: agreementId },
    select: { buyerOrgId: true, supplierOrgId: true, verifierOrgId: true },
  });
  if (!agreement) return [];
  const orgs: string[] =
    audience === "buyer" ? [agreement.buyerOrgId]
    : audience === "supplier" ? [agreement.supplierOrgId]
    : audience === "verifier" ? (agreement.verifierOrgId ? [agreement.verifierOrgId] : [])
    : audience === "all" ? [agreement.buyerOrgId, agreement.supplierOrgId, ...(agreement.verifierOrgId ? [agreement.verifierOrgId] : [])]
    : []; // counterparty-of resolved by caller-supplied org filter below
  const lists = await Promise.all(orgs.map((o) => orgAdminEmails(o)));
  return [...new Set(lists.flat())];
}

/** Notify OWNER/ADMIN members of an org (owner events). */
export function notifyOrgAdmins(orgId: string, eventKey: EmailEventKey, data: EmailEventData): RecipientResult {
  return fire(orgAdminEmails(orgId).then((emails) => sendBrandedEmail({ eventKey, recipients: emails, data, orgId })));
}

/** Notify all members of an org. */
export function notifyOrgMembers(orgId: string, eventKey: EmailEventKey, data: EmailEventData): RecipientResult {
  return fire(orgMemberEmails(orgId).then((emails) => sendBrandedEmail({ eventKey, recipients: emails, data, orgId })));
}

/** Notify one user by id. */
export function notifyUser(userId: string, eventKey: EmailEventKey, data: EmailEventData, orgId?: string): RecipientResult {
  return fire(
    userEmail(userId).then((email) =>
      email ? sendBrandedEmail({ eventKey, recipients: [email], data, orgId }) : SKIPPED
    )
  );
}

/** Notify by raw email address (invites, payers). */
export function notifyEmail(email: string, eventKey: EmailEventKey, data: EmailEventData, orgId?: string): RecipientResult {
  return fire(sendBrandedEmail({ eventKey, recipients: [email], data, orgId }));
}

/** Notify agreement parties (buyer/supplier/verifier admins) per audience. */
export function notifyAgreementParties(
  agreementId: string,
  audience: "buyer" | "supplier" | "verifier" | "all",
  eventKey: EmailEventKey,
  data: EmailEventData
): RecipientResult {
  return fire(
    agreementPartyEmails(agreementId, audience).then((emails) =>
      sendBrandedEmail({ eventKey, recipients: emails, data, orgId: null })
    )
  );
}
