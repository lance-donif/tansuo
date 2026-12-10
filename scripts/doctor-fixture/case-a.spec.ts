import { expect, test } from "@playwright/test";
import { getHelperMarker } from "#snippets/helper";

test("doctor snippet isolation A", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/sample.html");
    await page.locator("#snippet-input").fill(getHelperMarker());
    await page.locator("#apply-btn").click();
  });

  await test.step("S2", async () => {
    await expect(page.locator("#output")).toHaveText("doctor-marker-A");
  });
});
