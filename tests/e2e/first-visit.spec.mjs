// @ts-check
/* global window -- used inside page.evaluate callbacks, which run in the browser */
/**
 * The first page, "Check a bid" (v2-01): the gold drop zone takes a CSV or .xlsx, the Excel and
 * CSV templates download, "Try a sample bid →" and the four route steps; a broken file shows
 * row-numbered errors under the zone that never echo cell values, and an old .xls is refused
 * with a clear message. The page stays put until a file loads.
 */

import { readFileSync } from "node:fs";
import { EXPECTED_BID_B, expect, TENDERLENS_ORIGIN, test } from "./support/fixtures.mjs";
import { BID_B_CSV_PATH, openTenderLens } from "./support/tenderlens.mjs";

const BID_B_CSV_TEXT = readFileSync(BID_B_CSV_PATH, "utf8");
/** The agreed step copy (plan "say it once"), as [title, text]. */
const ROUTE_STEPS = [
  ["The bidder's price list.", "Upload it. The tender details are read from the file."],
  ["Market suppliers quote.", "Each supplier's agent prices the same items."],
  ["Fixed rules set a fair range.", "Sensible defaults you can adjust."],
  ["Report and draft letter.", "Nothing is sent without your approval."],
];
/** The first bytes of an old binary Excel (OLE compound) file. */
const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);

/** @param {string} name @param {string} text */
const csvFile = (name, text) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text, "utf8") });

test("first page: drop zone for CSV or Excel, both templates, the sample bid and the four route steps", async ({ page }) => {
  await openTenderLens(page);
  const view = page.locator("#view-first-visit");
  await expect(view).toBeVisible();
  await expect(view.locator("h1")).toHaveText("Check the prices.Then decide.");
  await expect(view.locator(".drop-zone")).toContainText("Drop the bidder's price list here");
  await expect(page.locator("#first-visit-schedule-file")).toHaveAttribute("accept", ".csv,.xlsx");
  await expect(page.locator("#first-visit-sample-button")).toHaveText("Try a sample bid →");
  await expect(view.locator("#first-visit-schedule-errors")).toBeHidden();

  // The Excel template is a real workbook (a zip), the CSV template is the CSV one.
  const excelTemplateLink = view.getByRole("link", { name: "Download the Excel template" });
  await expect(excelTemplateLink).toHaveAttribute("download", "pricing_schedule_template.xlsx");
  const excelTemplate = await page.request.get(`${TENDERLENS_ORIGIN}/${await excelTemplateLink.getAttribute("href")}`);
  expect(excelTemplate.status()).toBe(200);
  expect((await excelTemplate.body()).subarray(0, 2).toString("latin1")).toBe("PK");
  const csvTemplateLink = view.getByRole("link", { name: "CSV template" });
  await expect(csvTemplateLink).toHaveAttribute("download", "pricing_schedule_template.csv");
  const csvTemplate = await page.request.get(`${TENDERLENS_ORIGIN}/${await csvTemplateLink.getAttribute("href")}`);
  expect(csvTemplate.status()).toBe(200);
  expect(await csvTemplate.text()).toContain("line,description,quantity,unit,unit_price_incl_vat");

  const steps = view.locator(".route__step");
  await expect(steps).toHaveCount(ROUTE_STEPS.length);
  for (const [stepIndex, [title, text]] of ROUTE_STEPS.entries()) {
    await expect(steps.nth(stepIndex).locator(".route__title")).toHaveText(title);
    await expect(steps.nth(stepIndex).locator(".route__text")).toHaveText(text);
  }

  // The shared top bar and footer.
  await expect(page.locator(".app-header__nav").getByRole("link", { name: "How it works" })).toBeVisible();
  await expect(page.locator(".app-header__nav").getByRole("link", { name: "Verify a report" })).toBeVisible();
  await expect(page.locator("#ai-model-button")).toBeVisible();
  await expect(page.locator(".app-footer")).toContainText("Decision support only. The committee decides.");
});

test("CSV errors: row-numbered, no cell values echoed, the first page stays", async ({ page }) => {
  await openTenderLens(page);
  const fileInput = page.locator("#first-visit-schedule-file");
  const errors = page.locator("#first-visit-schedule-errors");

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
  await expect(page.locator("#view-first-visit")).toBeVisible();
  await expect(page.locator("#view-ready")).toBeHidden();

  // One whole-file problem reads as a sentence, not a one-item list.
  await fileInput.setInputFiles(csvFile("empty.csv", ""));
  await expect(errors.locator(".file-errors__heading")).toHaveText("empty.csv couldn't be loaded.");
  await expect(errors.locator(".file-errors__message")).toHaveText("The file is empty. Upload the bidder's filled-in pricing schedule.");
  await expect(errorItems).toHaveCount(0);

  await fileInput.setInputFiles(csvFile("no_header.csv", "tender_number,X\r\n1,Bucket,120,each,10.00"));
  await expect(errors).toContainText("Couldn't find the header row");
  await expect(page.locator("#view-first-visit")).toBeVisible();

  // A valid file goes on to "Ready to check".
  await fileInput.setInputFiles(csvFile("bid_B_goldline.csv", BID_B_CSV_TEXT));
  await expect(page.locator("#view-ready")).toBeVisible();
  await expect(errors).toBeHidden();
});

test("an old Excel .xls is refused with a clear message, by name and by content", async ({ page }) => {
  await openTenderLens(page);
  const fileInput = page.locator("#first-visit-schedule-file");
  const errors = page.locator("#first-visit-schedule-errors");
  const expectedMessage =
    'This is an old Excel .xls file, a password-protected workbook or an .xlsb file, which TenderLens can\'t read. In Excel choose File > Save As > "Excel Workbook (.xlsx)" or "CSV UTF-8 (Comma delimited)", then upload that file.';

  await fileInput.setInputFiles({ name: "bid_B_goldline.xls", mimeType: "application/vnd.ms-excel", buffer: OLE_SIGNATURE });
  await expect(errors.locator(".file-errors__heading")).toHaveText("bid_B_goldline.xls couldn't be loaded.");
  await expect(errors.locator(".file-errors__message")).toHaveText(expectedMessage);
  await expect(errors.locator("li")).toHaveCount(0);
  await expect(page.locator("#view-ready")).toBeHidden();

  // An .xls renamed to .csv is still recognised by its content.
  await fileInput.setInputFiles({ name: "renamed.csv", mimeType: "text/csv", buffer: OLE_SIGNATURE });
  await expect(errors.locator(".file-errors__heading")).toHaveText("renamed.csv couldn't be loaded.");
  await expect(errors.locator(".file-errors__message")).toHaveText(expectedMessage);
  await expect(page.locator("#view-first-visit")).toBeVisible();
  expect(await page.evaluate(() => /** @type {any} */ (window).__tenderLens.store.getState().schedule)).toBeNull();
});
