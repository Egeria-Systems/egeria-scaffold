import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { parse } from "yaml";
import { expect, test } from "./application-test";
import { type BrowserContext, type Request } from "@playwright/test";

const expectedUrl = process.env.BOOKING_TEST_EXPECTED_URL ?? "";
const bookingMode = process.env.BOOKING_TEST_MODE;
if (bookingMode !== "link" && bookingMode !== "inline" && bookingMode !== "popup") {
  throw new Error("BOOKING_TEST_MODE:invalid");
}
const bookingContentSources = {
  "en-CA": new URL("../../content/en-CA/booking-calendly.yaml", import.meta.url),
  "fr-CA": new URL("../../content/fr-CA/booking-calendly.yaml", import.meta.url),
} as const;
type BookingLocale = keyof typeof bookingContentSources;
const locales: readonly BookingLocale[] = process.env.BOOKING_TEST_MULTILINGUAL === "true" ? ["en-CA", "fr-CA"] : ["en-CA"];
const configured = expectedUrl !== "";
const expectedRequestUrl = configured ? new URL(expectedUrl).href : "";
const schedulingDocument = '<!doctype html><html lang="en"><head><title>Synthetic scheduling</title><link rel="icon" href="data:,"></head><body><main>Synthetic scheduling document</main></body></html>';
const audits = new WeakMap<BrowserContext, Awaited<ReturnType<typeof controlProviders>>>();

function readUnavailableCopy(locale: BookingLocale): string {
  const content: unknown = parse(readFileSync(bookingContentSources[locale], "utf8"));
  const unavailable: unknown = typeof content === "object" && content !== null ? Reflect.get(content, "unavailable") : undefined;
  if (typeof unavailable !== "string" || unavailable.trim().length === 0) throw new Error("BOOKING_TEST_CONTENT_INVALID");
  return unavailable;
}

test.use({ serviceWorkers: "block" });

async function controlProviders(context: BrowserContext, baseURL: unknown, blockFrame = false) {
  if (typeof baseURL !== "string") throw new Error("BASE_URL_REQUIRED");
  const localOrigin = new URL(baseURL).origin;
  const requests: Request[] = [];
  const attempts: string[] = [];
  const unexpected: string[] = [];
  await context.route("**/*", async route => {
    const request = route.request();
    if (new URL(request.url()).origin === localOrigin) return route.fallback();
    attempts.push(request.url());
    if (configured && request.url() === expectedRequestUrl && request.isNavigationRequest()) {
      requests.push(request);
      if (blockFrame && request.frame().parentFrame() !== null) return route.abort("blockedbyclient");
      return route.fulfill({ status: 200, contentType: "text/html", body: schedulingDocument });
    }
    unexpected.push(request.url());
    return route.abort("blockedbyclient");
  });
  const audit = { requests, attempts, unexpected };
  audits.set(context, audit);
  return audit;
}

test.afterEach(async ({ context }, information) => {
  const audit = audits.get(context);
  if (audit === undefined) return;
  if (!process.env.CF_ACCESS_CLIENT_ID) await information.attach("provider-request-audit", { contentType: "application/json", body: JSON.stringify({ attempts: audit.attempts, unexpected: audit.unexpected }) });
  expect(audit.unexpected).toEqual([]);
  if (!configured) expect(audit.attempts).toEqual([]);
});

test("blocks an unexpected provider destination", async ({ browser, baseURL }, information) => {
  test.skip(!configured);
  if (typeof baseURL !== "string") throw new Error("BASE_URL_REQUIRED");
  const unexpectedDestination = new URL(expectedUrl);
  unexpectedDestination.pathname += "/unexpected";
  const context = await browser.newContext({ baseURL, serviceWorkers: "block" });
  try {
    const audit = await controlProviders(context, baseURL);
    const page = await context.newPage();
    const navigationRejected = await page.goto(unexpectedDestination.href).then(() => false, () => true);
    expect(navigationRejected).toBe(true);
    expect(audit.requests).toEqual([]);
    expect(audit.attempts).toEqual([unexpectedDestination.href]);
    expect(audit.unexpected).toEqual([unexpectedDestination.href]);
    await information.attach("unexpected-destination-request-audit", { contentType: "application/json", body: JSON.stringify({ attempts: audit.attempts, unexpected: audit.unexpected }) });
  } finally { await context.close(); }
});

for (const locale of locales) {
  const path = locales.length === 1 ? "./" : `/${locale}`;
  const unavailableCopy = readUnavailableCopy(locale);
  test.describe(locale, () => {
    test("unavailable booking stays local after interaction and at narrow width", async ({ openApplicationPage, page, context, baseURL }) => {
      test.skip(configured);
      await controlProviders(context, baseURL);
      await page.setViewportSize({ width: 320, height: 800 });
      await openApplicationPage(page, path);
      const section = page.getByTestId("booking-unavailable");
      await section.scrollIntoViewIfNeeded();
      const paragraph = section.locator("p");
      await expect(paragraph).toBeVisible();
      await expect(paragraph).toHaveText(unavailableCopy);
      await expect(section.locator("a, button, iframe, dialog")).toHaveCount(0);
      await expect(page.getByTestId("booking-link")).toHaveCount(0);
      await expect(page.getByTestId("booking-frame")).toHaveCount(0);
      await expect(page.getByTestId("booking-dialog")).toHaveCount(0);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      expect((await new AxeBuilder({ page }).include('[data-testid="booking-unavailable"]').withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
    });

    test("loads only through the configured interaction and preserves destination", async ({ openApplicationPage, page, context, baseURL }) => {
      test.skip(!configured);
      await page.setViewportSize({ width: 320, height: 200 });
      const audit = await controlProviders(context, baseURL);
      await openApplicationPage(page, path);
      const link = page.getByTestId("booking-link");
      await expect(link).toHaveAttribute("href", expectedUrl);
      await expect(page.getByTestId("booking-frame")).toHaveCount(0);
      expect(audit.requests).toHaveLength(0);
      if (bookingMode === "link") {
        await Promise.all([page.waitForURL(expectedRequestUrl), link.click()]);
        expect(audit.requests).toHaveLength(1);
        expect(audit.requests[0]?.frame()).toBe(page.mainFrame());
        return;
      }
      if (bookingMode === "inline") {
        await page.getByTestId("booking-inline-region").scrollIntoViewIfNeeded();
      } else {
        await link.focus();
        await page.keyboard.press("Enter");
        const dialog = page.getByTestId("booking-dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole("button")).toBeFocused();
        for (let index = 0; index < 3; index += 1) {
          await page.keyboard.press("Tab");
          // Browser UI may receive focus; the background document must remain inert.
          expect(await dialog.evaluate(element => !document.hasFocus() || element.contains(document.activeElement))).toBe(true);
        }
        await page.keyboard.press("Shift+Tab");
        await expect(dialog.getByRole("button")).toBeFocused();
      }
      await expect(page.getByTestId("booking-frame")).toHaveAttribute("src", expectedUrl);
      await expect.poll(() => audit.requests.length).toBeGreaterThan(0);
      if (bookingMode === "popup") {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("booking-dialog")).not.toBeVisible();
        await expect(page.getByTestId("booking-frame")).toHaveCount(0);
      }
    });

    test("ordinary navigation and unavailable copy survive without JavaScript", async ({ browser, baseURL, openApplicationPage, applicationTransport }, information) => {
      if (typeof baseURL !== "string") throw new Error("BASE_URL_REQUIRED");
      const context = await browser.newContext({ baseURL, javaScriptEnabled: false, serviceWorkers: "block" });
      try {
        await applicationTransport.installBrowserProtection(context);
        const audit = await controlProviders(context, baseURL);
        const page = await context.newPage();
        await openApplicationPage(page, path);
        await expect(page.getByTestId("booking-frame")).toHaveCount(0);
        if (configured) {
          const link = page.getByTestId("booking-link");
          await expect(link).toHaveAttribute("href", expectedUrl);
          await Promise.all([page.waitForURL(expectedRequestUrl), link.click()]);
          expect(audit.requests).toHaveLength(1);
          expect(audit.requests[0]?.frame()).toBe(page.mainFrame());
        } else {
          const section = page.getByTestId("booking-unavailable");
          await expect(section).toBeVisible();
          const paragraph = section.locator("p");
          await expect(paragraph).toBeVisible();
          await expect(paragraph).toHaveText(unavailableCopy);
          await expect(page.getByTestId("booking-link")).toHaveCount(0);
          expect(audit.attempts).toEqual([]);
        }
        expect(audit.unexpected).toEqual([]);
        if (!process.env.CF_ACCESS_CLIENT_ID) await information.attach("no-javascript-request-audit", { contentType: "application/json", body: JSON.stringify({ attempts: audit.attempts, unexpected: audit.unexpected }) });
      } finally { await context.close(); }
    });

    test("inline fallback works without IntersectionObserver", async ({ openApplicationPage, page, context, baseURL }) => {
      test.skip(!configured || bookingMode !== "inline");
      await controlProviders(context, baseURL);
      await page.addInitScript(() => Object.defineProperty(window, "IntersectionObserver", { configurable: true, value: undefined }));
      await openApplicationPage(page, path);
      await expect(page.getByTestId("booking-frame")).toHaveAttribute("src", expectedUrl);
      await page.getByTestId("booking-frame").scrollIntoViewIfNeeded();
      await expect.poll(() => audits.get(context)?.requests.length).toBeGreaterThan(0);
    });

    test("popup falls back to navigation without native modal support", async ({ openApplicationPage, page, context, baseURL }) => {
      test.skip(!configured || bookingMode !== "popup");
      const audit = await controlProviders(context, baseURL);
      await page.addInitScript(() => Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: undefined }));
      await openApplicationPage(page, path);
      await Promise.all([page.waitForURL(expectedRequestUrl), page.getByTestId("booking-link").click()]);
      expect(audit.requests).toHaveLength(1);
      expect(audit.requests[0]?.frame()).toBe(page.mainFrame());
    });

    test("blocked embeds preserve ordinary anchor navigation", async ({ openApplicationPage, page, context, baseURL }) => {
      test.skip(!configured || bookingMode === "link");
      const audit = await controlProviders(context, baseURL, true);
      await openApplicationPage(page, path);
      if (bookingMode === "inline") await page.getByTestId("booking-inline-region").scrollIntoViewIfNeeded();
      else await page.getByTestId("booking-link").click();
      await expect.poll(() => audit.requests.length).toBeGreaterThan(0);
      if (bookingMode === "popup") {
        await page.keyboard.press("Escape");
        await page.evaluate(() => Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: undefined }));
      }
      await Promise.all([page.waitForURL(expectedRequestUrl), page.getByTestId("booking-link").click()]);
      expect(audit.requests.at(-1)?.frame()).toBe(page.mainFrame());
    });

    test("configured booking fits 320px and passes selected axe checks", async ({ openApplicationPage, page, context, baseURL }) => {
      test.skip(!configured);
      await controlProviders(context, baseURL);
      await page.setViewportSize({ width: 320, height: 800 });
      await openApplicationPage(page, path);
      await page.getByTestId("booking-link").scrollIntoViewIfNeeded();
      if (bookingMode === "popup") await page.getByTestId("booking-link").click();
      const selector = bookingMode === "popup" ? '[data-testid="booking-dialog"]' : 'section[aria-labelledby="booking-heading"]';
      const section = page.locator(selector);
      await expect(section).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      expect(await section.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      const bounds = await section.boundingBox();
      expect(bounds?.x).toBeGreaterThanOrEqual(0);
      expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(320);
      expect((await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
    });
  });
}
