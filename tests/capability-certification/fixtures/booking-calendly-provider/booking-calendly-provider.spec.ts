import {
  test as base, expect, type APIRequest, type APIResponse, type BrowserContext, type Frame,
} from "@playwright/test";
import { assertTransportDiagnostics, createApplicationTransport } from "./application-transport";
import { createCalendlyPopupTraffic, type CalendlyCalendar } from "./provider-traffic";

const providerOrigin = "https://calendly.com";
const providerAssetOrigin = "https://assets.calendly.com";
const schedulingAssetTypes = new Set(["script", "stylesheet", "font", "image"]);
const credentialHeaders = new Set([
  "authorization", "proxy-authorization", "cookie", "cf-access-client-id", "cf-access-client-secret", "cf-access-jwt-assertion",
]);

function expectedEvent() {
  const value = process.env.CALENDLY_TEST_URL;
  const event = value && URL.parse(value);
  if (!event || event.origin !== providerOrigin || event.href !== value ||
      !/^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/u.test(event.pathname) || event.search || event.hash || event.username || event.password) {
    throw new Error("CALENDLY_EVENT_INVALID");
  }
  return event;
}

async function providerCalendarReached(frame: Frame, calendar: CalendlyCalendar): Promise<boolean> {
  return frame.evaluate(({ month, availableDays }) => {
    const initialDate = new Date(month + "-01T00:00:00Z");
    const displayMonth = (locale: string) =>
      new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(initialDate).toLowerCase();
    const monthDisplays = new Set([displayMonth("en-US"), displayMonth(navigator.language)]);
    const formatDay = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", weekday: "long", timeZone: "UTC" });

    function visible(element: Element): boolean {
      return element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible" &&
        !element.closest('[hidden], [aria-hidden="true"]');
    }

    function matchesAvailableDate(button: Element): boolean {
      const dataDate = button.getAttribute("data-date") ?? button.parentElement?.getAttribute("data-date");
      if (dataDate) return availableDays.includes(dataDate);
      const label = (button.getAttribute("aria-label") ?? button.getAttribute("title") ?? "").trim();
      if (availableDays.some(day => {
        const dateLabel = formatDay.format(new Date(day + "T00:00:00Z"));
        return label === dateLabel || label === dateLabel + ", " + month.slice(0, 4);
      })) return true;
      // Adjacent-month padding cannot contain these day numbers.
      const dayNumber = (button.textContent ?? "").trim();
      return /^(?:[89]|1\d|2[0-3])$/u.test(dayNumber) &&
        availableDays.includes(month + "-" + dayNumber.padStart(2, "0"));
    }

    const calendarSelector = '[data-testid="calendar"]';
    const daySelector = 'table > tbody[data-testid="calendar-table"] > tr > td[role="gridcell"] > button';
    return Array.from(document.querySelectorAll(calendarSelector)).some(pane => {
      const labels = Array.from(pane.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],[aria-live],div,span,p'));
      if (!labels.some(label => label.closest(calendarSelector) === pane && visible(label) &&
          monthDisplays.has((label.textContent ?? "").replace(/\s+/gu, " ").trim().toLowerCase()))) return false;
      return Array.from(pane.querySelectorAll(daySelector)).some(button =>
        button.closest(calendarSelector) === pane && visible(button) &&
        !button.closest(':disabled,[aria-disabled="true"]') && matchesAvailableDate(button));
    });
  }, calendar);
}

async function routeCalendlyBrowser(context: BrowserContext, applicationOrigin: string, event: URL, requestFactory: APIRequest) {
  const audit = { frameDocuments: 0, topLevelDocuments: 0, unexpectedDocuments: 0 };
  const popup = createCalendlyPopupTraffic(event, requestFactory);
  let armed = false;
  let documentAttempts = 0;
  let eventFrame: Frame | undefined;

  await context.route("**/*", async route => {
    const request = route.request();
    const destination = new URL(request.url());
    const navigation = request.isNavigationRequest();
    const frame = request.frame();
    if (destination.origin === applicationOrigin) {
      const initiator = frame.url();
      if (request.method() === "GET" && frame.parentFrame() === null &&
          (initiator === "about:blank" || URL.parse(initiator)?.origin === applicationOrigin)) {
        await route.fallback();
        return;
      }
      audit.unexpectedDocuments += Number(navigation);
      await route.abort("blockedbyclient");
      return;
    }
    if (navigation) {
      if (!armed || request.method() !== "GET" || destination.href !== event.href || documentAttempts !== 0) {
        audit.unexpectedDocuments += 1;
        await route.abort("blockedbyclient");
        return;
      }
      documentAttempts += 1;
    } else if (frame !== eventFrame || request.method() !== "GET" || destination.origin !== providerAssetOrigin ||
        !destination.pathname.startsWith("/assets/") || !schedulingAssetTypes.has(request.resourceType())) {
      if (await popup.handle(route, eventFrame)) return;
      await route.abort("blockedbyclient");
      return;
    }
    const headers = Object.fromEntries(
      Object.entries(request.headers()).filter(([name]) => !credentialHeaders.has(name.toLowerCase())),
    );
    let response: APIResponse | undefined;
    try {
      response = await route.fetch({ headers, maxRedirects: 0, maxRetries: 0, timeout: 10000 });
      const status = response.status();
      if ((status >= 300 && status < 400) || (navigation && (status !== 200 ||
          !/^text\/html(?:;|$)/iu.test(response.headers()["content-type"] ?? "")))) {
        await route.abort("blockedbyclient");
        return;
      }
      if (navigation) {
        eventFrame = frame;
        if (frame.parentFrame() === null) audit.topLevelDocuments += 1;
        else audit.frameDocuments += 1;
      }
      await route.fulfill({ response });
    } catch {
      if (navigation) eventFrame = undefined;
      await route.abort("blockedbyclient").catch(() => {});
    } finally {
      await response?.dispose();
    }
  });
  return {
    audit,
    arm() { armed = true; },
    async calendarReached() {
      const calendar = popup.calendar;
      return Boolean(eventFrame && calendar && await providerCalendarReached(eventFrame, calendar));
    },
  };
}

const test = base.extend<{
  stage: {
    event: URL;
    provider: Awaited<ReturnType<typeof routeCalendlyBrowser>>;
    open: Awaited<ReturnType<typeof createApplicationTransport>>["openApplicationPage"];
  };
}>({
  stage: async ({ context, baseURL, playwright }, use, information) => {
    if (!baseURL) throw new Error("CALENDLY_STAGING_ORIGIN_REQUIRED");
    const event = expectedEvent();
    const transport = await createApplicationTransport(baseURL, process.env, playwright.request);
    try {
      if (!transport.settings.protectedStaging) throw new Error("CALENDLY_PROTECTED_STAGING_REQUIRED");
      assertTransportDiagnostics(transport.settings, information.project.use);
      await transport.installBrowserProtection(context);
      const provider = await routeCalendlyBrowser(context, transport.settings.origin, event, playwright.request);
      await transport.waitForApplication();
      await use({ event, provider, open: transport.openApplicationPage });
      await transport.dispose();
      transport.assertBrowserRequests();
    } finally {
      await transport.dispose();
    }
  },
});

test.describe.configure({ retries: 0 });
test.use({ locale: "en-US", timezoneId: "UTC" });

test("the booking popup reaches the real event scheduling controls", async ({ page, stage }) => {
  await stage.open(page, "/");
  const link = page.getByTestId("booking-link");
  await expect(link).toHaveAttribute("href", stage.event.href);
  await expect(page.getByTestId("booking-frame")).toHaveCount(0);
  stage.provider.arm();
  await link.click();
  const dialog = page.getByTestId("booking-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("booking-frame")).toHaveAttribute("src", stage.event.href);
  await expect.poll(() => stage.provider.calendarReached(), {
    message: "Expected the initial Calendly month and an enabled date confirmed by its availability response",
    timeout: 15000,
  }).toBe(true);
  await dialog.getByRole("button").click();
  await expect(dialog).not.toBeVisible();
  await expect(dialog.getByTestId("booking-frame")).toHaveCount(0);
  expect(stage.provider.audit).toEqual({ frameDocuments: 1, topLevelDocuments: 0, unexpectedDocuments: 0 });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the booking anchor receives HTML at the approved event URL", async ({ page, stage }) => {
    await stage.open(page, "/");
    const link = page.getByTestId("booking-link");
    await expect(link).toHaveAttribute("href", stage.event.href);
    stage.provider.arm();
    await link.click();
    await expect(page).toHaveURL(stage.event.href);
    expect(stage.provider.audit).toEqual({ frameDocuments: 0, topLevelDocuments: 1, unexpectedDocuments: 0 });
  });
});
