import { execFile } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { request as requestHttps } from "node:https";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import type { BrowserContext, Locator, Page, Request, Response, Route } from "@playwright/test";
import { parseAnalyticsConsentRecord } from "../../src/integrations/analytics/analytics-consent-state";
import { analyticsConsentStorageKey as storageKey } from "../../src/integrations/analytics/analytics-runtime";
import { expect, test, type OpenApplicationPage } from "./application-test";
import {
  boundSdkUrl, boundCollectionUrl, clarityScriptByteLimit, requireBoundTag, type ClarityTagDestinationSummary,
} from "./clarity-tag-destinations";

const provider = "microsoft-clarity";
const purpose = "consented-experience-analysis";
const advertisingViolationKey = "egeria.clarity-test.advertising-consent-violation";
const collectionUrl = "https://www.clarity.ms/collect";
const gzipMarker = "application/x-clarity-gzip";
const previewListener = "http://127.0.0.1:3101";
const scriptMedia = /^(?:application|text)\/(?:x-)?javascript(?:;|$)/iu;
const bodyLimit = 64 * 1024;
const observationMs = 40_000;
const refusalLimit = 16;

type Mode = "controlled" | "live";
type Lane = "tag" | "sdk" | "collection";
type ScriptLane = Exclude<Lane, "collection">;
type ScriptFailureStage = "headers" | "body" | "destinations" | "consent" | "delivery";
type ScriptFailure = {
  lane: ScriptLane;
  stage: ScriptFailureStage;
  tagDestinations: ClarityTagDestinationSummary | undefined;
};
type ScriptResponse = Pick<IncomingMessage, "headersDistinct" | "headers" | "complete" | typeof Symbol.asyncIterator>;
type ProviderChain = "inline" | "bound";
type ControlledJourney = {
  chain?: ProviderChain;
  invalidCollectionPreference?: "future-dated" | "expired-during-observation";
  failSdk?: boolean;
};
type PreProviderStep = "browser-setup" | "navigation" | "origin" | "document-status" | "consent-controls" |
  "fresh-denial" | "persisted-denial-click" | "persisted-denial-reload" | "persisted-denial-observation" |
  "persisted-denial-controls" | "persisted-denial-assertions" | "grant-interaction" | "awaiting-tag";
type Phase = "fresh" | "denied" | "granted" | "withdrawing" | "withdrawn";
type Preference = "absent" | "denied" | "granted" | "invalid";
type DeclineControl = "not-checked" | "absent" | "hidden" | "visible";
type InitialBrowserObservation = {
  matchesLocalePath: boolean;
  hasMainLandmark: boolean;
  successfulScriptResponses: number;
  rejectedScriptResponses: number;
  failedScriptRequests: number;
  uncaughtPageError: boolean;
};
type InitialDocument = {
  status: number | null; matchesSiteOrigin: boolean; declineControl: DeclineControl; browser?: InitialBrowserObservation;
};
type PersistedDenialReload = { status: number | null; matchesSiteOrigin: boolean; preference: Preference | null };
type ProviderDisposition = "not-attempted" | "unconfirmed" | number;
type ApplicationRefusal = "applicationMethod" | "applicationDiagnostic";
type Refusal = ApplicationRefusal | "unsupportedRoute" | "consentOrWindow" | "budget" | "providerTransport";
type JourneyFixtures = { page: Page; context: BrowserContext; baseURL: string | undefined; openApplicationPage: OpenApplicationPage };

function requireInputs(baseURL?: string): { origin: URL; site: string; project: string; mode: Mode; output: string } {
  const origin = URL.parse(baseURL ?? "");
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  const project = process.env.MICROSOFT_CLARITY_PROJECT_ID;
  const mode = process.env.CLARITY_STAGING_MODE;
  const output = process.env.CLARITY_BROWSER_RESULT_PATH;
  const protectedOrigin = /^https:\/\/integration-test-deploy\.[a-z0-9-]+\.workers\.dev$/u;
  if (process.env.APPLICATION_ENVIRONMENT !== "staging" || !origin || baseURL !== origin.origin ||
      !site || !protectedOrigin.test(site) || !project || !/^[a-z0-9]{8,32}$/u.test(project) || !output ||
      (mode !== "live" && mode !== "controlled") ||
      (mode === "live" ? origin.origin !== site || process.env.DEPLOY_URL !== site
        : origin.origin !== "http://localhost:3101" || process.env.DEPLOY_URL !== undefined)) {
    throw new Error("CLARITY_FIXTURE_INPUT_INVALID");
  }
  return { origin: new URL(site), site, project, mode, output };
}

function action(page: Page, name: "decline" | "manage" | "save") {
  return page.locator(`[data-analytics-consent-action="${name}"]`);
}

async function observeDeclineControl(control: Locator): Promise<DeclineControl> {
  const count = await control.count();
  if (count === 0) return "absent";
  if (count > 1) return "not-checked";
  return await control.isVisible() ? "visible" : "hidden";
}

function observeInitialBrowser(page: Page, origin: URL, expectedPath: string) {
  const scriptResponses = { successfulScriptResponses: 0, rejectedScriptResponses: 0, failedScriptRequests: 0 };
  const rejectedScripts = new WeakSet<Request>();
  let uncaughtPageError = false;

  function isApplicationScript(request: Request) {
    const url = URL.parse(request.url());
    return request.resourceType() === "script" && url?.origin === origin.origin && url.pathname.startsWith("/_next/static/");
  }

  function recordResponse(response: Response) {
    const request = response.request();
    if (!isApplicationScript(request)) return;
    if (response.ok() && scriptMedia.test(response.headers()["content-type"] ?? "")) {
      scriptResponses.successfulScriptResponses = Math.min(scriptResponses.successfulScriptResponses + 1, refusalLimit);
    } else {
      rejectedScripts.add(request);
      scriptResponses.rejectedScriptResponses = Math.min(scriptResponses.rejectedScriptResponses + 1, refusalLimit);
    }
  }

  function recordFailedRequest(request: Request) {
    // Chromium can report a request failure after an HTTP or media refusal.
    if (isApplicationScript(request) && !rejectedScripts.has(request)) {
      scriptResponses.failedScriptRequests = Math.min(scriptResponses.failedScriptRequests + 1, refusalLimit);
    }
  }

  function recordPageError() { uncaughtPageError = true; }

  page.on("response", recordResponse);
  page.on("requestfailed", recordFailedRequest);
  page.on("pageerror", recordPageError);
  return {
    async snapshot(): Promise<InitialBrowserObservation | undefined> {
      const documentEvidence = await page.evaluate(({ expectedOrigin, path }) => {
        if (window.location.origin !== expectedOrigin) return undefined;
        return {
          matchesLocalePath: window.location.pathname === path,
          hasMainLandmark: document.querySelector("main#main-content") !== null,
        };
      }, { expectedOrigin: origin.origin, path: expectedPath });
      if (documentEvidence === undefined) return undefined;
      return { ...documentEvidence, ...scriptResponses, uncaughtPageError };
    },
    stop() {
      page.off("response", recordResponse);
      page.off("requestfailed", recordFailedRequest);
      page.off("pageerror", recordPageError);
    },
  };
}

function resolvePreference(source: string | null, now: number, site: string, project: string) {
  return parseAnalyticsConsentRecord(
    source,
    [{ provider, purpose }],
    { collectionEnabled: true, applicationEnvironment: "staging", siteOrigin: site, destinations: [{ provider, destination: project }] },
    new Date(now),
  );
}

function storedPreference(source: string | null, now: number, site: string, project: string): Preference {
  if (source === null) return "absent";
  const resolution = resolvePreference(source, now, site, project);
  return resolution.status === "valid" ? resolution.record.purposes[0]?.decision ?? "invalid" : "invalid";
}

async function preference(page: Page, site: string, project: string): Promise<Preference> {
  const { source, now } = await page.evaluate(key => ({ source: window.localStorage.getItem(key), now: Date.now() }), storageKey);
  return storedPreference(source, now, site, project);
}

async function observeReloadPreference(page: Page, site: string, project: string): Promise<Preference | null> {
  try {
    const stored = await page.evaluate(({ key, siteOrigin }) => {
      if (window.location.origin !== siteOrigin) return null;
      return { source: window.localStorage.getItem(key), now: Date.now() };
    }, { key: storageKey, siteOrigin: site });
    return stored === null ? null : storedPreference(stored.source, stored.now, site, project);
  } catch {
    return null;
  }
}

function readProviderConsent(page: Page, lane: Lane) {
  return page.evaluate(({ key, includeTagQueue }) => {
    const browser = window as Window & {
      clarity?: { q?: unknown[][] };
      __egeriaClarityAdvertisingDenied?: () => boolean;
    };
    const advertisingDenied = browser.__egeriaClarityAdvertisingDenied?.() === true;
    const commands = includeTagQueue ? browser.clarity?.q?.filter(command => command[0] === "consentv2") : undefined;
    const tagAdStorageDenied = Boolean(commands && commands.length >= 2 && commands.every(command => {
      const state = command[1] as { ad_Storage?: string } | undefined;
      return state?.ad_Storage === "denied";
    }) && (commands.at(-1)?.[1] as { analytics_Storage?: string })?.analytics_Storage === "granted");
    return { advertisingDenied, tagAdStorageDenied, source: window.localStorage.getItem(key), now: Date.now() };
  }, { key: storageKey, includeTagQueue: lane === "tag" });
}

async function observeAdvertisingConsent(page: Page, origin: URL) {
  await page.addInitScript(({ expectedOrigin, violationKey }) => {
    if (window.location.origin !== expectedOrigin || window !== window.top) return;
    let command: unknown;
    const recordViolation = () => window.sessionStorage.setItem(violationKey, "1");
    const getCommand = () => command;
    Object.defineProperty(window, "__egeriaClarityAdvertisingDenied", {
      value: () => window.sessionStorage.getItem(violationKey) === null && typeof command === "function" &&
        Object.getOwnPropertyDescriptor(window, "clarity")?.get === getCommand,
    });
    Object.defineProperty(window, "clarity", {
      configurable: true,
      get: getCommand,
      set(value: unknown) {
        if (typeof value !== "function") {
          command = value;
          recordViolation();
          return;
        }
        command = new Proxy(value, {
          apply(target, receiver, parameters) {
            const [name, state] = parameters;
            if ((name === "consentv2" && state?.ad_Storage !== "denied") || (name === "consent" && state !== false)) recordViolation();
            return Reflect.apply(target, receiver, parameters);
          },
        });
      },
    });
  }, { expectedOrigin: origin.origin, violationKey: advertisingViolationKey });
}

async function advertisingConsentStayedDenied(page: Page) {
  return page.evaluate(() => (window as Window & {
    __egeriaClarityAdvertisingDenied?: () => boolean;
  }).__egeriaClarityAdvertisingDenied?.() === true);
}

async function markWithdrawalDocument(page: Page) {
  const marker = "__egeriaClarityWithdrawalDocument";
  await page.evaluate(key => Object.defineProperty(window, key, { value: true }), marker);
  return () => page.evaluate(key => Object.hasOwn(window, key), marker);
}

async function cookies(context: BrowserContext, origin: URL) {
  const accountSite = origin.hostname.split(".").slice(1).join(".");
  return (await context.cookies()).filter(({ name }) => name === "_clck" || name === "_clsk")
    .map(({ name, domain, path }) => {
      const hostname = domain.replace(/^\./u, "");
      const scope = hostname === origin.hostname ? "exact-host" : hostname === accountSite ? "account-site" : undefined;
      if (!scope || path !== "/") throw new Error("CLARITY_COOKIE_SCOPE_REFUSED");
      return { name, scope, path };
    });
}

function requestLane(request: Request, page: Page, origin: URL, project: string, chain: ProviderChain): Lane | undefined {
  if (request.isNavigationRequest() || request.redirectedFrom() || request.frame() !== page.mainFrame() ||
      URL.parse(request.frame().url())?.origin !== origin.origin) return undefined;
  if (request.method() === "GET" && request.resourceType() === "script" && request.postDataBuffer() === null) {
    if (request.url() === `https://www.clarity.ms/tag/${project}`) return "tag";
    if (chain === "bound" && request.url() === boundSdkUrl) return "sdk";
  }
  if (request.url() === (chain === "bound" ? boundCollectionUrl : collectionUrl) && request.method() === "POST" &&
      ["fetch", "xhr", "ping"].includes(request.resourceType())) return "collection";
  return undefined;
}

const controlledTag = `
  (() => {
    document.cookie = "_clck=synthetic; Path=/; SameSite=Lax";
    document.cookie = "_clsk=synthetic; Path=/; SameSite=Lax; Domain=" + location.hostname.split(".").slice(1).join(".");
    void fetch("${collectionUrl}", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "synthetic" }).catch(() => {});
  })();
`;

const controlledBoundTag = `
  (() => {
    const script = document.createElement("script");
    script.src = "${boundSdkUrl}";
    window.syntheticCollectionUrl = "${boundCollectionUrl}";
    document.head.append(script);
  })();
`;
const controlledSdk = controlledTag.replace(JSON.stringify(collectionUrl), "window.syntheticCollectionUrl");

function previewRequestUrl(value: string, method: string, origin: URL) {
  const requested = URL.parse(value);
  if (method !== "GET" || !requested || requested.origin !== origin.origin || requested.username || requested.password) return;
  const target = new URL(previewListener);
  target.pathname = requested.pathname;
  target.search = requested.search;
  return target;
}

async function fulfillControlledApplication(route: Route, origin: URL) {
  const target = previewRequestUrl(route.request().url(), route.request().method(), origin);
  if (!target) return route.abort("blockedbyclient");
  try {
    const response = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(8000) });
    const localHeaders = new Set(["content-type", "content-security-policy", "referrer-policy", "x-content-type-options"]);
    const headers = Object.fromEntries([...response.headers].filter(([name]) => localHeaders.has(name)));
    const body = Buffer.from(await response.arrayBuffer());
    await route.fulfill({ status: response.status, headers, body });
  } catch {
    await route.abort("blockedbyclient").catch(() => {});
  }
}

function forwardApplication(route: Route, origin: URL, mode: Mode, refuse: (reason: ApplicationRefusal) => Promise<void>) {
  const request = route.request();
  const url = URL.parse(request.url());
  if (!url || url.origin !== origin.origin || url.username || url.password) return refuse("applicationMethod");
  if (request.method() !== "GET") {
    const diagnostic = request.method() === "POST" && url.href === new URL("/api/observability", origin).href;
    return refuse(diagnostic ? "applicationDiagnostic" : "applicationMethod");
  }
  return mode === "controlled" ? fulfillControlledApplication(route, origin) : route.fallback();
}

function installClarityRouting(context: BrowserContext, origin: URL, mode: Mode,
  refuseApplication: (route: Route, reason: ApplicationRefusal) => Promise<void>,
  routeProvider: (route: Route) => Promise<void>) {
  return context.route("**/*", route => {
    if (URL.parse(route.request().url())?.origin === origin.origin) {
      return forwardApplication(route, origin, mode, (reason) => refuseApplication(route, reason));
    }
    return routeProvider(route);
  });
}

if (process.env.CLARITY_STAGING_MODE === "controlled") {
  test.use({ launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND"] } });

  async function openConsentObservationPage(page: Page, origin: URL) {
    const url = new URL("/observation", origin).href;
    await page.route(url, route => route.fulfill({
      status: 200, contentType: "text/html", body: '<link rel="icon" href="data:,"><title>Consent observation</title>',
    }));
    await page.goto(url);
  }

  test("the controlled provider route refuses collection after the observation window", async ({ page, baseURL }) => {
    const { origin } = requireInputs(baseURL);
    await openConsentObservationPage(page, origin);
    let failure: unknown;
    await page.route(collectionUrl, async route => {
      try {
        await fulfillProvider(route, "collection", "controlled", origin, {
          deadline: Date.now() - 1,
          record: () => {},
          recordScriptFailure: () => {},
        });
      } catch (error) {
        failure = error;
        await route.abort("blockedbyclient");
      }
    });
    const status = await page.evaluate(async url => {
      try { return (await fetch(url, { method: "POST", body: "synthetic" })).status; }
      catch { return "refused"; }
    }, collectionUrl);
    expect(status).toBe("refused");
    expect(failure).toEqual(new Error("CLARITY_OBSERVATION_EXPIRED"));
  });

  test("the withdrawal document marker survives a fragment navigation and clears on reload", async ({ page, baseURL }) => {
    const { origin } = requireInputs(baseURL);
    await openConsentObservationPage(page, origin);
    const originalDocumentIsLoaded = await markWithdrawalDocument(page);
    const fragmentNavigation = page.waitForEvent("framenavigated", { predicate: frame => frame === page.mainFrame() });
    await page.evaluate(() => { window.location.hash = "consent-withdrawn"; });
    await fragmentNavigation;
    expect(await originalDocumentIsLoaded()).toBe(true);
    await page.reload();
    expect(await originalDocumentIsLoaded()).toBe(false);
  });

  for (const grant of [{ label: "implicit", arguments: [] }, { label: "explicit", arguments: [true] }]) {
    test(`advertising consent observation detects a late ${grant.label} legacy grant`, async ({ page, baseURL }) => {
      const { origin } = requireInputs(baseURL);
      await observeAdvertisingConsent(page, origin);
      await openConsentObservationPage(page, origin);
      const observed = await page.evaluate(parameters => {
        type Command = (this: { kind: string }, ...parameters: unknown[]) => string;
        const browser = window as Window & { clarity?: Command; __egeriaClarityAdvertisingDenied?: () => boolean };
        const calls: unknown[][] = [];
        browser.clarity = function (...received) { calls.push(received); return this.kind; };
        browser.clarity.call({ kind: "analytics" }, "consentv2", { ad_Storage: "denied", analytics_Storage: "granted" });
        const erased = browser.clarity.call({ kind: "erase" }, "consent", false);
        const beforeGrant = browser.__egeriaClarityAdvertisingDenied?.();
        const legacyResult = browser.clarity.call({ kind: "legacy" }, "consent", ...parameters);
        return { erased, beforeGrant, legacyResult, forwarded: calls.slice(1), stayedDenied: browser.__egeriaClarityAdvertisingDenied?.() };
      }, grant.arguments);
      expect(observed).toEqual({
        erased: "erase", beforeGrant: true, legacyResult: "legacy", forwarded: [["consent", false], ["consent", ...grant.arguments]],
        stayedDenied: false,
      });
      await page.reload();
      expect(await page.evaluate(key => sessionStorage.getItem(key), advertisingViolationKey)).toBe("1");
    });
  }

  test("advertising consent observation follows command replacement and preserves calls", async ({ page, baseURL }) => {
    const { origin } = requireInputs(baseURL);
    await observeAdvertisingConsent(page, origin);
    await openConsentObservationPage(page, origin);
    const observed = await page.evaluate(() => {
      type Command = ((this: { kind: string }, ...parameters: unknown[]) => string) & { q?: unknown[][] };
      const browser = window as Window & { clarity?: Command; __egeriaClarityAdvertisingDenied?: () => boolean };
      const stub: Command = function (...parameters) {
        (stub.q ??= []).push(parameters);
        return this.kind;
      };
      browser.clarity = stub;
      const firstResult = browser.clarity.call({ kind: "initial" }, "consentv2", { ad_Storage: "denied" });
      const queuePreserved = browser.clarity.q === stub.q && stub.q?.length === 1;
      const beforeReplacement = browser.__egeriaClarityAdvertisingDenied?.();
      browser.clarity = function () { return this.kind; };
      const secondResult = browser.clarity.call({ kind: "replacement" }, "consentv2", { ad_Storage: "granted" });
      browser.clarity.call({ kind: "replacement" }, "consentv2", { ad_Storage: "denied" });
      return { firstResult, queuePreserved, beforeReplacement, secondResult, stayedDenied: browser.__egeriaClarityAdvertisingDenied?.() };
    });
    expect(observed).toEqual({
      firstResult: "initial", queuePreserved: true, beforeReplacement: true, secondResult: "replacement", stayedDenied: false,
    });
    await page.reload();
    expect(await page.evaluate(key => window.sessionStorage.getItem(key), advertisingViolationKey)).toBe("1");
  });

  test("collection envelope preserves only the verified SDK gzip marker and exact CORS metadata", () => {
    const origin = "https://integration-test-deploy.synthetic-cluster.workers.dev";
    const zipped = gzipSync("synthetic");
    const plain = Buffer.from("synthetic");
    const requestHeaders = {
      accept: "application/x-clarity-gzip", "content-type": "text/plain",
      cookie: "local-only", authorization: "local-only", "cf-access-client-id": "local-only",
    };
    expect(collectionRequestHeaders(zipped, requestHeaders, origin)).toEqual({
      Origin: origin, Accept: "application/x-clarity-gzip", "Content-Type": "text/plain",
    });
    expect(collectionRequestHeaders(plain, { accept: "*/*" }, origin)).toEqual({ Origin: origin });
    expect(collectionRequestHeaders(plain, { "content-type": "text/plain;charset=UTF-8" }, origin)).toEqual({
      Origin: origin, "Content-Type": "text/plain;charset=UTF-8",
    });
    expect(() => collectionRequestHeaders(plain, { "content-type": "application/json" }, origin)).toThrow("CLARITY_COLLECTION_ENVELOPE_REFUSED");
    expect(() => collectionRequestHeaders(zipped, { accept: "*/*" }, origin)).toThrow("CLARITY_COLLECTION_ENVELOPE_REFUSED");
    expect(() => collectionRequestHeaders(plain, requestHeaders, origin)).toThrow("CLARITY_COLLECTION_ENVELOPE_REFUSED");

    const responseHeaders: IncomingHttpHeaders = {
      "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "set-cookie": ["local-only"],
    };
    expect(collectionResponseHeaders(responseHeaders, origin)).toEqual({
      "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true",
    });
    const refusedHeaders: IncomingHttpHeaders[] = [
      { "access-control-allow-credentials": "true" },
      { "access-control-allow-origin": "*", "access-control-allow-credentials": "true" },
      { "access-control-allow-origin": "https://another.example.invalid", "access-control-allow-credentials": "true" },
      { "access-control-allow-origin": origin },
      { "access-control-allow-origin": origin, "access-control-allow-credentials": "false" },
    ];
    for (const headers of refusedHeaders) {
      expect(() => collectionResponseHeaders(headers, origin)).toThrow("CLARITY_PROVIDER_RESPONSE_REFUSED");
    }
  });

  test("controlled preview rejects a second origin and non-GET requests before local forwarding", async ({ page, baseURL }) => {
    const { origin } = requireInputs(baseURL);
    const forwarded: string[] = [];
    await page.route("**/*", route => {
      const target = previewRequestUrl(route.request().url(), route.request().method(), origin);
      if (!target) return route.abort("blockedbyclient");
      forwarded.push(target.href);
      return route.fulfill({
        status: 200, contentType: "text/html",
        body: '<link rel="icon" href="data:,"><title>Preview guard</title>',
      });
    });
    await page.goto(new URL("/en-CA?controlled=1", origin).href);
    const writeRefused = await page.evaluate(async () => {
      try { await fetch("/en-CA", { method: "POST" }); return false; }
      catch { return true; }
    });
    expect(writeRefused).toBe(true);
    await expect(page.goto("https://wrong-preview.example.invalid/")).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/u);
    expect(forwarded).toEqual(["http://127.0.0.1:3101/en-CA?controlled=1"]);
  });

  test("live route refuses same-origin writes including the first popup request", async ({ page, context, baseURL }) => {
    const { origin } = requireInputs(baseURL);
    const applicationMethods: string[] = [];
    const refusals: ApplicationRefusal[] = [];
    await context.route("**/*", route => {
      applicationMethods.push(route.request().method());
      return route.fulfill({ status: 200, contentType: "text/html", body: '<link rel="icon" href="data:,"><title>Read</title>' });
    });
    await installClarityRouting(context, origin, "live", (route, reason) => {
      refusals.push(reason);
      return route.abort("blockedbyclient");
    }, route => route.abort("blockedbyclient"));
    await page.goto(new URL("/en-CA", origin).href);
    for (const path of ["/en-CA", "/api/observability"]) {
      const refused = await page.evaluate(async (path) => {
        try { await fetch(path, { method: "POST" }); return false; }
        catch { return true; }
      }, path);
      expect(refused).toBe(true);
    }
    await page.evaluate(() => {
      const form = document.createElement("form");
      form.method = "POST";
      form.action = "/en-CA?popup-check=1";
      form.target = "_blank";
      document.body.append(form);
      form.submit();
    });
    await expect.poll(() => refusals.length + applicationMethods.filter(method => method === "POST").length).toBe(3);
    expect(refusals).toEqual(["applicationMethod", "applicationDiagnostic", "applicationMethod"]);
    expect(applicationMethods).toEqual(["GET"]);
  });
}

async function readScriptBody(response: ScriptResponse) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.byteLength;
    if (size > clarityScriptByteLimit) throw new Error("CLARITY_SCRIPT_TOO_LARGE");
    chunks.push(chunk);
  }
  if (size === 0 || !response.complete) throw new Error("CLARITY_PROVIDER_RESPONSE_REFUSED");
  return Buffer.concat(chunks);
}

function collectionRequestHeaders(data: Buffer | null, headers: Record<string, string>, origin: string): Record<string, string> {
  const contentType = headers["content-type"];
  const accept = headers.accept ?? "";
  if (!data || data.byteLength === 0 || data.byteLength > bodyLimit ||
      (contentType !== undefined && !/^text\/plain(?:;charset=utf-8)?$/iu.test(contentType))) {
    throw new Error("CLARITY_COLLECTION_ENVELOPE_REFUSED");
  }
  const gzip = data.byteLength >= 18 && data[0] === 0x1f && data[1] === 0x8b && data[2] === 0x08;
  if ((accept === gzipMarker) !== gzip || (accept.includes(gzipMarker) && accept !== gzipMarker)) {
    throw new Error("CLARITY_COLLECTION_ENVELOPE_REFUSED");
  }
  return {
    Origin: origin,
    ...(gzip ? { Accept: gzipMarker } : {}),
    ...(contentType ? { "Content-Type": contentType } : {}),
  };
}

function collectionResponseHeaders(headers: IncomingHttpHeaders, origin: string): Record<string, string> {
  // Playwright can synthesize missing CORS headers during cross-origin fulfillment.
  if (headers["access-control-allow-origin"] !== origin || headers["access-control-allow-credentials"] !== "true") {
    throw new Error("CLARITY_PROVIDER_RESPONSE_REFUSED");
  }
  return { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true" };
}

const execute = promisify(execFile);

async function checkStandingTransport(deadline: number) {
  const authority = process.env.CLARITY_STAGING_AUTHORITY;
  const workflow = process.env.GITHUB_WORKFLOW_REF;
  const standingWorkflow = "Egeria-Systems/egeria-scaffold/.github/workflows/clarity-unattended-certification.yml@refs/heads/main";
  if (authority === undefined && workflow !== standingWorkflow) return undefined;
  const workspace = process.env.GITHUB_WORKSPACE;
  const remaining = deadline - Date.now();
  if (authority !== "standing" || workflow !== standingWorkflow || !workspace || !isAbsolute(workspace) || remaining <= 0) {
    throw new Error("CLARITY_STANDING_TRANSPORT_REFUSED");
  }
  const metadata = [
    "GITHUB_REPOSITORY", "GITHUB_REF", "GITHUB_EVENT_NAME", "GITHUB_RUN_ATTEMPT", "GITHUB_RUN_ID", "GITHUB_RUN_NUMBER",
    "GITHUB_WORKFLOW_SHA", "GITHUB_WORKFLOW_REF", "GITHUB_SHA", "EXPECTED_REVISION", "GRANT_SHA256", "INTENT_SHA256",
    "GITHUB_TOKEN", "STANDING_ENVIRONMENT_READ", "STANDING_ENVIRONMENT_ID", "STANDING_WORKER_ACCOUNT",
    "NEXT_PUBLIC_SITE_URL", "MICROSOFT_CLARITY_PROJECT_ID", "RUNNER_TEMP",
  ];
  try {
    const { stdout } = await execute(process.execPath, [join(workspace, "scripts", "clarity-unattended-staging.mjs"), "check-transport"], {
      env: {
        ...Object.fromEntries(metadata.map(name => [name, process.env[name]])),
        NODE_ENV: "test",
        APPLICATION_ENVIRONMENT: "staging",
      },
      timeout: Math.min(remaining, 8_000), maxBuffer: 1024,
    });
    const until = Number(stdout.trim());
    if (!Number.isSafeInteger(until) || until <= Date.now()) throw new Error();
    return until;
  } catch {
    throw new Error("CLARITY_STANDING_TRANSPORT_REFUSED");
  }
}

function requestProviderOnce(url: string, method: "GET" | "POST", headers: Record<string, string>, body: Buffer | null, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    // Node fetch can replay a request after HTTP 421 beneath the browser route's budget.
    const request = requestHttps(url, { method, headers, signal, agent: false }, resolve);
    request.once("error", reject);
    request.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response);
    });
    request.end(body ?? undefined);
  });
}

async function fulfillProviderScript(route: Pick<Route, "fulfill">, response: ScriptResponse, lane: ScriptLane, {
  stillConsented, recordScriptFailure,
}: {
  stillConsented: () => Promise<boolean>;
  recordScriptFailure: (stage: ScriptFailureStage, tagDestinations?: ClarityTagDestinationSummary) => void;
}) {
  let stage: ScriptFailureStage = "headers";
  let tagDestinations: ClarityTagDestinationSummary | undefined;
  try {
    const types = response.headersDistinct["content-type"];
    const type = types?.[0];
    const encoding = response.headers["content-encoding"]?.toLowerCase();
    if (types?.length !== 1 || !type || !scriptMedia.test(type) || (encoding !== undefined && encoding !== "identity")) {
      throw new Error("CLARITY_PROVIDER_RESPONSE_REFUSED");
    }
    stage = "body";
    const body = await readScriptBody(response);
    if (lane === "tag") {
      stage = "destinations";
      requireBoundTag(body, summary => { tagDestinations = summary; });
    }
    stage = "consent";
    if (!await stillConsented()) throw new Error("CLARITY_CONSENT_EXPIRED");
    stage = "delivery";
    await route.fulfill({ status: 200, contentType: type, body });
  } catch (error) {
    recordScriptFailure(stage, tagDestinations);
    throw error;
  }
}

async function sendClarityRequest(
  url: string, lane: Lane, headers: Record<string, string>, data: Buffer | null,
  { deadline, record, stillConsented }: {
    deadline: number;
    record: (disposition: ProviderDisposition) => void;
    stillConsented: () => Promise<boolean>;
  },
  send = requestProviderOnce,
) {
  const standingUntil = await checkStandingTransport(deadline);
  if (standingUntil !== undefined && !await stillConsented()) throw new Error("CLARITY_CONSENT_EXPIRED");
  const remaining = Math.min(deadline, standingUntil ?? deadline) - Date.now();
  if (remaining <= 0) throw new Error("CLARITY_OBSERVATION_EXPIRED");
  record("unconfirmed");
  console.log(`Clarity provider ${lane} request unconfirmed`);
  return send(url, lane === "collection" ? "POST" : "GET", headers,
    lane === "collection" ? data : null, AbortSignal.timeout(Math.min(8000, remaining)));
}

async function fulfillProvider(route: Route, lane: Lane, mode: Mode, origin: URL, {
  deadline, record, recordScriptFailure, chain = "inline", stillConsented = async () => true, failControlledSdk,
}: {
  deadline: number;
  record: (disposition: ProviderDisposition) => void;
  recordScriptFailure: (lane: ScriptLane, stage: ScriptFailureStage, tagDestinations?: ClarityTagDestinationSummary) => void;
  chain?: ProviderChain;
  stillConsented?: () => Promise<boolean>;
  failControlledSdk?: Promise<void> | undefined;
}) {
  const request = route.request();
  const data = request.postDataBuffer();
  const headers = lane === "collection" ? collectionRequestHeaders(data, request.headers(), origin.origin) :
    { Origin: origin.origin, "Accept-Encoding": "identity" };
  if (deadline <= Date.now()) throw new Error("CLARITY_OBSERVATION_EXPIRED");
  if (mode === "controlled") {
    if (!await stillConsented()) throw new Error("CLARITY_CONSENT_EXPIRED");
    if (lane === "sdk" && failControlledSdk) {
      await failControlledSdk;
      throw new Error("CLARITY_SYNTHETIC_SDK_FAILED");
    }
    if (lane === "collection") {
      await route.fulfill({ status: 204, headers: { "Access-Control-Allow-Origin": origin.origin } });
      record(204);
      return 204;
    }
    const body = lane === "sdk" ? controlledSdk : chain === "bound" ? controlledBoundTag : controlledTag;
    if (lane === "tag" && chain === "bound") requireBoundTag(body);
    await route.fulfill({ status: 200, contentType: "application/javascript", body });
    return 200;
  }
  const response = await sendClarityRequest(request.url(), lane, headers, data, { deadline, record, stillConsented });
  try {
    const status = response.statusCode;
    if (status === undefined || status < 100 || status > 599) throw new Error("CLARITY_PROVIDER_RESPONSE_REFUSED");
    record(status);
    if (status < 200 || status >= 300) throw new Error("CLARITY_PROVIDER_RESPONSE_REFUSED");
    if (lane !== "collection") {
      if (status !== 200) throw new Error("CLARITY_PROVIDER_RESPONSE_REFUSED");
      await fulfillProviderScript(route, response, lane, {
        stillConsented,
        recordScriptFailure: (stage, tagDestinations) => recordScriptFailure(lane, stage, tagDestinations),
      });
    } else {
      const responseHeaders = collectionResponseHeaders(response.headers, origin.origin);
      let bytes = 0;
      for await (const chunk of response) {
        bytes += chunk.byteLength;
        if (bytes > bodyLimit) throw new Error("CLARITY_PROVIDER_RESPONSE_REFUSED");
      }
      if (!response.complete) throw new Error("CLARITY_PROVIDER_RESPONSE_REFUSED");
      if (!await stillConsented()) throw new Error("CLARITY_CONSENT_EXPIRED");
      await route.fulfill({ status, headers: responseHeaders });
    }
    return status;
  } finally {
    response.destroy();
  }
}

async function verifyClarityJourney({ page, context, baseURL, openApplicationPage }: JourneyFixtures,
  { chain: controlledChain = "inline", invalidCollectionPreference, failSdk = false }: ControlledJourney = {},
  inputs?: ReturnType<typeof requireInputs>) {
  test.setTimeout(90_000);
  const { origin, site, project, mode, output } = inputs ?? requireInputs(baseURL);
  const attempts: Record<Phase, number> = { fresh: 0, denied: 0, granted: 0, withdrawing: 0, withdrawn: 0 };
  const chain = mode === "live" ? "bound" : controlledChain;
  let triggerSdkFailure: (() => void) | undefined;
  const pendingSdkFailure = mode === "controlled" && failSdk
    ? new Promise<void>(resolve => { triggerSdkFailure = resolve; })
    : undefined;
  const requested = new Set<Lane>();
  const delivery: Partial<Record<Lane, Promise<number | undefined>>> = {};
  const status: Partial<Record<Lane, number>> = {};
  const lanes: Record<Lane, ProviderDisposition> = { tag: "not-attempted", sdk: "not-attempted", collection: "not-attempted" };
  const refusals: Record<Refusal, number> = {
    applicationMethod: 0, applicationDiagnostic: 0, unsupportedRoute: 0, consentOrWindow: 0, budget: 0, providerTransport: 0,
  };
  let phase: Phase = "fresh";
  let deadline = 0;
  let adsDenied = false;
  let refusedGrant = 0;
  let scriptFailure: ScriptFailure | undefined;
  let preProviderStep: PreProviderStep | undefined = "browser-setup";
  let initialDocument: InitialDocument | undefined;
  let persistedDenialReload: PersistedDenialReload | undefined;

  function checkpoint() {
    if (mode !== "live") return;
    const path = output + ".checkpoint";
    const pending = path + ".pending";
    writeFileSync(pending, JSON.stringify({ mode, lanes, refusals, scriptFailure, preProviderStep, initialDocument, persistedDenialReload }) + "\n",
      { flag: "wx", mode: 0o600 });
    renameSync(pending, path);
  }

  function startPreProviderStep(step: PreProviderStep) {
    if (preProviderStep === undefined) return;
    preProviderStep = step;
    checkpoint();
  }

  async function refuse(route: Route, reason: Refusal) {
    try {
      if (refusals[reason] < refusalLimit) {
        refusals[reason]++;
        checkpoint();
      }
    } finally {
      await route.abort("blockedbyclient").catch(() => {});
    }
  }

  async function consentDeadline(lane: Lane) {
    const snapshot = await readProviderConsent(page, lane);
    const consent = resolvePreference(snapshot.source, snapshot.now, site, project);
    if (phase !== "granted" || consent.status !== "valid" ||
        consent.record.purposes[0]?.decision !== "granted" || !snapshot.advertisingDenied ||
        (lane === "tag" && !snapshot.tagAdStorageDenied)) return;
    const expires = Math.min(deadline, Date.parse(consent.record.expiresAt));
    return expires > Date.now() ? expires : undefined;
  }

  checkpoint();
  await observeAdvertisingConsent(page, origin);
  if (invalidCollectionPreference) {
    expect(mode).toBe("controlled");
    await page.addInitScript(({ collection, key, scenario, violationKey }) => {
      const read = Storage.prototype.getItem;
      const send = window.fetch.bind(window);
      let expireOnAdvertisingRead = false;
      function shiftPreference(future: boolean) {
        const raw = read.call(window.localStorage, key);
        if (raw === null) throw new Error("SYNTHETIC_CONSENT_MISSING");
        const record = JSON.parse(raw);
        const duration = Date.parse(record.expiresAt) - Date.parse(record.decidedAt);
        const decidedAt = future ? Date.now() + 60_000 : Date.now() - duration - 1_000;
        window.localStorage.setItem(key, JSON.stringify({
          ...record, decidedAt: new Date(decidedAt).toISOString(), expiresAt: new Date(decidedAt + duration).toISOString(),
        }));
      }
      if (scenario === "expired-during-observation") {
        Storage.prototype.getItem = function (name) {
          if (expireOnAdvertisingRead && this === window.sessionStorage && name === violationKey) {
            expireOnAdvertisingRead = false;
            shiftPreference(false);
          }
          return read.call(this, name);
        };
      }
      window.fetch = (input, options) => {
        if (input === collection) {
          if (scenario === "future-dated") shiftPreference(true);
          else expireOnAdvertisingRead = true;
        }
        return send(input, options);
      };
    }, { collection: chain === "bound" ? boundCollectionUrl : collectionUrl, key: storageKey,
      scenario: invalidCollectionPreference, violationKey: advertisingViolationKey });
  }
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame() && phase === "withdrawing") phase = "withdrawn";
  });
  await installClarityRouting(context, origin, mode, refuse, async route => {
    const request = route.request();
    attempts[phase]++;
    if (phase !== "granted" || Date.now() >= deadline) return refuse(route, "consentOrWindow");
    if (attempts.granted > refusalLimit) return refuse(route, "budget");
    try {
      const lane = requestLane(request, page, origin, project, chain);
      if (!lane) {
        refusedGrant++;
        return refuse(route, "unsupportedRoute");
      }
      if (requested.has(lane)) return refuse(route, "budget");
      requested.add(lane);
      const preceding = lane === "sdk" ? "tag" : chain === "bound" ? "sdk" : "tag";
      if (lane !== "tag" && await delivery[preceding] !== 200) {
        refusedGrant++;
        return refuse(route, "consentOrWindow");
      }
      const sendDeadline = await consentDeadline(lane);
      if (sendDeadline === undefined) {
        refusedGrant++;
        return refuse(route, "consentOrWindow");
      }
      if (lane === "tag") adsDenied = true;
      const pending = fulfillProvider(route, lane, mode, origin, {
        deadline: sendDeadline,
        chain,
        record(disposition) {
          if (lane === "tag" && disposition !== "not-attempted") preProviderStep = undefined;
          lanes[lane] = disposition;
          checkpoint();
        },
        recordScriptFailure(lane, stage, tagDestinations) { scriptFailure = { lane, stage, tagDestinations }; },
        stillConsented: async () => await consentDeadline(lane) !== undefined,
        failControlledSdk: pendingSdkFailure,
      });
      // A script can start the next request while Playwright is acknowledging its fulfillment.
      delivery[lane] = pending.catch(() => undefined);
      status[lane] = await pending;
    } catch {
      refusedGrant++;
      try { await refuse(route, "providerTransport"); }
      catch { await route.abort("blockedbyclient").catch(() => {}); }
    }
  });

  const initialPath = "/en-CA";
  const browserObservation = mode === "live" ? observeInitialBrowser(page, origin, initialPath) : undefined;
  try {
    startPreProviderStep("navigation");
    const initialResponse = mode === "controlled"
      ? await page.goto(new URL(initialPath, origin).href)
      : await openApplicationPage(page, initialPath);
    startPreProviderStep("origin");
    const matchesSiteOrigin = await page.evaluate(() => window.location.origin) === site;
    if (mode === "live") {
      initialDocument = { status: initialResponse?.status() ?? null, matchesSiteOrigin, declineControl: "not-checked" };
      checkpoint();
    }
    expect(matchesSiteOrigin).toBe(true);
    startPreProviderStep("document-status");
    if (!initialResponse?.ok()) throw new Error("CLARITY_INITIAL_DOCUMENT_UNSUCCESSFUL");
    startPreProviderStep("consent-controls");
    const declineButton = action(page, "decline");
    try {
      await expect(declineButton).toBeVisible();
    } catch (error) {
      if (initialDocument !== undefined) {
        initialDocument.declineControl = await observeDeclineControl(declineButton).catch(() => "not-checked" as const);
        if (initialDocument.declineControl === "absent") {
          const browser = await browserObservation?.snapshot().catch(() => undefined);
          if (browser) initialDocument.browser = browser;
        }
        checkpoint();
      }
      throw error;
    }
  } finally {
    browserObservation?.stop();
  }
  initialDocument = undefined;
  async function verifyDenial(expected: "absent" | "denied", period: Exclude<Phase, "granted" | "withdrawing">) {
    await page.waitForLoadState("networkidle");
    const currentPreference = await preference(page, site, project);
    await expect(page.locator("#analytics-microsoft-clarity")).toHaveCount(0);
    if (period === "withdrawn") {
      expect(await page.evaluate(key => window.sessionStorage.getItem(key), advertisingViolationKey)).toBeNull();
    }
    const cookieCount = (await cookies(context, origin)).length;
    const receipt = { preference: currentPreference, attempts: attempts[period], cookieCount };
    expect(receipt).toEqual({ preference: expected, attempts: 0, cookieCount: 0 });
    return receipt;
  }
  startPreProviderStep("fresh-denial");
  const freshDenial = await verifyDenial("absent", "fresh");
  startPreProviderStep("persisted-denial-click");
  phase = "denied";
  await action(page, "decline").click();
  startPreProviderStep("persisted-denial-reload");
  const response = await page.reload();
  if (mode === "live") {
    persistedDenialReload = {
      status: response?.status() ?? null,
      matchesSiteOrigin: URL.parse(page.url())?.origin === site,
      preference: null,
    };
    startPreProviderStep("persisted-denial-observation");
    if (persistedDenialReload.matchesSiteOrigin) {
      persistedDenialReload.preference = await observeReloadPreference(page, site, project);
    }
  }
  startPreProviderStep("persisted-denial-controls");
  await expect(action(page, "manage")).toBeVisible();
  startPreProviderStep("persisted-denial-assertions");
  const persistedDenial = await verifyDenial("denied", "denied");
  persistedDenialReload = undefined;
  startPreProviderStep("grant-interaction");
  await action(page, "manage").click();
  await page.locator(`[data-analytics-consent-purpose="${purpose}"]`).check();
  expect(attempts.denied).toBe(0);
  deadline = Date.now() + observationMs;
  phase = "granted";
  await action(page, "save").click();
  await expect(page.locator("#analytics-microsoft-clarity")).toHaveCount(1);
  startPreProviderStep("awaiting-tag");
  if (pendingSdkFailure) {
    await expect.poll(() => delivery.sdk !== undefined).toBe(true);
    const collection = page.evaluate(async url => {
      try { return (await fetch(url, { method: "POST", body: "synthetic" })).status; }
      catch { return "blocked"; }
    }, boundCollectionUrl);
    try {
      await expect.poll(() => requested.has("collection")).toBe(true);
    } finally {
      triggerSdkFailure?.();
    }
    expect(await collection).toBe("blocked");
    expect(await delivery.sdk).toBeUndefined();
    expect(refusals.consentOrWindow).toBe(1);
    expect(lanes.collection).toBe("not-attempted");
    return;
  }
  if (invalidCollectionPreference) {
    await expect.poll(() => refusals.consentOrWindow + Number(status.collection !== undefined), { timeout: observationMs }).toBe(1);
    expect(status.tag).toBe(200);
    if (chain === "bound") expect(status.sdk).toBe(200);
    expect(requested.has("collection")).toBe(true);
    expect(refusals.consentOrWindow).toBe(1);
    expect(status.collection).toBeUndefined();
    expect(await preference(page, site, project)).toBe("invalid");
    return;
  }
  await expect.poll(() => status.collection ?? 0, { timeout: observationMs }).toBeGreaterThanOrEqual(200);
  await expect.poll(async () => (await cookies(context, origin)).length).toBeGreaterThan(0);
  const observedCookies = await cookies(context, origin);
  if (mode === "controlled") {
    expect(observedCookies).toEqual(expect.arrayContaining([
      { name: "_clck", scope: "exact-host", path: "/" },
      { name: "_clsk", scope: "account-site", path: "/" },
    ]));
  }
  const grantedPreference = await preference(page, site, project);
  expect(grantedPreference).toBe("granted");

  await action(page, "manage").click();
  expect(await advertisingConsentStayedDenied(page)).toBe(true);
  const originalDocumentIsLoaded = await markWithdrawalDocument(page);
  const reloaded = page.waitForEvent("framenavigated", { predicate: frame => frame === page.mainFrame() });
  phase = "withdrawing";
  await action(page, "decline").click();
  await reloaded;
  expect(await originalDocumentIsLoaded()).toBe(false);
  await expect(action(page, "manage")).toBeVisible();
  const withdrawal = await verifyDenial("denied", "withdrawn");
  expect(attempts.withdrawn).toBe(0);
  expect(refusedGrant).toBe(0);
  expect(attempts.granted).toBeLessThanOrEqual(refusalLimit);
  expect(attempts.withdrawing).toBeLessThanOrEqual(refusalLimit);
  expect(refusals.applicationMethod).toBe(0);
  if (mode === "live" || chain === "inline") {
    writeFileSync(output, JSON.stringify({
      mode, freshDenial, persistedDenial,
      grant: {
        preference: grantedPreference, adStorageDenied: adsDenied, tagStatus: status.tag,
        ...(mode === "live" ? { sdkStatus: status.sdk } : {}),
        collectionStatus: status.collection, cookies: observedCookies,
      },
      withdrawal: { ...withdrawal, blockedBeforeReload: attempts.withdrawing },
    }) + "\n", { flag: "wx", mode: 0o600 });
  }
  return status;
}

test("Clarity transport and cookies follow the staged app's saved preference", async ({ page, context, baseURL, openApplicationPage }) => {
  await verifyClarityJourney({ page, context, baseURL, openApplicationPage });
});

if (process.env.CLARITY_STAGING_MODE === "controlled") {
  test("standing provider transport rechecks authority and consent before collection", async () => {
    const workspace = process.env.GITHUB_WORKSPACE;
    if (!workspace || !isAbsolute(workspace)) throw new Error("CLARITY_TEST_WORKSPACE_REQUIRED");
    const { prepareStandingBrowserAuthority } = await import(pathToFileURL(
      join(workspace, "tests", "capability-certification", "clarity-unattended-staging.test.mjs"),
    ).href) as { prepareStandingBrowserAuthority: (directory: string) => Promise<Record<string, string>> };
    const directory = await mkdtemp(join(tmpdir(), "clarity-browser-authority-"));
    const previous = new Map<string, string | undefined>();
    try {
      const fixture = await prepareStandingBrowserAuthority(directory);
      for (const [name, value] of Object.entries({ ...fixture, CLARITY_STAGING_AUTHORITY: "standing" })) {
        previous.set(name, process.env[name]);
        process.env[name] = value;
      }
      const requests: string[] = [];
      const dispositions: ProviderDisposition[] = [];
      let consent = true;
      const controls = {
        deadline: Date.now() + 15_000, record: (disposition: ProviderDisposition) => dispositions.push(disposition),
        stillConsented: async () => consent,
      };
      async function send(_url: string, method: "GET" | "POST") {
        requests.push(method);
        return { statusCode: 200 } as IncomingMessage;
      }
      const tag = await sendClarityRequest("https://www.clarity.ms/tag/synthetic", "tag", {}, null, controls, send);
      expect(tag.statusCode).toBe(200);

      const revoked = join(directory, "revoked");
      writeFileSync(revoked, "synthetic revocation", { flag: "wx", mode: 0o600 });
      await expect(sendClarityRequest(collectionUrl, "collection", {}, Buffer.from("synthetic"), controls, send))
        .rejects.toThrow("CLARITY_STANDING_TRANSPORT_REFUSED");
      await rm(revoked);
      consent = false;
      await expect(sendClarityRequest(collectionUrl, "collection", {}, Buffer.from("synthetic"), controls, send))
        .rejects.toThrow("CLARITY_CONSENT_EXPIRED");
      expect(requests).toEqual(["GET"]);
      expect(dispositions).toEqual(["unconfirmed"]);
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("the controlled Clarity chain uses the approved tag, SDK and collection in order", async ({ page, context, baseURL, openApplicationPage }) => {
    const collectorPosts: string[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && URL.parse(request.url())?.pathname === "/collect") {
        collectorPosts.push(request.url());
      }
    });
    const statuses = await verifyClarityJourney({ page, context, baseURL, openApplicationPage }, { chain: "bound" });
    expect(statuses).toEqual({ tag: 200, sdk: 200, collection: 204 });
    expect(collectorPosts).toEqual(["https://f.clarity.ms/collect"]);
  });

  test("collection started during a pending SDK stays blocked when the SDK fails", async ({ page, context, baseURL, openApplicationPage }) => {
    await verifyClarityJourney({ page, context, baseURL, openApplicationPage }, { chain: "bound", failSdk: true });
  });

  test("records the navigation step when the live journey stops before any provider request", async ({ page, context, baseURL }) => {
    const directory = await mkdtemp(join(tmpdir(), "clarity-browser-checkpoint-"));
    const output = join(directory, "browser-result.json");
    try {
      await expect(verifyClarityJourney({
        page, context, baseURL,
        async openApplicationPage() { throw new Error("CLARITY_SYNTHETIC_NAVIGATION_FAILED"); },
      }, {}, { ...requireInputs(baseURL), mode: "live", output })).rejects.toThrow("CLARITY_SYNTHETIC_NAVIGATION_FAILED");

      expect(JSON.parse(await readFile(output + ".checkpoint", "utf8"))).toEqual({
        mode: "live",
        lanes: { tag: "not-attempted", sdk: "not-attempted", collection: "not-attempted" },
        refusals: { applicationMethod: 0, applicationDiagnostic: 0, unsupportedRoute: 0, consentOrWindow: 0, budget: 0, providerTransport: 0 },
        preProviderStep: "navigation",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  const initialDocumentFailures = [
    {
      name: "an HTTP denial before consent controls", status: 403,
      body: "<p>Unavailable</p>", declineControl: "not-checked",
      preProviderStep: "document-status", failure: /CLARITY_INITIAL_DOCUMENT_UNSUCCESSFUL/u,
    },
    {
      name: "an unexpected successful document without a decline control", status: 200, path: "/other-page",
      body: "<p>Content</p>", declineControl: "absent",
      preProviderStep: "consent-controls", failure: /data-analytics-consent-action="decline"/u,
      browser: {
        matchesLocalePath: false, hasMainLandmark: false, successfulScriptResponses: 0,
        rejectedScriptResponses: 0, failedScriptRequests: 0, uncaughtPageError: false,
      },
    },
    {
      name: "a successful localized document with failed client scripts", status: 200,
      body: '<main id="main-content"></main>' + [
        "/_next/static/success.js", "/_next/static/unavailable.js", "/_next/static/wrong-media.js",
        "/_next/static/aborted.js", "/other.js",
      ].map(path => `<script src="${path}"></script>`).join(""),
      scriptResponses: {
        "/_next/static/success.js": { status: 200, contentType: "application/javascript", body: 'throw new Error("synthetic exception");' },
        "/_next/static/unavailable.js": { status: 404, contentType: "text/javascript", body: "" },
        "/_next/static/wrong-media.js": { status: 200, contentType: "text/plain", body: "void 0;" },
        "/_next/static/aborted.js": null,
        "/other.js": { status: 200, contentType: "text/javascript", body: "void 0;" },
      },
      declineControl: "absent", preProviderStep: "consent-controls", failure: /data-analytics-consent-action="decline"/u,
      browser: {
        matchesLocalePath: true, hasMainLandmark: true, successfulScriptResponses: 1,
        rejectedScriptResponses: 2, failedScriptRequests: 1, uncaughtPageError: true,
      },
    },
    {
      name: "a successful document with a hidden decline control", status: 200,
      body: '<button hidden data-analytics-consent-action="decline">Decline</button>', declineControl: "hidden",
      preProviderStep: "consent-controls", failure: /data-analytics-consent-action="decline"/u,
    },
  ] as const;

  for (const scenario of initialDocumentFailures) {
    const { name, status, body, declineControl, preProviderStep, failure } = scenario;
    test(`records ${name} without a provider request`, async ({ page, context, baseURL }) => {
      const directory = await mkdtemp(join(tmpdir(), "clarity-initial-document-"));
      const output = join(directory, "browser-result.json");
      const inputs = requireInputs(baseURL);
      const applicationURL = new URL("path" in scenario ? scenario.path : "/en-CA", inputs.origin).href;
      try {
        await page.route(applicationURL, route => route.fulfill({
          status, contentType: "text/html", body: '<!doctype html><link rel="icon" href="data:,">' + body,
        }));
        if ("scriptResponses" in scenario) {
          for (const [path, response] of Object.entries(scenario.scriptResponses)) {
            await page.route(new URL(path, inputs.origin).href, route => response ? route.fulfill(response) : route.abort("failed"));
          }
        }
        await expect(verifyClarityJourney({
          page, context, baseURL,
          openApplicationPage: browserPage => browserPage.goto(applicationURL),
        }, {}, { ...inputs, mode: "live", output })).rejects.toThrow(failure);
        expect(JSON.parse(await readFile(output + ".checkpoint", "utf8"))).toEqual({
          mode: "live",
          lanes: { tag: "not-attempted", sdk: "not-attempted", collection: "not-attempted" },
          refusals: { applicationMethod: 0, applicationDiagnostic: 0, unsupportedRoute: 0, consentOrWindow: 0, budget: 0, providerTransport: 0 },
          preProviderStep,
          initialDocument: { status, matchesSiteOrigin: true, declineControl,
            ...("browser" in scenario ? { browser: scenario.browser } : {}) },
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  }

  test("records the denied reload response and saved preference when the manage control is absent", async ({ page, context, baseURL }) => {
    const directory = await mkdtemp(join(tmpdir(), "clarity-denial-reload-"));
    const output = join(directory, "browser-result.json");
    const inputs = requireInputs(baseURL);
    const applicationURL = new URL("/en-CA", inputs.origin).href;
    let initialDocument = true;
    try {
      await page.route(applicationURL, async route => {
        const loadingInitialDocument = initialDocument;
        initialDocument = false;
        await route.fulfill({
          status: loadingInitialDocument ? 200 : 403,
          contentType: "text/html",
          body: loadingInitialDocument
            ? '<!doctype html><link rel="icon" href="data:,"><button data-analytics-consent-action="decline">Decline</button>'
            : '<!doctype html><link rel="icon" href="data:,"><p>Unavailable</p>',
        });
      });
      await expect(verifyClarityJourney({
        page, context, baseURL,
        openApplicationPage: (browserPage, path) => browserPage.goto(new URL(path, inputs.origin).href),
      }, {}, { ...inputs, mode: "live", output })).rejects.toThrow(/data-analytics-consent-action="manage"/u);

      expect(JSON.parse(await readFile(output + ".checkpoint", "utf8"))).toEqual({
        mode: "live",
        lanes: { tag: "not-attempted", sdk: "not-attempted", collection: "not-attempted" },
        refusals: { applicationMethod: 0, applicationDiagnostic: 0, unsupportedRoute: 0, consentOrWindow: 0, budget: 0, providerTransport: 0 },
        preProviderStep: "persisted-denial-controls",
        persistedDenialReload: { status: 403, matchesSiteOrigin: true, preference: "absent" },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("reports the failed script response check without delivering rejected JavaScript", async () => {
    for (const failure of ["headers", "body", "destinations", "consent", "delivery", null] as const) {
      const refusedTag = controlledBoundTag.replace(boundCollectionUrl, "https://k.clarity.ms/collect") +
        '"https://private.clarity.ms/collect?private=sentinel"';
      const body = Buffer.from(failure === "destinations" ? refusedTag : controlledBoundTag);
      const response: ScriptResponse = Object.assign(Readable.from([body]), {
        complete: failure !== "body",
        headers: {},
        headersDistinct: { "content-type": [failure === "headers" ? "text/plain" : "text/javascript"] },
      });

      const failures: unknown[] = [];
      const fulfillments: unknown[] = [];
      const delivery = fulfillProviderScript({
        async fulfill(message) {
          fulfillments.push(message);
          if (failure === "delivery") throw new Error("private browser failure");
        },
      }, response, "tag", {
        stillConsented: async () => failure !== "consent",
        recordScriptFailure: (stage, tagDestinations) => failures.push({ stage, tagDestinations }),
      });

      if (failure) await expect(delivery).rejects.toThrow();
      else await delivery;
      const tagDestinations = failure === "destinations" ? {
        matchesApprovedDestinations: false, approvedSdkPresent: true, approvedCollectorPresent: false,
        destinationCount: 3, sdkVersions: ["0.8.78"], collectorHosts: ["k.clarity.ms"],
      } : undefined;
      expect(failures).toEqual(failure ? [{ stage: failure, tagDestinations }] : []);
      expect(fulfillments).toEqual(!failure || failure === "delivery" ? [{
        status: 200, contentType: "text/javascript", body: Buffer.from(controlledBoundTag),
      }] : []);
    }
  });

  test("bound Clarity tag refuses a missing, changed or additional provider route", () => {
    expect(() => requireBoundTag(controlledBoundTag)).not.toThrow();
    for (const body of [
      controlledTag,
      controlledBoundTag.replace("/0.8.78/", "/0.8.79/"),
      controlledBoundTag.replace(boundSdkUrl, boundSdkUrl + "?v=1"),
      controlledBoundTag.replace(boundCollectionUrl, collectionUrl),
      controlledBoundTag.replace(boundCollectionUrl, "https://k.clarity.ms/collect"),
      controlledBoundTag + '"https://a.clarity.ms/collect"',
    ]) {
      expect(() => requireBoundTag(body)).toThrow("CLARITY_TAG_DESTINATIONS_REFUSED");
    }
  });

  test("a future-dated saved Clarity grant refuses collection through the browser route", async ({ page, context, baseURL, openApplicationPage }) => {
    await verifyClarityJourney({ page, context, baseURL, openApplicationPage }, { invalidCollectionPreference: "future-dated" });
  });

  test("expiry after the approved SDK refuses collection during advertising observation", async ({ page, context, baseURL, openApplicationPage }) => {
    await verifyClarityJourney({ page, context, baseURL, openApplicationPage }, {
      chain: "bound", invalidCollectionPreference: "expired-during-observation",
    });
  });
}
