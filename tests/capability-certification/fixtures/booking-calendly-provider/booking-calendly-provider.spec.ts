import {
  test as base, expect, type APIResponse, type BrowserContext, type Frame,
} from "@playwright/test";
import { assertTransportDiagnostics, createApplicationTransport } from "./application-transport";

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

async function routeCalendlyBrowser(context: BrowserContext, applicationOrigin: string, event: URL) {
  const audit = { frameDocuments: 0, topLevelDocuments: 0, unexpectedDocuments: 0 };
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
  return { audit, arm() { armed = true; } };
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
      const provider = await routeCalendlyBrowser(context, transport.settings.origin, event);
      await transport.waitForApplication();
      await use({ event, provider, open: transport.openApplicationPage });
      await transport.dispose();
      transport.assertBrowserRequests();
    } finally {
      await transport.dispose();
    }
  },
});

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
  const schedule = dialog.frameLocator('[data-testid="booking-frame"]');
  await expect(schedule.getByText(/^Select a Date (?:&|and) Time$/iu).first()).toBeVisible();
  await expect(schedule.getByRole("button", { name: /^(?:\d{1,2}$|(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b.*\d)/iu }).first()).toBeVisible();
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
