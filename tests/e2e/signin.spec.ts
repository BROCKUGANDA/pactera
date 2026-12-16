import { test, expect } from "@playwright/test";
import { fillByLabel, signIn } from "./helpers";

test("sign-in with demo credentials lands on the Command Centre", async ({ page }) => {
  await signIn(page);
  await expect(page.getByText(/escrow held|active agreements|Command/i).first()).toBeVisible();
});

test("wrong password shows an error and stays on sign-in", async ({ page }) => {
  await page.goto("/signin");
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await fillByLabel(page, "Email", "amina@heliosgrid.demo");
  await fillByLabel(page, "Password", "not-the-password-123");
  await page.getByRole("button", { name: /enter command centre/i }).click();
  await expect(page.getByText(/invalid email or password/i)).toBeVisible();
  await expect(page).toHaveURL(/\/signin/);
});
