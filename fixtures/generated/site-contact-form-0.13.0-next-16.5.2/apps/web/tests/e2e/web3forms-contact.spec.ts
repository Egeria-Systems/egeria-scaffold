import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { parse } from "yaml";
import { expect, test, type OpenApplicationPage } from "./application-test";
import { type BrowserContext, type Page } from "@playwright/test";

type ContactLocale = "en-CA" | "fr-CA";
const project: unknown = parse(readFileSync(new URL("../../../../.egeria/project.yaml", import.meta.url), "utf8"));
const selected: unknown = typeof project === "object" && project !== null ? Reflect.get(project, "selectedCapabilities") : undefined;
if (!Array.isArray(selected) || !selected.every(capability => typeof capability === "string") || !selected.includes("contact-form-web3forms")) {
  throw new Error("CONTACT_TEST_PROJECT_INVALID");
}
const multilingual = selected.includes("multilingual");
const selectedLocales: readonly ContactLocale[] = multilingual ? ["en-CA", "fr-CA"] : ["en-CA"];

function contactWording(locale: ContactLocale) {
  const source = locale === "en-CA"
    ? new URL("../../content/en-CA/contact-form-web3forms.yaml", import.meta.url)
    : new URL("../../content/fr-CA/contact-form-web3forms.yaml", import.meta.url);
  const content: unknown = parse(readFileSync(source, "utf8"));
  const heading: unknown = typeof content === "object" && content !== null ? Reflect.get(content, "heading") : undefined;
  const unavailable: unknown = typeof content === "object" && content !== null ? Reflect.get(content, "unavailable") : undefined;
  if (typeof heading !== "string" || heading.trim() === "" || typeof unavailable !== "string" || unavailable.trim() === "") {
    throw new Error("CONTACT_TEST_WORDING_INVALID");
  }
  return { heading, unavailable };
}

const expectedAccessKey = process.env.CONTACT_TEST_EXPECTED_ACCESS_KEY ?? "";
const configured = expectedAccessKey !== "";
if (configured && !/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/u.test(expectedAccessKey)) {
  throw new Error("CONTACT_TEST_EXPECTED_ACCESS_KEY:invalid");
}

const expectedBookingUrl = process.env.BOOKING_TEST_EXPECTED_URL ?? "";
const expectedBookingRequestUrl = expectedBookingUrl === "" ? "" : new URL(expectedBookingUrl).href;
const syntheticToken = "synthetic-token";
const submissionFields = ["access_key", "email", "h-captcha-response", "message", "name", "subject"];
const audits = new WeakMap<BrowserContext, Awaited<ReturnType<typeof controlProviders>>>();
test.use({ serviceWorkers: "block" });
test.afterEach(async ({ context }, information) => {
  const audit = audits.get(context);
  if (audit === undefined) return;
  // Stop request producers before removing interception and drain route handlers.
  for (const page of context.pages()) await page.close();
  await context.unrouteAll({ behavior: "wait" });
  const postCount = audit.submitMethods.filter(method => method === "POST").length;
  if (!process.env.CF_ACCESS_CLIENT_ID) {
    await information.attach("provider-request-audit", {
      contentType: "application/json",
      body: JSON.stringify({
        attempts: audit.attempts, unexpected: audit.unexpected, submitMethods: audit.submitMethods,
        postCount, preflightCount: audit.submitMethods.filter(method => method === "OPTIONS").length,
        earlySubmitAttempts: audit.earlySubmitAttempts, submissions: audit.submissions,
      }),
    });
  }
  expect(audit.unexpected).toEqual([]);
  expect(audit.earlySubmitAttempts).toBe(0);
  // A failed wording assertion can precede submission. Successful journeys must
  // reach their intended interaction and retain the exact final count.
  if (information.status === "passed") expect(audit.submissionRequested).toBe(audit.expectedPostCount === 1);
  expect(postCount).toBe(audit.submissionRequested ? audit.expectedPostCount : 0);
  if (!configured) expect(audit.contactAttempts).toEqual([]);
  if (expectedBookingUrl === "") expect(audit.bookingAttempts).toEqual([]);
  if (!configured && expectedBookingUrl === "") expect(audit.attempts).toEqual([]);
});

async function controlProviders(page: Page, expectedPostCount: 0 | 1, outcome = "accepted") {
  const audit = {
    expectedPostCount,
    submissionRequested: false,
    earlySubmitAttempts: 0,
    submitMethods: [] as string[],
    submissions: [] as { recipientMatches: boolean; tokenMatches: boolean; sixFieldShapeMatches: boolean }[],
    scripts: [] as string[],
    unexpected: [] as string[],
    attempts: [] as string[],
    contactAttempts: [] as string[],
    bookingAttempts: [] as string[],
  };
  const baseURL = test.info().project.use.baseURL;
  if (typeof baseURL !== "string") throw new Error("BASE_URL_REQUIRED");
  const localOrigin = new URL(baseURL).origin;
  await page.context().route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === localOrigin) return route.fallback();
    const destination = url.origin + url.pathname;
    audit.attempts.push(destination);
    if (url.hostname === "calendly.com" || url.hostname === "www.calendly.com") audit.bookingAttempts.push(destination);
    if (expectedBookingUrl !== "" && url.href === expectedBookingRequestUrl && request.isNavigationRequest()) {
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><head><title>Synthetic booking</title><link rel="icon" href="data:,"></head><body><main>Synthetic booking</main></body></html>' });
    }
    if (url.origin === "https://js.hcaptcha.com" && url.pathname === "/1/api.js") {
      audit.contactAttempts.push(destination);
      audit.scripts.push(destination);
      if (outcome === "blocked") return route.abort();
      // Delivering a script does not mean the SDK is ready. No real provider executes.
      return route.fulfill({ contentType: "application/javascript", body: `
        window.contactTestReady = () => {
          window.hcaptcha = {
            render: (container, options) => {
              const button = document.createElement('button'); button.type = 'button';
              button.textContent = 'Synthetic challenge';
              button.onclick = () => options.callback(${JSON.stringify(syntheticToken)});
              container.appendChild(button); window.contactTestExpire = options['expired-callback'];
              return 'synthetic-widget';
            }, reset: () => {}, remove: () => {}
          };
          window.egeriaContactCaptchaReady();
        };
      ` });
    }
    if (url.href === "https://api.web3forms.com/submit") {
      audit.contactAttempts.push(destination);
      const method = request.method();
      audit.submitMethods.push(method);
      if (!audit.submissionRequested) audit.earlySubmitAttempts++;
      if (!configured || !audit.submissionRequested) {
        audit.unexpected.push(method + " " + destination);
        return route.abort();
      }
      if (method === "OPTIONS") {
        const headers = request.headers();
        const requestedHeaders = headers["access-control-request-headers"]?.split(",").map(header => header.trim().toLowerCase());
        if (headers.origin !== localOrigin || headers["access-control-request-method"] !== "POST" ||
            requestedHeaders?.length !== 1 || requestedHeaders[0] !== "content-type") {
          audit.unexpected.push(method + " " + destination);
          return route.abort();
        }
        return route.fulfill({ status: 204, headers: {
          "access-control-allow-origin": localOrigin, "access-control-allow-methods": "POST",
          "access-control-allow-headers": "content-type",
        } });
      }
      if (method !== "POST") {
        audit.unexpected.push(method + " " + destination);
        return route.abort();
      }
      let payload: unknown;
      try { payload = request.postDataJSON(); } catch { payload = undefined; }
      const fields = typeof payload === "object" && payload !== null && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
      const fieldNames = Object.keys(fields).sort();
      audit.submissions.push({
        recipientMatches: fields.access_key === expectedAccessKey,
        tokenMatches: fields["h-captcha-response"] === syntheticToken,
        sixFieldShapeMatches: fieldNames.length === submissionFields.length && fieldNames.every((name, index) => name === submissionFields[index]),
      });
      if (outcome === "unknown") return route.abort();
      return route.fulfill({
        status: outcome === "rate-limited" ? 429 : outcome === "rejected" ? 400 : 200,
        contentType: "application/json", headers: { "access-control-allow-origin": localOrigin },
        body: JSON.stringify({ success: outcome === "accepted", message: "PRIVATE_PROVIDER_MESSAGE" }),
      });
    }
    audit.unexpected.push(url.origin);
    return route.abort();
  });
  audits.set(page.context(), audit);
  return audit;
}

type ProviderAudit = Awaited<ReturnType<typeof controlProviders>>;

async function openHome(page: Page, openApplicationPage: OpenApplicationPage, locale: ContactLocale) {
  const path = multilingual ? `/${locale}` : "/";
  await openApplicationPage(page, path);
  expect(new URL(page.url()).pathname).toBe(path);
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

async function openForm(page: Page, openApplicationPage: OpenApplicationPage) {
  await openHome(page, openApplicationPage, "en-CA");
  const form = page.locator("#contact-form form");
  await expect(form).toBeVisible();
  await expect(page.locator("#contact-form h2")).toHaveText(contactWording("en-CA").heading);
  return form;
}
async function fill(page: Page) {
  await page.locator("#contact-name").fill("Synthetic visitor");
  await page.locator("#contact-email").fill("synthetic@example.invalid");
  await page.locator("#contact-message").fill("Controlled contact verification");
}
async function solve(page: Page, provider: ProviderAudit) {
  expect(provider.submitMethods).toEqual([]);
  await page.locator("#contact-captcha button").click();
  await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, "contactTestReady"))).toBe("function");
  await expect(page.getByRole("button", { name: "Synthetic challenge" })).toHaveCount(0);
  expect(provider.submitMethods).toEqual([]);
  await page.evaluate(() => Reflect.get(window, "contactTestReady")());
  expect(provider.submitMethods).toEqual([]);
  await page.getByRole("button", { name: "Synthetic challenge" }).click();
  expect(provider.submitMethods).toEqual([]);
}

function beginSubmission(provider: ProviderAudit) {
  expect(provider.submitMethods).toEqual([]);
  expect(provider.expectedPostCount).toBe(1);
  provider.submissionRequested = true;
}

async function expectSubmission(provider: ProviderAudit) {
  await expect.poll(() => provider.submissions.length).toBe(1);
  const [submission] = provider.submissions;
  expect(submission?.recipientMatches, "controlled contact recipient matches the independent expected key").toBe(true);
  expect(submission?.tokenMatches, "controlled contact carries the synthetic challenge token").toBe(true);
  expect(submission?.sixFieldShapeMatches, "controlled contact has the required six fields").toBe(true);
}

test.describe("configured contact", () => {
  test.skip(!configured);

test("explicit challenge, single submission, acknowledgement and accessible recovery", async ({ openApplicationPage, page }) => {
  const provider = await controlProviders(page, 1);
  const form = await openForm(page, openApplicationPage);
  expect(provider.scripts).toEqual([]);
  expect(provider.submitMethods).toEqual([]);
  await form.locator('button[type="submit"]').click();
  await expect(page.locator("#contact-name")).toBeFocused();
  await expect(page.locator("#contact-name")).toHaveAttribute("aria-invalid", "true");
  expect(provider.submitMethods).toEqual([]);
  await fill(page);
  for (const field of ["name", "email", "message"]) {
    await expect(page.locator(`#contact-${field}`)).toHaveAttribute("aria-invalid", "false");
  }
  await expect(page.locator("#contact-captcha-error")).toBeVisible();
  await solve(page, provider);
  await expect(page.locator("#contact-captcha-error")).toHaveCount(0);
  beginSubmission(provider);
  await form.evaluate(element => {
    element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await expectSubmission(provider);
  await expect(page.locator("#contact-form").getByRole("status")).toBeFocused();
  await expect(page.locator("#contact-name")).toHaveValue("");
  await expect(form).not.toContainText("PRIVATE_PROVIDER_MESSAGE");
  await expect(page.locator('#contact-form a[href="#contact"]')).toBeVisible();
  await expect(page.locator("#contact")).toBeVisible();
  expect((await new AxeBuilder({ page }).include("#contact-form").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  expect(provider.unexpected).toEqual([]);
});

for (const outcome of ["rejected", "rate-limited", "unknown"]) {
  test(`${outcome} preserves fields and requires a fresh challenge`, async ({ openApplicationPage, page }) => {
    const provider = await controlProviders(page, 1, outcome);
    const form = await openForm(page, openApplicationPage);
    await fill(page);
    await solve(page, provider);
    beginSubmission(provider);
    await form.locator('button[type="submit"]').click();
    await expectSubmission(provider);
    await expect(page.locator("#contact-form").getByRole("status")).toBeFocused();
    await expect(page.locator("#contact-message")).toHaveValue("Controlled contact verification");
    await form.locator('button[type="submit"]').click();
    await expect(page.locator("#contact-captcha")).toBeFocused();
    expect(provider.submissions).toHaveLength(1);
    expect(provider.unexpected).toEqual([]);
  });
}

test("blocked challenge fails closed with fallback and 320px reflow", async ({ openApplicationPage, page }) => {
  const provider = await controlProviders(page, 0, "blocked");
  await page.setViewportSize({ width: 320, height: 800 });
  const form = await openForm(page, openApplicationPage);
  await fill(page);
  await page.locator("#contact-captcha button").click();
  await form.locator('button[type="submit"]').click();
  await expect(page.locator("#contact-captcha")).toBeFocused();
  await page.locator('#contact-form a[href="#contact"]').click();
  await expect(page).toHaveURL(/#contact$/u);
  expect(provider.submitMethods).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
});

test("home navigation and locale changes dispose the form without loading providers", async ({ openApplicationPage, page }) => {
  const provider = await controlProviders(page, multilingual ? 1 : 0);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.name));
  await openForm(page, openApplicationPage);
  const about = page.locator('a[href$="/about"]').first();
  if (await about.count() > 0) {
    await about.click();
    await expect(page.locator("#contact-form")).toHaveCount(0);
    await page.goBack();
    await expect(page.locator("#contact-form form")).toBeVisible();
  }
  expect(provider.submitMethods).toEqual([]);
  if (multilingual) {
    await openHome(page, openApplicationPage, "fr-CA");
    await expect(page.locator("#contact-form h2")).toHaveText(contactWording("fr-CA").heading);
    await fill(page);
    await solve(page, provider);
    beginSubmission(provider);
    await page.locator('#contact-form button[type="submit"]').click();
    await expectSubmission(provider);
    await expect(page.locator("#contact-form").getByRole("status")).toBeFocused();
    expect((await new AxeBuilder({ page }).include("#contact-form").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  }
  expect(errors).toEqual([]);
  expect(provider.unexpected).toEqual([]);
});

});

test.describe("unavailable contact", () => {
  test.skip(configured);

  test("home and both selected languages retain accessible fallback without provider attempts", async ({ openApplicationPage, page }) => {
    const provider = await controlProviders(page, 0);
    for (const locale of selectedLocales) {
      await openHome(page, openApplicationPage, locale);
      const wording = contactWording(locale);
      const section = page.locator("#contact-form");
      await expect(section).toBeVisible();
      await expect(section.locator("form, input, textarea, button, iframe, #contact-captcha")).toHaveCount(0);
      await expect(section.getByRole("heading")).toHaveText(wording.heading);
      await expect(section.getByText(wording.unavailable, { exact: true })).toBeVisible();
      await section.locator('a[href="#contact"]').click();
      await expect(page).toHaveURL(/#contact$/u);
      await expect(page.locator("#contact")).toBeVisible();
      expect((await new AxeBuilder({ page }).include("#contact-form").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
    }
    expect(provider.contactAttempts).toEqual([]);
    expect(provider.scripts).toEqual([]);
    expect(provider.submitMethods).toEqual([]);
  });

  test("navigation and narrow reflow never activate unavailable contact", async ({ openApplicationPage, page }) => {
    const provider = await controlProviders(page, 0);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.name));
    await page.setViewportSize({ width: 320, height: 800 });
    await openHome(page, openApplicationPage, "en-CA");
    await expect(page.locator("#contact-form")).toBeVisible();
    const about = page.locator('a[href$="/about"]').first();
    if (await about.count() > 0) {
      await about.click();
      await expect(page.locator("#contact-form")).toHaveCount(0);
      await page.goBack();
      await expect(page.locator("#contact-form")).toBeVisible();
    }
    await expect(page.locator("#contact-form form, #contact-captcha")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
    expect(provider.contactAttempts).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test("non-home routes never mount contact", async ({ openApplicationPage, page }) => {
  const provider = await controlProviders(page, 0);
  await openApplicationPage(page, "./missing-contact-route");
  await expect(page.locator("#contact-form")).toHaveCount(0);
  expect(provider.attempts).toEqual([]);
  expect(provider.scripts).toEqual([]);
  expect(provider.submitMethods).toEqual([]);
});
