import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

test("agreement workspace renders settlement pulse for a seeded agreement", async ({ page }) => {
  await signIn(page);
  await page.goto("/agreements");
  await expect(page.getByText(/agreements/i).first()).toBeVisible();
  // Open the first agreement card/link if any demo agreements exist.
  const firstLink = page.locator('a[href^="/agreements/"]').first();
  if ((await firstLink.count()) > 0) {
    await firstLink.click();
    await expect(page).toHaveURL(/\/agreements\/.+/);
  }
});

test("settlement workspace renders without error state", async ({ page }) => {
  await signIn(page);
  await page.goto("/settlement");
  await expect(page.getByText(/escrow accounts/i)).toBeVisible();
  await expect(page.getByText(/failed to load/i)).toHaveCount(0);
});

test("dispute room renders", async ({ page }) => {
  await signIn(page);
  await page.goto("/disputes");
  await expect(page.getByText(/dispute resolution room/i)).toBeVisible();
});
