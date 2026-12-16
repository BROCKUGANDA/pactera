import { test, expect } from "@playwright/test";
import { fillByLabel } from "./helpers";

test("unauthenticated /command redirects to sign-in with next param", async ({ page }) => {
  await page.goto("/command");
  await expect(page).toHaveURL(/\/signin\?next=%2Fcommand/);
});

test("unauthenticated /agreements redirects to sign-in", async ({ page }) => {
  await page.goto("/agreements");
  await expect(page).toHaveURL(/\/signin\?next=%2Fagreements/);
});

test("next param is honored after sign-in", async ({ page }) => {
  await page.goto("/settlement");
  await expect(page).toHaveURL(/\/signin\?next=%2Fsettlement/);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await fillByLabel(page, "Email", "amina@heliosgrid.demo");
  await fillByLabel(page, "Password", "pacterra-demo-2026");
  await page.getByRole("button", { name: /enter command centre/i }).click();
  await expect(page).toHaveURL(/\/settlement/);
});
