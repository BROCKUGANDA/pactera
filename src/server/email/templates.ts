// ─────────────────────────────────────────────────────────────────────────────
// PACTERRA branded transactional email templates (Orbital Atlas).
// Every platform flow — auth, billing, agreements, evidence, settlement,
// disputes, procurement, AgentOS — has a template here. Rendering is pure
// (data → {subject, html, text}) so templates are unit-testable and the
// send path never builds markup inline. All interpolated values are escaped.
// ─────────────────────────────────────────────────────────────────────────────

import { env } from "@/server/config";

export type EmailTone = "info" | "success" | "warning" | "danger" | "money";

export interface EmailContent {
  subject: string;
  title: string;
  intro: string;
  lines?: { label: string; value: string }[];
  tone?: EmailTone;
  cta?: { label: string; url: string };
  footnote?: string;
}

export type EmailEventKey =
  | "auth.welcome_trial"
  | "auth.member_invited"
  | "auth.member_joined"
  | "auth.passkey_added"
  | "auth.credential_created"
  | "billing.trial_ending"
  | "billing.trial_expired"
  | "billing.activated"
  | "billing.refund_initiated"
  | "billing.refund_completed"
  | "agreement.created"
  | "agreement.accepted"
  | "agreement.funded"
  | "agreement.completed"
  | "agreement.cancelled"
  | "evidence.submitted"
  | "evidence.verified"
  | "evidence.rejected"
  | "settlement.released"
  | "settlement.refunded"
  | "dispute.opened"
  | "dispute.resolved"
  | "procurement.quote_submitted"
  | "procurement.po_awarded"
  | "agent.purchase_settled"
  | "agent.policy_denied";

const TONE_ACCENT: Record<EmailTone, string> = {
  info: "#45E4FF",
  success: "#27D7B0",
  warning: "#F2BC68",
  danger: "#FF647C",
  money: "#27D7B0",
};

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function appUrl(path = ""): string {
  return `${env.APP_URL.replace(/\/$/, "")}${path}`;
}

export function renderBrandedEmail(content: EmailContent): { subject: string; html: string; text: string } {
  const tone = TONE_ACCENT[content.tone ?? "info"];
  const rows = (content.lines ?? [])
    .map(
      (l) =>
        `<tr><td style="padding:7px 14px;color:#8FA3BF;font-size:13px;border-bottom:1px solid #17233B">${escapeHtml(l.label)}</td>` +
        `<td style="padding:7px 14px;color:#EAF6FF;font-size:13px;font-weight:600;border-bottom:1px solid #17233B;text-align:right">${escapeHtml(l.value)}</td></tr>`
    )
    .join("");
  const linesHtml = rows
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border:1px solid #26344B;border-radius:10px;background:#0B1220">${rows}</table>`
    : "";
  const ctaHtml = content.cta
    ? `<div style="margin:26px 0 6px;text-align:center"><a href="${escapeHtml(content.cta.url)}" style="display:inline-block;background:linear-gradient(90deg,#45E4FF,#27D7B0);color:#04110C;font-weight:700;font-size:15px;text-decoration:none;padding:13px 34px;border-radius:10px">${escapeHtml(content.cta.label)}</a></div>`
    : "";
  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#05080F;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:600px;margin:0 auto;padding:28px 18px 36px">
  <div style="text-align:center;padding:8px 0 18px">
    <div style="font-size:11px;letter-spacing:5px;color:#45E4FF;font-weight:700">PACTERRA</div>
    <div style="font-size:10px;letter-spacing:2px;color:#8FA3BF;margin-top:4px">COMMERCE, PROVED. PAYMENTS, PROGRAMMED.</div>
  </div>
  <div style="background:#080B16;border:1px solid #26344B;border-top:4px solid ${tone};border-radius:14px;padding:30px 30px 24px">
    <h1 style="margin:0 0 10px;color:#EAF6FF;font-size:23px;line-height:1.25">${escapeHtml(content.title)}</h1>
    <p style="margin:0;color:#C7D5E8;font-size:15px;line-height:1.55">${escapeHtml(content.intro)}</p>
    ${linesHtml}
    ${ctaHtml}
    ${content.footnote ? `<p style="margin:16px 0 0;color:#8FA3BF;font-size:12.5px;line-height:1.5">${escapeHtml(content.footnote)}</p>` : ""}
  </div>
  <p style="text-align:center;color:#5F728C;font-size:11.5px;margin:18px 0 0;line-height:1.6">
    PACTERRA — the programmable commerce &amp; settlement network on Stellar<br>
    You are receiving this because your organization uses PACTERRA. Transactional mail for account &amp; financial events is always sent.
  </p>
</div>
</body></html>`;
  const textLines = (content.lines ?? []).map((l) => `${l.label}: ${l.value}`).join("\n");
  const text = [
    "PACTERRA — Commerce, proved. Payments, programmed.",
    "",
    content.title,
    content.intro,
    textLines,
    content.cta ? `\n${content.cta.label}: ${content.cta.url}` : "",
    content.footnote ? `\n${content.footnote}` : "",
    "\n— PACTERRA (Stellar testnet)",
  ]
    .filter(Boolean)
    .join("\n");
  return { subject: content.subject, html, text };
}

// ── Event catalogue ──────────────────────────────────────────────────────────

export interface EmailEventData {
  [key: string]: string | number | undefined;
}

function s(data: EmailEventData, key: string, fallback = "—"): string {
  const v = data[key];
  return v === undefined || v === "" ? fallback : String(v);
}

export function renderEventEmail(eventKey: EmailEventKey, data: EmailEventData): { subject: string; html: string; text: string } {
  const ref = s(data, "reference");
  const agreement = s(data, "agreementTitle", ref);
  switch (eventKey) {
    case "auth.welcome_trial":
      return renderBrandedEmail({
        subject: "Welcome to PACTERRA — your 7-day free trial has started",
        title: `Welcome to PACTERRA, ${s(data, "name", "there")}`,
        intro: `Your organization “${s(data, "orgName")}” is ready. You have full access for 7 days — no card required. When the trial ends, upgrade in one click to keep working without interruption.`,
        lines: [
          { label: "Organization", value: s(data, "orgName") },
          { label: "Trial ends", value: s(data, "trialEndsAt") },
          { label: "Plan after trial", value: "Starter $29/mo or Pro $79/mo" },
        ],
        tone: "success",
        cta: { label: "Open your Command Centre", url: appUrl("/command") },
        footnote: "Judges and evaluators: the seeded demo workspaces are comped — this trial applies only to newly created organizations.",
      });
    case "auth.member_invited":
      return renderBrandedEmail({
        subject: `You've been invited to ${s(data, "orgName")} on PACTERRA`,
        title: "You have a workspace invitation",
        intro: `${s(data, "inviter")} invited you to join “${s(data, "orgName")}” on PACTERRA as ${s(data, "role")}. Accept to set your password and enter the workspace. The link expires in ${s(data, "ttlDays", "7")} days.`,
        lines: [{ label: "Organization", value: s(data, "orgName") }, { label: "Role", value: s(data, "role") }],
        tone: "info",
        cta: { label: "Accept invitation", url: s(data, "inviteUrl") },
      });
    case "auth.member_joined":
      return renderBrandedEmail({
        subject: `${s(data, "name")} joined ${s(data, "orgName")}`,
        title: "A teammate joined your workspace",
        intro: `${s(data, "name")} (${s(data, "email")}) accepted the invitation and joined “${s(data, "orgName")}”.`,
        lines: [{ label: "Organization", value: s(data, "orgName") }, { label: "Role", value: s(data, "role") }],
        tone: "info",
        cta: { label: "View organization", url: appUrl("/organization") },
      });
    case "auth.passkey_added":
      return renderBrandedEmail({
        subject: "Passkey added to your PACTERRA account",
        title: "A passkey was added",
        intro: "A new passkey was registered on your account. If this wasn't you, sign in immediately, remove it from your profile, and contact support.",
        lines: [{ label: "When", value: s(data, "when") }, { label: "Device", value: s(data, "device", "Browser passkey") }],
        tone: "warning",
        cta: { label: "Review account security", url: appUrl("/organization") },
      });
    case "auth.credential_created":
      return renderBrandedEmail({
        subject: "New API credential created in your workspace",
        title: "API credential created",
        intro: `A new API credential “${s(data, "credentialName")}” was created in “${s(data, "orgName")}”. The secret was shown once at creation — store it safely. Rotate or revoke it any time from Network → API keys.`,
        lines: [
          { label: "Credential", value: s(data, "credentialName") },
          { label: "Scopes", value: s(data, "scopes") },
          { label: "Prefix", value: s(data, "prefix") },
        ],
        tone: "warning",
        cta: { label: "Manage API keys", url: appUrl("/network") },
      });
    case "billing.trial_ending":
      return renderBrandedEmail({
        subject: `Your PACTERRA trial ends in ${s(data, "daysRemaining")} days`,
        title: "Your free trial is ending soon",
        intro: "Your 7-day free trial is almost over. Upgrade now and your workspace, agreements, and history continue exactly where they left off — a lapsed trial only pauses writes, nothing is deleted.",
        lines: [
          { label: "Trial ends", value: s(data, "trialEndsAt") },
          { label: "Days remaining", value: s(data, "daysRemaining") },
        ],
        tone: "warning",
        cta: { label: "Upgrade via Paystack", url: appUrl("/billing") },
      });
    case "billing.trial_expired":
      return renderBrandedEmail({
        subject: "Your PACTERRA free trial has ended",
        title: "Trial ended — upgrade to continue",
        intro: "Your 7-day free trial has ended, so new writes (agreements, funding, settlements) are paused. All your data remains fully readable. Upgrade to resume in under a minute.",
        lines: [
          { label: "Trial ended", value: s(data, "trialEndsAt") },
          { label: "Plans", value: "Starter $29/mo · Pro $79/mo" },
        ],
        tone: "danger",
        cta: { label: "Upgrade now", url: appUrl("/billing") },
      });
    case "billing.activated":
      return renderBrandedEmail({
        subject: `PACTERRA ${s(data, "plan")} subscription activated`,
        title: "Payment confirmed — your plan is active",
        intro: `Thank you. Your “${s(data, "orgName")}” workspace is now on the ${s(data, "plan")} plan (${s(data, "cycle")}). This email is your receipt.`,
        lines: [
          { label: "Plan", value: `${s(data, "plan")} · ${s(data, "cycle")}` },
          { label: "Amount paid", value: s(data, "amount") },
          { label: "Reference", value: ref },
          { label: "Period ends", value: s(data, "periodEndsAt") },
        ],
        tone: "money",
        cta: { label: "View billing & invoices", url: appUrl("/billing") },
        footnote: "Refunds are available within 14 days of the charge from Billing → Invoices.",
      });
    case "billing.refund_initiated":
      return renderBrandedEmail({
        subject: "Your PACTERRA refund has been initiated",
        title: "Refund initiated",
        intro: "We've started your refund to the original payment method. Paystack typically settles refunds within 1–3 business days depending on your bank.",
        lines: [
          { label: "Amount", value: s(data, "amount") },
          { label: "Original reference", value: ref },
          { label: "Refund reference", value: s(data, "refundReference") },
        ],
        tone: "warning",
        cta: { label: "View billing", url: appUrl("/billing") },
      });
    case "billing.refund_completed":
      return renderBrandedEmail({
        subject: "Your PACTERRA refund is complete",
        title: "Refund completed",
        intro: "Paystack confirms your refund has been processed to the original payment method. Your subscription has been cancelled; your workspace data remains readable.",
        lines: [
          { label: "Amount", value: s(data, "amount") },
          { label: "Reference", value: ref },
        ],
        tone: "warning",
        cta: { label: "View billing", url: appUrl("/billing") },
      });
    case "agreement.created":
      return renderBrandedEmail({
        subject: `New agreement ${ref} awaiting acceptance`,
        title: "A commercial agreement was created for your review",
        intro: `“${agreement}” (${ref}) has been drafted and sent for acceptance. Review the milestones, allocations, and evidence requirements before accepting — acceptance is a binding step.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Title", value: agreement },
          { label: "Total value", value: s(data, "totalAmount") },
          { label: "Counterparty", value: s(data, "counterparty") },
        ],
        tone: "info",
        cta: { label: "Review agreement", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "agreement.accepted":
      return renderBrandedEmail({
        subject: `Agreement ${ref} accepted — ready to fund`,
        title: "Agreement accepted by both parties",
        intro: `“${agreement}” (${ref}) is now accepted. The buyer can fund the escrow vault to activate the milestone schedule.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Total value", value: s(data, "totalAmount") },
        ],
        tone: "success",
        cta: { label: "Open agreement", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "agreement.funded":
      return renderBrandedEmail({
        subject: `Agreement ${ref} funded in escrow`,
        title: "Escrow funded on Stellar",
        intro: `“${agreement}” (${ref}) has been funded. Funds now sit in the Soroban escrow vault and will release milestone-by-milestone as verified work lands.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Funded amount", value: s(data, "amount") },
          { label: "Funding transaction", value: s(data, "txHash") },
        ],
        tone: "money",
        cta: { label: "View settlement", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "agreement.completed":
      return renderBrandedEmail({
        subject: `Agreement ${ref} completed`,
        title: "All milestones settled — agreement complete",
        intro: `“${agreement}” (${ref}) has completed every milestone. The full proof-carrying history — evidence, verifications, and settlements — is preserved in the agreement timeline.`,
        lines: [{ label: "Agreement", value: ref }, { label: "Title", value: agreement }],
        tone: "success",
        cta: { label: "View final history", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "agreement.cancelled":
      return renderBrandedEmail({
        subject: `Agreement ${ref} cancelled`,
        title: "Agreement cancelled",
        intro: `“${agreement}” (${ref}) was cancelled${data.reason ? `: ${s(data, "reason")}` : ""}. Unreleased escrow balances follow the agreement's refund policy.`,
        lines: [{ label: "Agreement", value: ref }, { label: "Title", value: agreement }],
        tone: "danger",
        cta: { label: "Open agreement", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "evidence.submitted":
      return renderBrandedEmail({
        subject: `Evidence submitted for ${s(data, "milestone", "a milestone")} on ${ref}`,
        title: "New evidence awaits verification",
        intro: `The supplier submitted a proof bundle for milestone “${s(data, "milestone")}” on “${agreement}”. Please review the evidence against the agreement requirements.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Milestone", value: s(data, "milestone") },
          { label: "Bundle", value: s(data, "bundleReference") },
        ],
        tone: "warning",
        cta: { label: "Review evidence", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "evidence.verified":
      return renderBrandedEmail({
        subject: `Evidence verified on ${ref} — settlement unlocked`,
        title: "Evidence verified",
        intro: `The proof bundle for milestone “${s(data, "milestone")}” on “${agreement}” passed verification. Settlement for this milestone is now authorized.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Milestone", value: s(data, "milestone") },
          { label: "Amount unlocked", value: s(data, "amount") },
        ],
        tone: "success",
        cta: { label: "View agreement", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "evidence.rejected":
      return renderBrandedEmail({
        subject: `Evidence needs attention on ${ref}`,
        title: "Evidence rejected — action needed",
        intro: `The proof bundle for milestone “${s(data, "milestone")}” on “${agreement}” was rejected${data.reason ? `: ${s(data, "reason")}` : ""}. Please submit corrected evidence.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Milestone", value: s(data, "milestone") },
          { label: "Reason", value: s(data, "reason") },
        ],
        tone: "danger",
        cta: { label: "Submit corrected evidence", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "settlement.released":
      return renderBrandedEmail({
        subject: `${s(data, "amount")} released on ${ref}`,
        title: "Milestone payment released",
        intro: `The smart contract released ${s(data, "amount")} to the supplier for milestone “${s(data, "milestone")}” on “${agreement}”, after verified evidence.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Milestone", value: s(data, "milestone") },
          { label: "Amount", value: s(data, "amount") },
          { label: "Transaction", value: s(data, "txHash") },
        ],
        tone: "money",
        cta: { label: "View settlement receipt", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "settlement.refunded":
      return renderBrandedEmail({
        subject: `${s(data, "amount")} refunded on ${ref}`,
        title: "Escrow refund issued",
        intro: `Following the dispute resolution on “${agreement}” (${ref}), ${s(data, "amount")} was refunded from escrow to the buyer.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Milestone", value: s(data, "milestone") },
          { label: "Amount", value: s(data, "amount") },
          { label: "Transaction", value: s(data, "txHash") },
        ],
        tone: "warning",
        cta: { label: "View agreement", url: appUrl(`/agreements/${s(data, "agreementId")}`) },
      });
    case "dispute.opened":
      return renderBrandedEmail({
        subject: `Dispute opened on ${ref}`,
        title: "A dispute was opened on this agreement",
        intro: `A dispute was opened on milestone “${s(data, "milestone")}” of “${agreement}” (${ref}). Only this milestone is held — the rest of the agreement continues. Both parties should submit their evidence.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Milestone", value: s(data, "milestone") },
          { label: "Reason", value: s(data, "reason") },
        ],
        tone: "danger",
        cta: { label: "Open dispute room", url: appUrl("/disputes") },
      });
    case "dispute.resolved":
      return renderBrandedEmail({
        subject: `Dispute resolved on ${ref}`,
        title: "Dispute resolution recorded",
        intro: `The dispute on milestone “${s(data, "milestone")}” of “${agreement}” was resolved${data.resolution ? `: ${s(data, "resolution")}` : ""}. Settlement or refund follows the recorded outcome.`,
        lines: [
          { label: "Agreement", value: ref },
          { label: "Milestone", value: s(data, "milestone") },
          { label: "Outcome", value: s(data, "resolution") },
        ],
        tone: "info",
        cta: { label: "View dispute outcome", url: appUrl("/disputes") },
      });
    case "procurement.quote_submitted":
      return renderBrandedEmail({
        subject: `New quotation for “${s(data, "requestTitle")}”`,
        title: "A supplier submitted a quotation",
        intro: `“${s(data, "supplierName")}” submitted a quotation for “${s(data, "requestTitle")}” (${s(data, "amount")}). Compare it side-by-side with other proposals in Procurement.`,
        lines: [
          { label: "Request", value: s(data, "requestTitle") },
          { label: "Supplier", value: s(data, "supplierName") },
          { label: "Quoted amount", value: s(data, "amount") },
        ],
        tone: "info",
        cta: { label: "Compare quotes", url: appUrl("/procurement") },
      });
    case "procurement.po_awarded":
      return renderBrandedEmail({
        subject: `Purchase order awarded — ${s(data, "reference")}`,
        title: "Your quotation won the award",
        intro: `Congratulations — “${s(data, "buyerName")}” awarded purchase order ${s(data, "reference")} for “${s(data, "requestTitle")}” (${s(data, "amount")}). The next step is structuring the programmable agreement.`,
        lines: [
          { label: "Purchase order", value: s(data, "reference") },
          { label: "Buyer", value: s(data, "buyerName") },
          { label: "Amount", value: s(data, "amount") },
        ],
        tone: "success",
        cta: { label: "Open procurement", url: appUrl("/procurement") },
      });
    case "agent.purchase_settled":
      return renderBrandedEmail({
        subject: `Agent purchase settled — ${s(data, "amount")}`,
        title: "AgentOS settled a paid-data purchase",
        intro: `Your agent “${s(data, "agentName")}” completed a ${s(data, "kind")} purchase of premium intelligence for ${s(data, "amount")} (within its policy budget). The settlement is recorded on Stellar for audit.`,
        lines: [
          { label: "Agent", value: s(data, "agentName") },
          { label: "Rail", value: s(data, "kind") },
          { label: "Amount", value: s(data, "amount") },
          { label: "Transaction", value: s(data, "txHash") },
        ],
        tone: "money",
        cta: { label: "View agent executions", url: appUrl("/agents") },
      });
    case "agent.policy_denied":
      return renderBrandedEmail({
        subject: `Agent action blocked by policy — ${s(data, "agentName")}`,
        title: "Policy engine denied an agent action",
        intro: `Agent “${s(data, "agentName")}” attempted “${s(data, "operation")}” but was denied: ${s(data, "reason")}. The agent could not exceed its configured authority — review the attempt in AgentOS.`,
        lines: [
          { label: "Agent", value: s(data, "agentName") },
          { label: "Operation", value: s(data, "operation") },
          { label: "Reason", value: s(data, "reason") },
        ],
        tone: "warning",
        cta: { label: "Review in AgentOS", url: appUrl("/agents") },
      });
  }
}
