import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { parse } from "yaml";
import { expect, test } from "./application-test";

// This proof is copied only into the owned local generated Site.
if (process.env.DEPLOY_URL || process.env.CF_ACCESS_CLIENT_ID || process.env.CF_ACCESS_CLIENT_SECRET) {
  throw new Error("COMPOSITION_LOCAL_ONLY");
}
const contactKey = process.env.CONTACT_TEST_EXPECTED_ACCESS_KEY;
const bookingURL = process.env.BOOKING_TEST_EXPECTED_URL;
if (contactKey === undefined || bookingURL === undefined) throw new Error("COMPOSITION_EXPECTATIONS_REQUIRED");
const configured = contactKey !== "" && bookingURL !== "";
if ((contactKey !== "") !== (bookingURL !== "")) throw new Error("COMPOSITION_SELECTION_INVALID");
const bookingRequestURL = configured ? new URL(bookingURL).href : "";
const locales = ["en-CA", "fr-CA"] as const;
type Locale = typeof locales[number];

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("COMPOSITION_CONTENT_INVALID");
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error("COMPOSITION_TEXT_INVALID");
  return value;
}

function catalog(locale: Locale, file: string) {
  return record(parse(readFileSync(new URL("../../content/" + locale + "/" + file + ".yaml", import.meta.url), "utf8")));
}

function heroHeading(value: unknown): string {
  const sections = record(value).sections;
  if (!Array.isArray(sections)) throw new Error("COMPOSITION_PAGE_INVALID");
  const heroes = sections.map(record).filter(section => section.type === "hero" && section.enabled === true);
  const [hero] = heroes;
  if (heroes.length !== 1 || hero === undefined) throw new Error("COMPOSITION_HERO_INVALID");
  return text(record(hero.content).heading);
}

function readLocale(locale: Locale) {
  const content = catalog(locale, "localized-content");
  const contact = catalog(locale, "contact-form-web3forms");
  const pages = record(content.pages);
  if (!Array.isArray(content.navigation)) throw new Error("COMPOSITION_NAVIGATION_INVALID");
  const menu = content.navigation.map(item => {
    const link = record(item);
    return { href: text(link.href), label: text(link.label) };
  });
  const homePath = "/" + locale;
  const aboutPath = homePath + "/about";
  const homeLink = menu.find(item => item.href === homePath);
  if (homeLink === undefined) throw new Error("COMPOSITION_HOME_LINK_REQUIRED");
  return {
    locale, menu, homePath, aboutPath, homeLink,
    aboutListed: menu.some(item => item.href === aboutPath),
    switchLabel: text(record(content.localeSwitch).label),
    homeHeading: heroHeading(pages.home),
    aboutHeading: heroHeading(pages.about),
    contactHeading: text(contact.heading),
    contactUnavailable: text(contact.unavailable),
    bookingUnavailable: text(catalog(locale, "booking-calendly").unavailable),
    disabledNotice: text(catalog(locale, "analytics").collectionDisabledNotice),
  };
}

const english = readLocale("en-CA");
const french = readLocale("fr-CA");
if (english.aboutListed !== french.aboutListed) throw new Error("COMPOSITION_NAVIGATION_PARITY");
const omittedAbout = !english.aboutListed;
const expectedGoogleId = process.env.ANALYTICS_TEST_EXPECTED_GA4_ID ?? "";
if (omittedAbout && configured && !/^G-[A-Z0-9]{6,20}$/u.test(expectedGoogleId)) {
  throw new Error("COMPOSITION_GA4_EXPECTATION_INVALID");
}
const authoredGoogleScriptURL = omittedAbout && configured
  ? "https://www.googletagmanager.com/gtag/js?id=" + expectedGoogleId
  : undefined;
const action = (name: string) => '[data-analytics-consent-action="' + name + '"]';
const submissionFields = ["access_key", "email", "h-captcha-response", "message", "name", "subject"];
const syntheticToken = "synthetic-token";
const localOrigins = ["http://127.0.0.1:3100", "http://127.0.0.1:3101", "http://localhost:3101"];
// The existing all-provider parent maps these synthetic origins to its local preview.
const previewAliases = ["https://qa.analytics-test.invalid", "https://www.analytics-live.invalid"];

async function assertLocation(page: Page, locale: Locale, path: string) {
  await expect.poll(() => new URL(page.url()).pathname).toBe(path);
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

async function assertUnavailable(page: Page, expected: ReturnType<typeof readLocale>) {
  const section = page.locator("#contact-form");
  await expect(section.getByRole("heading", { name: expected.contactHeading, exact: true })).toBeVisible();
  await expect(section.getByText(expected.contactUnavailable, { exact: true })).toBeVisible();
  await expect(section.locator('a[href="#contact"]')).toBeVisible();
  await expect(section.locator("form, input, textarea, button, iframe, #contact-captcha")).toHaveCount(0);
  const bookingFallback = page.getByTestId("booking-unavailable");
  await expect(bookingFallback).toBeVisible();
  await expect(bookingFallback).toContainText(expected.bookingUnavailable);
  for (const control of ["booking-link", "booking-frame", "booking-dialog", "booking-inline-region"]) {
    await expect(page.getByTestId(control)).toHaveCount(0);
  }
  if (omittedAbout) {
    const notice = page.getByText(expected.disabledNotice, { exact: true });
    await expect(notice).toHaveCount(1);
    await expect(notice).toBeVisible();
  }
}

async function assertOmittedRoute(page: Page, expected: ReturnType<typeof readLocale>, alternate: ReturnType<typeof readLocale>) {
  await assertLocation(page, expected.locale, expected.aboutPath);
  await expect(page.getByRole("heading", { level: 1, name: expected.aboutHeading, exact: true })).toBeVisible();
  const menu = page.locator("nav");
  const links = menu.locator("a:not([hreflang])");
  await expect(links).toHaveCount(expected.menu.length);
  for (const [index, item] of expected.menu.entries()) {
    await expect(links.nth(index)).toHaveText(item.label);
    await expect(links.nth(index)).toHaveAttribute("href", item.href);
  }
  await expect(menu.locator('a[aria-current]:not([aria-current=""]):not([aria-current="false" i])')).toHaveCount(0);
  await expect(page.locator("#contact-form, #contact-captcha")).toHaveCount(0);
  await expect(page.getByTestId("booking-link")).toHaveCount(0);
  await expect(page.getByTestId("booking-frame")).toHaveCount(0);
  const language = menu.locator("a[hreflang]");
  await expect(language).toHaveAttribute("hreflang", alternate.locale);
  await expect(language).toHaveAttribute("href", alternate.aboutPath);
  await expect(language).toHaveText(expected.switchLabel);
}

for (const [expected, alternate] of [[english, french], [french, english]] as const) {
  for (const choice of configured ? ["decline", "withdraw"] : ["unavailable"]) {
    test(expected.locale + " contact and popup booking survive " + choice + " analytics", async ({ page, context, baseURL }, information) => {
      if (typeof baseURL !== "string") throw new Error("COMPOSITION_ORIGIN_REQUIRED");
      const origin = new URL(baseURL).origin;
      const local = localOrigins.includes(origin);
      if (!local && (omittedAbout || !previewAliases.includes(origin))) throw new Error("COMPOSITION_ORIGIN_INVALID");
      let analytics = 0;
      let challenge = 0;
      let booking = 0;
      let preflightCount = 0;
      let postCount = 0;
      let earlyPostCount = 0;
      let unexpectedCount = 0;
      let submissionRequested = false;
      let bookingRequested = false;
      const submissions: { recipientMatches: boolean; tokenMatches: boolean; sixFieldShapeMatches: boolean }[] = [];
      await context.route("**/*", async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === origin) {
          if (local) return route.fallback();
          const response = await route.fetch({ url: "http://127.0.0.1:3101" + url.pathname + url.search, maxRedirects: 0, maxRetries: 0 });
          try {
            if ([301, 302, 303, 307, 308].includes(response.status())) {
              unexpectedCount++;
              return await route.abort();
            }
            return await route.fulfill({ response });
          } finally { await response.dispose(); }
        }
        const analyticsScript = omittedAbout ? url.href === authoredGoogleScriptURL : [
          "https://static.cloudflareinsights.com/beacon.min.js",
          "https://www.googletagmanager.com/gtag/js",
          "https://www.clarity.ms/tag/",
        ].some(prefix => url.href.startsWith(prefix));
        if (analyticsScript) {
          analytics++;
          return route.fulfill({ contentType: "application/javascript", body: "/* controlled provider script */" });
        }
        if (configured && url.href === "https://js.hcaptcha.com/1/api.js?onload=egeriaContactCaptchaReady&render=explicit&recaptchacompat=off") {
          challenge++;
          return route.fulfill({ contentType: "application/javascript", body: [
            "window.hcaptcha = { render: (container, options) => {",
            "const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Synthetic challenge';",
            "button.onclick = () => options.callback(" + JSON.stringify(syntheticToken) + "); container.appendChild(button); return 'synthetic-widget';",
            "}, reset: () => {}, remove: () => {} };",
            "window.egeriaContactCaptchaReady();",
          ].join("\n") });
        }
        if (url.href === "https://api.web3forms.com/submit") {
          const method = request.method();
          if (method === "OPTIONS") preflightCount++;
          if (method === "POST") postCount++;
          if (!configured || !submissionRequested || !["OPTIONS", "POST"].includes(method)) {
            if (method === "POST") earlyPostCount++;
            unexpectedCount++;
            return route.abort();
          }
          const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST, OPTIONS" };
          if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
          let payload: Record<string, unknown>;
          try {
            payload = record(request.postDataJSON());
          } catch {
            unexpectedCount++;
            return route.abort();
          }
          const fields = Object.keys(payload).sort();
          submissions.push({
            recipientMatches: payload.access_key === contactKey,
            tokenMatches: payload["h-captcha-response"] === syntheticToken,
            sixFieldShapeMatches: fields.length === submissionFields.length && fields.every((field, index) => field === submissionFields[index]),
          });
          return route.fulfill({ contentType: "application/json", headers, body: '{"success":true}' });
        }
        if (configured && bookingRequested && url.href === bookingRequestURL && request.isNavigationRequest()) {
          booking++;
          return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><head><title>Synthetic booking</title><link rel="icon" href="data:,"></head><body><main>Synthetic booking</main></body></html>' });
        }
        unexpectedCount++;
        return route.abort();
      });

      try {
        const home = await page.goto(expected.homePath, { waitUntil: "networkidle" });
        expect(home?.status()).toBe(200);
        await assertLocation(page, expected.locale, expected.homePath);
        expect(analytics).toBe(0);
        if (!configured) {
          await assertUnavailable(page, expected);
          if (omittedAbout) {
            for (const name of ["allow", "decline", "choose"]) {
              await expect(page.locator(action(name))).toBeVisible();
              await expect(page.locator(action(name))).toBeEnabled();
            }
            await page.locator(action("choose")).click();
            await expect(page.locator("#analytics-consent-management-heading")).toBeVisible();
            await page.locator('[data-analytics-consent-purpose="audience-measurement"]').check();
            await page.locator(action("save")).click();
            await expect(page.locator(action("manage"))).toBeVisible();

            const about = await page.goto(expected.aboutPath, { waitUntil: "networkidle" });
            expect(about?.status()).toBe(200);
            await assertOmittedRoute(page, expected, alternate);
            await page.locator("nav a[hreflang]").click();
            await assertOmittedRoute(page, alternate, expected);
            const homeLink = page.locator("nav").getByRole("link", { name: alternate.homeLink.label, exact: true });
            await expect(homeLink).toHaveAttribute("href", alternate.homePath);
            await homeLink.click();
            await assertLocation(page, alternate.locale, alternate.homePath);
            await expect(page.getByRole("heading", { level: 1, name: alternate.homeHeading, exact: true })).toBeVisible();
            await assertUnavailable(page, alternate);
          }
          expect({ analytics, challenge, booking, preflightCount, postCount }).toEqual({ analytics: 0, challenge: 0, booking: 0, preflightCount: 0, postCount: 0 });
        } else {
          if (omittedAbout) {
            await expect(page.locator("#contact-form").getByRole("heading", { name: expected.contactHeading, exact: true })).toBeVisible();
            await expect(page.getByText(expected.disabledNotice, { exact: true })).toHaveCount(0);
          }
          await page.locator(action("decline")).click();
          expect(analytics).toBe(0);
          if (choice === "withdraw") {
            await page.locator(action("manage")).click();
            await page.locator(action("allow")).click();
            await expect(page.locator(action("withdraw"))).toBeVisible();
            if (omittedAbout) await expect.poll(() => analytics).toBe(1);
            const beforeWithdrawal = analytics;
            const reload = page.waitForEvent("framenavigated", { predicate: frame => frame === page.mainFrame() });
            await page.locator(action("withdraw")).click();
            await reload;
            await page.waitForLoadState("networkidle");
            await expect(page.locator(action("manage"))).toBeVisible();
            expect(analytics).toBe(beforeWithdrawal);
          }
          const afterChoice = analytics;
          await page.locator("#contact-name").fill("Synthetic visitor");
          await page.locator("#contact-email").fill("synthetic@example.invalid");
          await page.locator("#contact-message").fill("Controlled composed contact verification");
          expect({ preflightCount, postCount }).toEqual({ preflightCount: 0, postCount: 0 });
          await page.locator("#contact-captcha button").click();
          await page.getByRole("button", { name: "Synthetic challenge", exact: true }).click();
          expect({ preflightCount, postCount }).toEqual({ preflightCount: 0, postCount: 0 });
          submissionRequested = true;
          await page.locator('#contact-form button[type="submit"]').click();
          await expect(page.locator("#contact-form [role=status]")).toBeFocused();
          expect(challenge).toBe(1);
          expect(postCount).toBe(1);
          expect(submissions).toEqual([{ recipientMatches: true, tokenMatches: true, sixFieldShapeMatches: true }]);
          await expect(page.getByTestId("booking-link")).toHaveAttribute("href", bookingURL);
          bookingRequested = true;
          await page.getByTestId("booking-link").click();
          await expect(page.getByTestId("booking-dialog")).toBeVisible();
          await expect.poll(() => booking).toBe(1);
          await expect(page.getByTestId("booking-frame")).toHaveAttribute("src", bookingURL);
          await page.keyboard.press("Escape");
          await expect(page.getByTestId("booking-dialog")).not.toBeVisible();
          expect(analytics).toBe(afterChoice);
        }
        expect(earlyPostCount).toBe(0);
        expect(unexpectedCount).toBe(0);
      } finally {
        await information.attach("composition-provider-audit", {
          contentType: "application/json",
          body: JSON.stringify({ locale: expected.locale, analytics, challenge, booking, preflightCount, postCount, earlyPostCount, unexpectedCount, submissions }),
        });
      }
    });
  }
}
