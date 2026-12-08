// @ts-check
/**
 * First visit: "Start price check" stays disabled until every requirement is met, and a
 * broken pricing schedule shows line-numbered errors that never echo cell values.
 */

import { readFileSync } from "node:fs";
import { EXPECTED_BID_B, expect, test } from "./support/fixtures.mjs";
import { openTenderLens } from "./support/tenderlens.mjs";

const BID_B_CSV_TEXT = readFileSync(new URL("../../data/bids/bid_B_goldline.csv", import.meta.url), "utf8");

/** @param {string} name @param {string} text */
const csvFile = (name, text) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text, "utf8") });

test("first visit: start is gated on tender details, the schedule file and the signed-schedule tick", async ({ page }) => {
  await openTenderLens(page);
  const view = page.locator("#view-first-visit");
  await expect(view).toBeVisible();
  const startButton = page.locator("#first-visit-start-button");
  const checklist = page.locator("#first-visit-start-checklist");
  await expect(startButton).toBeDisabled();
  for (const missing of ["Tender number", "Delivery town", "Bidder name", "Pricing schedule file", "Confirm it matches the signed schedule"]) {
    await expect(checklist).toContainText(missing);
  }

  await view.getByLabel("Tender number").fill("TEST/SCM/2026/001");
  await view.getByLabel("Delivery town").fill("Umzimvelo");
  await view.getByLabel("Bidder name").fill("Test Bidder");
  await expect(checklist).not.toContainText("Tender number");
  await expect(checklist).not.toContainText("Bidder name");
  await expect(startButton).toBeDisabled();

  await page.locator("#first-visit-schedule-file").setInputFiles(csvFile("bid_B_goldline.csv", BID_B_CSV_TEXT));
  await expect(page.locator("#first-visit-schedule-status")).toHaveText(`Loaded bid_B_goldline.csv · ${EXPECTED_BID_B.lines.length} lines`);
  // The file's own tender details replace what was typed.
  await expect(view.getByLabel("Tender number")).toHaveValue(EXPECTED_BID_B.tender.tenderNumber);
  await expect(checklist).not.toContainText("Pricing schedule file");
  await expect(checklist).toContainText("Confirm it matches the signed schedule");
  await expect(startButton).toBeDisabled();

  await view.getByLabel("I have checked that this file matches the bidder's signed pricing schedule").check();
  await expect(startButton).toBeEnabled();
  await expect(checklist).toBeHidden();

  // Clearing a required field disables it again.
  await view.getByLabel("Bidder name").fill("");
  await expect(startButton).toBeDisabled();
  await expect(checklist).toContainText("Bidder name");
});

test("CSV errors: line-numbered, no cell values echoed, start stays disabled", async ({ page }) => {
  await openTenderLens(page);
  const fileInput = page.locator("#first-visit-schedule-file");
  const errors = page.locator("#first-visit-schedule-errors");
  const startButton = page.locator("#first-visit-start-button");

  const brokenCsvText = BID_B_CSV_TEXT
    .replace("2,\"Mop, cotton, 400 g, with handle\",80,each,89.50", "2,\"Mop, cotton, 400 g, with handle\",80,each,abc-price")
    .replace(",200,box,168.00", ",,box,168.00");
  expect(brokenCsvText).not.toBe(BID_B_CSV_TEXT);
  await fileInput.setInputFiles(csvFile("broken_schedule.csv", brokenCsvText));
  await expect(errors).toBeVisible();
  await expect(errors).toContainText("broken_schedule.csv couldn't be loaded");
  const errorItems = errors.locator("li");
  await expect(errorItems).toHaveCount(2);
  await expect(errorItems.nth(0)).toContainText("Row 9:");
  await expect(errorItems.nth(1)).toHaveText("Row 10: the quantity for line 3 is blank.");
  await expect(errors).not.toContainText("abc-price");
  await expect(errors).not.toContainText(EXPECTED_BID_B.tender.bidderName);
  await expect(startButton).toBeDisabled();
  await expect(page.locator("#first-visit-start-checklist")).toContainText("Pricing schedule file");

  await fileInput.setInputFiles(csvFile("empty.csv", ""));
  await expect(errorItems).toHaveCount(1);
  await expect(errorItems.first()).toHaveText("The file is empty. Upload the bidder's filled-in pricing schedule.");

  await fileInput.setInputFiles(csvFile("no_header.csv", "tender_number,X\r\n1,Bucket,120,each,10.00"));
  await expect(errorItems.first()).toContainText("Couldn't find the header row");
  await expect(startButton).toBeDisabled();

  // A valid file clears the errors.
  await fileInput.setInputFiles(csvFile("bid_B_goldline.csv", BID_B_CSV_TEXT));
  await expect(errors).toBeHidden();
});
