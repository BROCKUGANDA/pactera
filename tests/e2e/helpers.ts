import { expect, type Locator, type Page } from "@playwright/test";

// Fill a controlled React input and verify the value stuck: on a cold dev
// server the first fill can land before hydration completes and be wiped by
// the initial render, so retry once if the value does not persist.
export async function fillByLabel(page: Page, label: string, value: string): Promise<Locator> {
  const locator = page.getByLabel(label);
  await locator.fill(value);
  try {
    await expect(locator).toHaveValue(value, { timeout: 3_000 });
  } catch {
    await locator.fill(value);
    await expect(locator).toHaveValue(value);
  }
  return locator;
}

export async function signIn(page: Page): Promise<void> {
  await page.goto("/signin");
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await fillByLabel(page, "Email", "amina@heliosgrid.demo");
  await fillByLabel(page, "Password", "pacterra-demo-2026");
  await page.getByRole("button", { name: /enter command centre/i }).click();
  await expect(page).toHaveURL(/\/command/);
}
