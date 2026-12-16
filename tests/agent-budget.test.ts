// F17 regression tests — agent budgets count the attempted amount, not
// just already-spent totals (spent + attempt > budget blocks).

import { describe, expect, it } from "vitest";
import { evaluateAgentPolicy, registerAgent, recordAgentSpend } from "@/server/domains/agents";
import { mkUserOrg } from "./fixtures";

async function mkBudgetAgent(dailyBudgetMinor: string) {
  const owner = await mkUserOrg("budget-owner", "Budget Owner Org");
  const agent = await registerAgent(
    {
      name: "budget agent",
      kind: "PROCUREMENT",
      policy: {
        maxTxAmountMinor: "10000000",
        dailyBudgetMinor,
        monthlyBudgetMinor: "100000000",
        approvedAssets: ["XLM"],
        approvedRecipients: [],
        permittedOperations: ["rfq.create"],
        approvalThresholdMinor: "9000000",
        requiresHumanApproval: false,
        expiresAt: null,
      },
    },
    owner.actor
  );
  return agent;
}

describe("agent budget enforcement (F17)", () => {
  it("blocks when spent + attempted amount exceeds the daily budget", async () => {
    const agent = await mkBudgetAgent("1000000");
    await recordAgentSpend(agent.id, "900000");

    const blocked = await evaluateAgentPolicy(agent.id, { operation: "rfq.create", amountMinor: "200000" });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reasons.some((r) => r.includes("Daily budget"))).toBe(true);

    const allowed = await evaluateAgentPolicy(agent.id, { operation: "rfq.create", amountMinor: "50000" });
    expect(allowed.allowed).toBe(true);
  });

  it("blocks a first attempt that alone exceeds the daily budget", async () => {
    const agent = await mkBudgetAgent("1000000");
    const decision = await evaluateAgentPolicy(agent.id, { operation: "rfq.create", amountMinor: "1000001" });
    expect(decision.allowed).toBe(false);
    expect(decision.reasons.some((r) => r.includes("Daily budget"))).toBe(true);
  });
});
