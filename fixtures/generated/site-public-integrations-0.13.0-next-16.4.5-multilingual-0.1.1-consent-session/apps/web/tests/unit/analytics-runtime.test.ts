import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createAnalyticsConsentContext,
  createAnalyticsConsentRecord as createRecord,
  type AnalyticsCollectionContext,
  type AnalyticsConsentContextEntry,
  type AnalyticsConsentRecordV3,
  type AnalyticsPurposeDecision,
} from "../../src/integrations/analytics/analytics-consent-state";
import type {
  AnalyticsPurposeIdentifier,
  AnalyticsSettings,
} from "../../src/integrations/analytics/analytics-provider-contract";
import {
  analyticsConsentStorageKey,
  getBrowserAnalyticsConsentSession,
} from "../../src/integrations/analytics/analytics-runtime";

const now = new Date("2026-08-27T12:00:00.000Z");
const analyticsSettings: AnalyticsSettings = {
  consent: { policy: "explicit-opt-in" },
  providers: {
    cloudflareWebAnalytics: true,
    googleAnalytics4: true,
    microsoftClarity: {
      audience: "not-directed-to-minors",
    },
  },
  operationalIntegrations: {},
};

function collectionContext(context: readonly AnalyticsConsentContextEntry[], enabled = true): AnalyticsCollectionContext {
  const destinations = [
    { provider: "cloudflare-web-analytics", destination: "0123456789abcdef0123456789abcdef" },
    { provider: "google-analytics-4", destination: "G-TEST123456" },
    { provider: "microsoft-clarity", destination: "qatest1234" },
  ] as const;
  return { collectionEnabled: enabled, applicationEnvironment: "staging",
    siteOrigin: context.some(entry => entry.provider === "microsoft-clarity") ? "https://qa.analytics-test.invalid" : null,
    destinations: destinations.filter(entry => context.some(selected => selected.provider === entry.provider)),
  };
}
function createAnalyticsConsentRecord(decisions: readonly AnalyticsPurposeDecision[], context: readonly AnalyticsConsentContextEntry[], date: Date) {
  return createRecord(decisions, context, collectionContext(context), date);
}

type StorageListener = (event: StorageEvent) => void;

type TestScript = {
  async: boolean;
  dataset: Record<string, string>;
  defer: boolean;
  id: string;
  remove: () => void;
  src: string;
};

function purposeDecisions(
  settings: AnalyticsSettings,
  granted: readonly AnalyticsPurposeIdentifier[],
): readonly AnalyticsPurposeDecision[] {
  const grantedPurposes = new Set(granted);
  return createAnalyticsConsentContext(settings).map(({ purpose }) => ({
    purpose,
    decision: grantedPurposes.has(purpose) ? "granted" : "denied",
  }));
}

function storedRecord(
  settings: AnalyticsSettings,
  granted: readonly AnalyticsPurposeIdentifier[],
): AnalyticsConsentRecordV3 {
  return createAnalyticsConsentRecord(
    purposeDecisions(settings, granted),
    createAnalyticsConsentContext(settings),
    now,
  );
}

function createTestBrowser(
  initialStorage: Readonly<Record<string, string>> = {},
  cookies = "egeria_nonproduction_ga=one; egeria_nonproduction_ga_TEST123456=two; _ga=unrelated; egeria_production_ga=production; egeria_nonproduction_ga_OTHER123=other; _clck=three; _clsk=four; session=keep",
  emptyProviderGlobals = false,
) {
  const effects: string[] = [];
  const cookieWrites: string[] = [];
  const scripts: TestScript[] = [];
  const storedValues = new Map(Object.entries(initialStorage));
  const storageListeners = new Set<StorageListener>();

  const localStorage = {
    getItem: vi.fn((key: string) => {
      effects.push(`storage:get:${key}`);
      return storedValues.get(key) ?? null;
    }),
    removeItem: vi.fn((key: string) => {
      effects.push(`storage:remove:${key}`);
      storedValues.delete(key);
    }),
    setItem: vi.fn((key: string, value: string) => {
      effects.push(`storage:set:${key}`);
      storedValues.set(key, value);
    }),
  };
  const sessionStorage = {};
  const dataLayer = {
    entries: [] as unknown[][],
    rawEntries: [] as unknown[],
    push(parameters: unknown) {
      const normalized = Array.from(parameters as ArrayLike<unknown>);
      this.rawEntries.push(parameters);
      this.entries.push(normalized);
      effects.push(`google:${String(normalized[0])}:${String(normalized[1])}`);
      return this.entries.length;
    },
  };
  const clarity = vi.fn((...parameters: unknown[]) => {
    effects.push(`clarity:${String(parameters[0])}:${JSON.stringify(parameters[1])}`);
  });
  const reload = vi.fn(() => effects.push("reload"));
  const addEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === "storage") {
        storageListeners.add(listener as StorageListener);
      }
    },
  );
  const removeEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === "storage") {
        storageListeners.delete(listener as StorageListener);
      }
    },
  );
  const document = {
    get cookie() {
      return cookies;
    },
    set cookie(value: string) {
      cookieWrites.push(value);
      effects.push(`cookie:${value}`);
    },
    createElement: () => {
      const script: TestScript = {
        async: false,
        dataset: {},
        defer: false,
        id: "",
        remove: () => {
          effects.push(`remove-script:${script.id}`);
          const index = scripts.indexOf(script);
          if (index >= 0) scripts.splice(index, 1);
        },
        src: "",
      };
      return script;
    },
    getElementById: (identifier: string) =>
      scripts.find(({ id }) => id === identifier) ?? null,
    head: {
      append: (script: TestScript) => {
        scripts.push(script);
        effects.push(`append:${script.id}`);
      },
    },
  };
  const window = {
    addEventListener,
    clarity,
    dataLayer,
    localStorage,
    location: {
      hostname: "qa.analytics-test.invalid",
      origin: "https://qa.analytics-test.invalid",
      reload,
    },
    removeEventListener,
    sessionStorage,
  };

  if (emptyProviderGlobals) {
    Reflect.deleteProperty(window, "dataLayer");
    Reflect.deleteProperty(window, "clarity");
  }
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);

  return {
    window,
    addEventListener,
    clarity,
    cookieWrites,
    dataLayer,
    effects,
    localStorage,
    reload,
    removeEventListener,
    scripts,
    sessionStorage,
    storedValues,
    dispatchStorage(
      newValue: string | null,
      key: string | null = analyticsConsentStorageKey,
      storageArea: Storage | null = localStorage as unknown as Storage,
    ) {
      for (const listener of [...storageListeners]) {
        listener({ key, newValue, storageArea } as StorageEvent);
      }
    },
  };
}

function effectIndex(effects: readonly string[], prefix: string): number {
  return effects.findIndex((effect) => effect.startsWith(prefix));
}

describe("analytics consent runtime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.stubEnv("NEXT_PUBLIC_APPLICATION_ENVIRONMENT", "staging");
    vi.stubEnv("NEXT_PUBLIC_ANALYTICS_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN", "0123456789abcdef0123456789abcdef");
    vi.stubEnv("NEXT_PUBLIC_GA4_MEASUREMENT_ID", "G-TEST123456");
    vi.stubEnv("NEXT_PUBLIC_CLARITY_PROJECT_ID", "qatest1234");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://qa.analytics-test.invalid");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const key = analyticsConsentStorageKey;
  const google = "audience-measurement";
  const cloudflare = "aggregate-traffic-and-performance";
  const clarity = "consented-experience-analysis";
  const denied = purposeDecisions(analyticsSettings, []);
  const decide = (...granted: AnalyticsPurposeIdentifier[]) => purposeDecisions(analyticsSettings, granted);
  const record = (...granted: AnalyticsPurposeIdentifier[]) => JSON.stringify(storedRecord(analyticsSettings, granted));
  const failStorage = () => { throw new Error("storage unavailable"); };
  const present = (browser: ReturnType<typeof createTestBrowser>) => browser.scripts.map(({ id }) => id);
  const storageListeners = (browser: ReturnType<typeof createTestBrowser>) =>
    browser.addEventListener.mock.calls.filter(([event]) => event === "storage").length -
    browser.removeEventListener.mock.calls.filter(([event]) => event === "storage").length;

  it.each([false, true])("withdraws only Cloudflare without cookie access (retain GA4: %s)", retainGoogle => {
    const retained = retainGoogle ? [google] as const : [];
    const browser = createTestBrowser({ [key]: record(cloudflare, ...retained) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const observed = vi.fn(() => session.getSnapshot().decisions);
    const unsubscribe = session.subscribe(observed);
    expect(present(browser)).toContain("analytics-cloudflare-web-analytics");
    observed.mockClear();

    const get = vi.fn(() => { throw new Error("cookie access denied"); });
    const set = vi.fn();
    Object.defineProperty(document, "cookie", { configurable: true, get, set });
    const decisions = decide(...retained);
    expect(session.save(decisions)).toEqual({ persistence: "persisted", reloading: true });
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(present(browser)).toEqual(retainGoogle ? ["analytics-google-analytics-4"] : []);
    expect(observed).toHaveBeenCalledOnce();
    expect(observed).toHaveReturnedWith(decisions);
    expect(browser.reload).toHaveBeenCalledOnce();
    unsubscribe();
  });

  describe.each(["local save", "remote event"] as const)("%s", route => {
    it.each(["read", "first expiration", "every expiration"] as const)(
      "completes a partial withdrawal when the cookie %s fails", failure => {
        const browser = createTestBrowser({ [key]: record(cloudflare, google, clarity) });
        const session = getBrowserAnalyticsConsentSession(analyticsSettings);
        const observed = vi.fn(() => ({ decisions: session.getSnapshot().decisions, scripts: present(browser) }));
        const unsubscribe = session.subscribe(observed);
        expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics", "analytics-google-analytics-4", "analytics-microsoft-clarity"]);
        observed.mockClear();
        const googleCommand = vi.fn();
        Reflect.set(browser.window, "gtag", googleCommand);
        browser.clarity.mockClear();
        const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
        const marker = "synthetic-private-cookie-marker";
        const get = vi.fn(() => {
          if (failure === "read") throw new Error(marker);
          return "_clck=" + marker + "; egeria_nonproduction_ga=a; egeria_nonproduction_ga_TEST123456=b; _clsk=c; _ga=other; egeria_production_ga=other; egeria_nonproduction_ga_OTHER123=other; session=other";
        });
        const attempted: string[] = [];
        function expire(value: string) {
          attempted.push(value);
          if (failure === "every expiration" || attempted.length === 1) throw new Error(marker);
        }
        Object.defineProperty(document, "cookie", { configurable: true, get, set: expire });

        const kept = decide(cloudflare);
        if (route === "local save") {
          expect(session.save(kept)).toEqual({ persistence: "persisted", reloading: true });
        } else {
          const value = record(cloudflare);
          browser.storedValues.set(key, value);
          browser.dispatchStorage(value);
        }
        const expiry = (name: string, domain = "") =>
          name + "=; Max-Age=0; Path=/;" + (domain ? " Domain=" + domain + ";" : "") + " SameSite=Lax";
        expect(get).toHaveBeenCalledOnce();
        expect(attempted).toEqual(failure === "read" ? [] : [
          expiry("_clck"), expiry("_clck", "qa.analytics-test.invalid"), expiry("_clck", "analytics-test.invalid"),
          expiry("egeria_nonproduction_ga"), expiry("egeria_nonproduction_ga_TEST123456"),
          expiry("_clsk"), expiry("_clsk", "qa.analytics-test.invalid"), expiry("_clsk", "analytics-test.invalid"),
        ]);
        expect(diagnostic.mock.calls).toEqual([["ANALYTICS_CONSENT_PROVIDER_FAILED"]]);
        expect(googleCommand).toHaveBeenCalledWith("consent", "update", expect.objectContaining({ analytics_storage: "denied" }));
        expect(browser.clarity.mock.calls).toEqual([["consentv2", { analytics_Storage: "denied", ad_Storage: "denied" }], ["consent", false]]);
        expect(session.getSnapshot()).toMatchObject({ decisions: kept, persistence: "persisted" });
        expect(observed).toHaveBeenCalledOnce();
        expect(observed).toHaveReturnedWith({ decisions: kept, scripts: ["analytics-cloudflare-web-analytics"] });
        expect(browser.reload).toHaveBeenCalledOnce();
        unsubscribe();
      },
    );
  });

  it("holds a disputed GA4 withdrawal through a stale event and retry, then reloads once on verified regrant", () => {
    const staleGrant = record(google);
    const browser = createTestBrowser({ [key]: staleGrant });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const observed = vi.fn(() => session.getSnapshot().decisions);
    const unsubscribe = session.subscribe(observed);
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);
    observed.mockClear();
    const get = vi.fn(() => { throw new Error("synthetic cookie access denied"); });
    const set = vi.fn();
    Object.defineProperty(document, "cookie", { configurable: true, get, set });
    vi.spyOn(console, "error").mockImplementation(() => {});
    browser.localStorage.setItem.mockImplementationOnce(failStorage).mockImplementationOnce(failStorage);
    browser.localStorage.removeItem.mockImplementationOnce(failStorage).mockImplementationOnce(failStorage);

    const disputed = { persistence: "stale-grant-retained", reloading: false };
    expect(session.save(denied)).toEqual(disputed);
    expect(get).toHaveBeenCalledOnce();
    expect(set).not.toHaveBeenCalled();
    expect(observed).toHaveBeenCalledOnce();
    expect(observed).toHaveReturnedWith(denied);
    expect(present(browser)).toEqual([]);
    browser.dispatchStorage(staleGrant);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: denied, persistence: "stale-grant-retained" });
    expect(getBrowserAnalyticsConsentSession(analyticsSettings).save(denied)).toEqual(disputed);
    expect(browser.storedValues.get(key)).toBe(staleGrant);
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();

    expect(session.save(decide(google))).toEqual({ persistence: "persisted", reloading: true });
    expect(session.getSnapshot()).toMatchObject({ decisions: decide(google), persistence: "persisted" });
    expect(session.getSnapshot().retry).toBeUndefined();
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);
    expect(present(browser)).toEqual([]);
    unsubscribe();
  });

  it("revokes active providers from a verified remote choice while no controls are subscribed", () => {
    const browser = createTestBrowser({ [key]: record(google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const unsubscribe = session.subscribe(vi.fn());
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);
    unsubscribe();
    expect(storageListeners(browser)).toBe(1);

    const denial = record();
    browser.storedValues.set(key, denial);
    browser.dispatchStorage(denial);

    expect(present(browser)).toEqual([]);
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(session.getSnapshot().decisions).toEqual(denied);
  });

  it("uses a stable denied seed without reading storage or loading provider code", () => {
    const browser = createTestBrowser({ [key]: record(google) }, "", true);
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, hasChoice: false });
    expect(session.getSnapshot()).toBe(session.getSnapshot());
    expect(browser.effects).toEqual([]);
    expect(storageListeners(browser)).toBe(0);
  });

  it.each([
    [google, "analytics-google-analytics-4"],
    [cloudflare, "analytics-cloudflare-web-analytics"],
    [clarity, "analytics-microsoft-clarity"],
  ] as const)("loads only the configured provider for a verified %s grant", (purpose, scriptId) => {
    const browser = createTestBrowser({ [key]: record(purpose) }, "", true);
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    expect(session.getSnapshot()).toEqual({ decisions: decide(purpose), hasChoice: true, persistence: "persisted" });
    expect(present(browser)).toEqual([scriptId]);
    const first = session.getSnapshot();
    const off = session.subscribe(() => {});
    off();
    expect(session.getSnapshot()).toBe(first);
    expect(storageListeners(browser)).toBe(1);
  });

  it("removes idle listeners after the last unsubscribe and verifies the current record on return", () => {
    const browser = createTestBrowser();
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = session.subscribe(first);
    const offSecond = session.subscribe(second);
    expect(storageListeners(browser)).toBe(1);
    offFirst();
    offFirst();
    expect(storageListeners(browser)).toBe(1);
    offSecond();
    expect(storageListeners(browser)).toBe(0);

    browser.storedValues.set(key, record(google));
    expect(present(browser)).toEqual([]);
    const resumed = getBrowserAnalyticsConsentSession(structuredClone(analyticsSettings));
    expect(resumed).toBe(session);
    resumed.subscribe(second);
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);
  });

  it("isolates separate documents and consent settings without retaining the old listener", () => {
    const first = createTestBrowser({ [key]: record(google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const unsubscribe = session.subscribe(() => {});
    const googleOnly: AnalyticsSettings = { ...analyticsSettings, providers: { googleAnalytics4: true } };
    const differentContext = getBrowserAnalyticsConsentSession(googleOnly);
    const differentOff = differentContext.subscribe(() => {});
    expect(differentContext).not.toBe(session);
    expect(differentContext.getSnapshot()).toMatchObject({ decisions: purposeDecisions(googleOnly, []), hasChoice: false });
    expect(present(first)).toEqual([]);
    expect(storageListeners(first)).toBe(1);
    unsubscribe();
    differentOff();
    expect(storageListeners(first)).toBe(0);

    const second = createTestBrowser();
    const newDocument = getBrowserAnalyticsConsentSession(analyticsSettings);
    newDocument.subscribe(() => {});
    expect(newDocument).not.toBe(session);
    expect(newDocument.getSnapshot()).toMatchObject({ decisions: denied, hasChoice: false });
    expect(present(second)).toEqual([]);
  });

  it("completes a handoff before an outgoing subscriber activates a third session", () => {
    const browser = createTestBrowser({ [key]: record(google) });
    const first = getBrowserAnalyticsConsentSession(analyticsSettings);
    const middle = getBrowserAnalyticsConsentSession({ ...analyticsSettings, providers: { googleAnalytics4: true } });
    const lastSettings: AnalyticsSettings = {
      ...analyticsSettings,
      providers: { microsoftClarity: { audience: "not-directed-to-minors" } },
    };
    const last = getBrowserAnalyticsConsentSession(lastSettings);
    let unsubscribeLast: (() => void) | undefined;
    const unsubscribeFirst = first.subscribe(() => {
      if (first.getSnapshot().hasChoice) return;
      browser.storedValues.set(key, JSON.stringify(storedRecord(lastSettings, [clarity])));
      unsubscribeLast = last.subscribe(() => {});
    });
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);

    const unsubscribeMiddle = middle.subscribe(() => {});
    expect(present(browser)).toEqual(["analytics-microsoft-clarity"]);
    expect(storageListeners(browser)).toBe(1);
    expect(middle.getSnapshot().hasChoice).toBe(false);
    unsubscribeFirst();
    unsubscribeMiddle();
    unsubscribeLast?.();
    expect(storageListeners(browser)).toBe(1);

    const denial = JSON.stringify(storedRecord(lastSettings, []));
    browser.storedValues.set(key, denial);
    browser.dispatchStorage(denial);
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(present(browser)).toEqual([]);
    expect(storageListeners(browser)).toBe(0);
  });

  it.each(["subscribe", "save"] as const)("keeps one owner when a retained handle calls %s after revisiting its context", action => {
    const browser = createTestBrowser({ [key]: timedRecord(-1_000) });
    const original = getBrowserAnalyticsConsentSession(analyticsSettings);
    const unsubscribeOriginal = original.subscribe(() => {});
    const other = getBrowserAnalyticsConsentSession({ ...analyticsSettings, providers: { cloudflareWebAnalytics: true } });
    const unsubscribeOther = other.subscribe(() => {});
    expect(storageListeners(browser)).toBe(1);
    expect(present(browser)).toEqual([]);

    browser.storedValues.set(key, record(google));
    const revisited = getBrowserAnalyticsConsentSession(structuredClone(analyticsSettings));
    const unsubscribeRevisited = revisited.subscribe(() => {});
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);
    expect(storageListeners(browser)).toBe(1);

    let unsubscribeLate: (() => void) | undefined;
    if (action === "subscribe") unsubscribeLate = original.subscribe(() => {});
    else expect(original.save(decide(google))).toEqual({ persistence: "persisted", reloading: false });
    expect(storageListeners(browser)).toBe(1);
    expect(revisited).toBe(original);
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);

    const denial = record();
    browser.storedValues.set(key, denial);
    browser.dispatchStorage(denial);
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(present(browser)).toEqual([]);
    unsubscribeLate?.();
    unsubscribeRevisited();
    unsubscribeOther();
    unsubscribeOriginal();
    expect(storageListeners(browser)).toBe(0);
  });

  it.each([
    ["GA4", "context switch"],
    ["Clarity", "context switch"],
    ["GA4", "local withdrawal"],
    ["Clarity", "local withdrawal"],
    ["GA4", "remote withdrawal"],
    ["Clarity", "remote withdrawal"],
  ] as const)("finishes a %s reduction after a throwing provider callback during %s", (provider, action) => {
    const browser = createTestBrowser({ [key]: record(google, clarity) });
    const outgoing = getBrowserAnalyticsConsentSession(analyticsSettings);
    const observed = vi.fn();
    const unsubscribe = outgoing.subscribe(observed);
    observed.mockClear();
    expect(present(browser)).toEqual(["analytics-google-analytics-4", "analytics-microsoft-clarity"]);

    const decisionsAtCallback: (readonly AnalyticsPurposeDecision[])[] = [];
    const failDenial = () => {
      decisionsAtCallback.push(outgoing.getSnapshot().decisions);
      throw new Error("synthetic provider callback detail");
    };
    const notifyGoogle = vi.fn(() => {
      if (provider === "GA4") failDenial();
    });
    Reflect.set(browser.window, "gtag", notifyGoogle);
    browser.clarity.mockClear();
    if (provider === "Clarity") browser.clarity.mockImplementation(failDenial);
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});

    if (action === "context switch") {
      const settings: AnalyticsSettings = { ...analyticsSettings, providers: { cloudflareWebAnalytics: true } };
      browser.storedValues.set(key, JSON.stringify(storedRecord(settings, [cloudflare])));
      const incoming = getBrowserAnalyticsConsentSession(settings);
      const nextSubscriber = vi.fn();
      const unsubscribeIncoming = incoming.subscribe(nextSubscriber);
      expect(incoming.getSnapshot().decisions).toEqual(purposeDecisions(settings, [cloudflare]));
      expect(nextSubscriber).toHaveBeenCalledOnce();
      expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics"]);
      expect(storageListeners(browser)).toBe(1);
      expect(browser.reload).not.toHaveBeenCalled();
      unsubscribeIncoming();
    } else {
      if (action === "local withdrawal") {
        expect(outgoing.save(denied)).toEqual({ persistence: "persisted", reloading: true });
      } else {
        browser.storedValues.set(key, record());
        browser.dispatchStorage(record());
      }
      expect(present(browser)).toEqual([]);
      expect(browser.reload).toHaveBeenCalledOnce();
    }

    expect(observed).toHaveBeenCalledOnce();
    expect(outgoing.getSnapshot().decisions).toEqual(denied);
    expect(decisionsAtCallback).toEqual(provider === "GA4" ? [denied] : [denied, denied]);
    expect(notifyGoogle).toHaveBeenCalledWith("consent", "update", expect.objectContaining({ analytics_storage: "denied" }));
    expect(browser.clarity.mock.calls).toEqual([
      ["consentv2", { analytics_Storage: "denied", ad_Storage: "denied" }],
      ["consent", false],
    ]);
    for (const cookie of ["egeria_nonproduction_ga", "egeria_nonproduction_ga_TEST123456", "_clck", "_clsk"]) {
      expect(browser.cookieWrites).toContain(`${cookie}=; Max-Age=0; Path=/; SameSite=Lax`);
    }
    expect(diagnostic.mock.calls).toEqual(Array.from({ length: decisionsAtCallback.length }, () => ["ANALYTICS_CONSENT_PROVIDER_FAILED"]));
    unsubscribe();
  });

  it.each(["corrupt", "expired", "wrong context", "absent", "unreadable"] as const)(
    "begins denied when storage is %s",
    state => {
      const valid = storedRecord(analyticsSettings, [google]);
      const expired = createAnalyticsConsentRecord(decide(google), createAnalyticsConsentContext(analyticsSettings), new Date("2025-08-27T12:00:00Z"));
      const stored = {
        corrupt: "{",
        expired: JSON.stringify(expired),
        "wrong context": JSON.stringify({ ...valid, collectionContext: { ...valid.collectionContext, siteOrigin: "https://other.invalid" } }),
        absent: null,
        unreadable: JSON.stringify(valid),
      }[state];
      const browser = createTestBrowser(stored === null ? {} : { [key]: stored });
      if (state === "unreadable") browser.localStorage.getItem.mockImplementation(failStorage);
      const session = getBrowserAnalyticsConsentSession(analyticsSettings);
      session.subscribe(() => {});
      expect(session.getSnapshot()).toMatchObject({ decisions: denied, hasChoice: false });
      expect(present(browser)).toEqual([]);
    },
  );

  it("preserves a session-only choice through remount without notifying another document", () => {
    const browser = createTestBrowser();
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const unsubscribe = session.subscribe(() => {});
    browser.localStorage.setItem.mockImplementation(failStorage);
    expect(session.save(decide(google))).toEqual({ persistence: "session-only", reloading: false });
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);
    expect(browser.storedValues.has(key)).toBe(false);
    unsubscribe();
    getBrowserAnalyticsConsentSession(structuredClone(analyticsSettings)).subscribe(() => {});
    expect(session.getSnapshot()).toEqual({ decisions: decide(google), hasChoice: true, persistence: "session-only" });
    const other = createTestBrowser();
    expect(getBrowserAnalyticsConsentSession(analyticsSettings).getSnapshot().decisions).toEqual(denied);
    expect(present(other)).toEqual([]);
  });

  it.each(["absent remaining record", "verified record"] as const)(
    "stops only the withdrawn provider and reloads after a %s",
    mode => {
      const browser = createTestBrowser({ [key]: record(google, clarity) });
      const session = getBrowserAnalyticsConsentSession(analyticsSettings);
      session.subscribe(() => {});
      if (mode === "absent remaining record") browser.localStorage.setItem.mockImplementation(failStorage);
      const result = session.save(decide(clarity));
      expect(result).toEqual({
        persistence: mode === "verified record" ? "persisted" : "session-only", reloading: true,
      });
      expect(present(browser)).toEqual(mode === "verified record" ? ["analytics-microsoft-clarity"] : []);
      expect(browser.reload).toHaveBeenCalledOnce();
      expect(effectIndex(browser.effects, "remove-script:analytics-google-analytics-4")).toBeLessThan(effectIndex(browser.effects, "reload"));
      expect(browser.cookieWrites.some(value => value.startsWith("egeria_nonproduction_ga="))).toBe(true);
      expect(browser.cookieWrites.some(value => /^(?:_ga|egeria_production_ga|egeria_nonproduction_ga_OTHER123|session)=/u.test(value))).toBe(false);
    },
  );

  it("preserves a disputed mixed choice and refuses a stale grant across remounts", () => {
    const stale = record(google);
    const browser = createTestBrowser({ [key]: stale });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    browser.localStorage.setItem.mockImplementation(failStorage);
    browser.localStorage.removeItem.mockImplementation(failStorage);
    const mixed = decide(clarity);
    expect(session.save(mixed)).toEqual({ persistence: "stale-grant-retained", reloading: false });
    expect(session.getSnapshot()).toMatchObject({ retry: mixed, decisions: denied, persistence: "stale-grant-retained" });
    stop();

    browser.dispatchStorage(stale);
    getBrowserAnalyticsConsentSession(structuredClone(analyticsSettings)).subscribe(() => {});
    expect(session.getSnapshot()).toMatchObject({ retry: mixed, decisions: denied, persistence: "stale-grant-retained" });
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);

    vi.setSystemTime(new Date(now.getTime() + 1_000));
    const accepted = timedRecord(1_000, clarity);
    browser.storedValues.set(key, accepted);
    browser.dispatchStorage(accepted);
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(session.getSnapshot()).toEqual({ decisions: mixed, hasChoice: true, persistence: "persisted" });
    expect(present(browser)).toEqual([]);
  });

  it.each([false, true])("re-allows the entire disputed choice after verified read-back with an initialized loader: %s", initialized => {
    const browser = createTestBrowser({ [key]: record(google) }, "", true);
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    if (initialized) session.subscribe(() => {});
    browser.localStorage.setItem.mockImplementationOnce(failStorage);
    browser.localStorage.removeItem.mockImplementationOnce(failStorage);
    expect(session.save(denied)).toEqual({ persistence: "stale-grant-retained", reloading: false });
    expect(present(browser)).toEqual([]);

    expect(session.save(decide(google))).toEqual({ persistence: "persisted", reloading: initialized });
    expect(session.getSnapshot()).toEqual({ decisions: decide(google), hasChoice: true, persistence: "persisted" });
    expect(browser.reload).toHaveBeenCalledTimes(initialized ? 1 : 0);
    expect(present(browser)).toEqual(initialized ? [] : ["analytics-google-analytics-4"]);
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);
  });

  it.each(["save", "storage event", "disputed save"] as const)(
    "settles withdrawal effects and notifies the other subscriber when a subscriber throws during %s",
    action => {
      const browser = createTestBrowser({ [key]: record(google) });
      const session = getBrowserAnalyticsConsentSession(analyticsSettings);
      const unsubscribeBroken = session.subscribe(() => {
        if (session.getSnapshot().decisions.every(({ decision }) => decision === "denied")) {
          throw new Error("subscriber failure");
        }
      });
      const observedDenial = vi.fn(() => ({
        decisions: session.getSnapshot().decisions,
        scripts: present(browser),
        reloads: browser.reload.mock.calls.length,
      }));
      const unsubscribeHealthy = session.subscribe(observedDenial);
      expect(present(browser)).toEqual(["analytics-google-analytics-4"]);

      const disputed = action === "disputed save";
      if (disputed) {
        browser.localStorage.setItem.mockImplementation(failStorage);
        browser.localStorage.removeItem.mockImplementation(failStorage);
      }
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(() => {
        if (action === "storage event") {
          const denial = record();
          browser.storedValues.set(key, denial);
          browser.dispatchStorage(denial);
        } else {
          session.save(denied);
        }
      }).not.toThrow();

      expect(present(browser)).toEqual([]);
      expect(browser.reload).toHaveBeenCalledTimes(disputed ? 0 : 1);
      expect(observedDenial).toHaveBeenCalledOnce();
      expect(observedDenial).toHaveReturnedWith({ decisions: denied, scripts: [], reloads: disputed ? 0 : 1 });
      expect(session.getSnapshot().persistence).toBe(disputed ? "stale-grant-retained" : "persisted");
      unsubscribeBroken();
      unsubscribeHealthy();
      expect(storageListeners(browser)).toBe(disputed ? 1 : 0);
    },
  );

  it("preserves a disputed mixed choice when switching away and back in one document", () => {
    const stale = record(google, clarity);
    const browser = createTestBrowser({ [key]: stale });
    const original = getBrowserAnalyticsConsentSession(analyticsSettings);
    const unsubscribe = original.subscribe(() => {});
    browser.localStorage.setItem.mockImplementation(failStorage);
    browser.localStorage.removeItem.mockImplementation(failStorage);
    const attempted = decide(clarity, cloudflare);
    expect(original.save(attempted)).toEqual({ persistence: "stale-grant-retained", reloading: false });
    expect(present(browser)).toEqual(["analytics-microsoft-clarity"]);
    unsubscribe();
    expect(storageListeners(browser)).toBe(1);

    const otherSettings: AnalyticsSettings = { ...analyticsSettings, providers: { googleAnalytics4: true } };
    const other = getBrowserAnalyticsConsentSession(otherSettings);
    const unsubscribeOther = other.subscribe(() => {});
    expect(other.getSnapshot()).toMatchObject({ hasChoice: false, decisions: purposeDecisions(otherSettings, []) });
    expect(present(browser)).toEqual([]);
    expect(storageListeners(browser)).toBe(1);
    unsubscribeOther();
    expect(storageListeners(browser)).toBe(0);

    const resumed = getBrowserAnalyticsConsentSession(structuredClone(analyticsSettings));
    resumed.subscribe(() => {});
    browser.dispatchStorage(stale);
    expect(present(browser)).toEqual([]);
    expect(resumed).toBe(original);
    expect(resumed.getSnapshot()).toMatchObject({ decisions: denied, retry: attempted, persistence: "stale-grant-retained" });
    expect(browser.reload).not.toHaveBeenCalled();
    expect(browser.storedValues.get(key)).toBe(stale);
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);

    const verifiedDenial = record();
    browser.storedValues.set(key, verifiedDenial);
    browser.dispatchStorage(verifiedDenial);
    expect(resumed.getSnapshot()).toMatchObject({ decisions: denied, persistence: "persisted" });
    expect(resumed.getSnapshot().retry).toBeUndefined();
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(present(browser)).toEqual([]);
  });

  it.each(["earlier event", "same event", "newly stored grant", "unreadable backing"])("keeps a second denial until both withdrawals verify (%s)", delivery => {
    const initial = delivery === "earlier event" || delivery === "same event"
      ? record(google, clarity, cloudflare) : record(google, cloudflare);
    const browser = createTestBrowser({ [key]: initial });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.localStorage.setItem.mockImplementation(failStorage);
    browser.localStorage.removeItem.mockImplementation(failStorage);
    const requested = decide(clarity, cloudflare);
    const disputed = { persistence: "stale-grant-retained", reloading: false };
    expect(session.save(requested)).toEqual(disputed);

    const stillGrantsClarity = record(clarity, cloudflare);
    const safe = record(cloudflare);
    if (delivery !== "earlier event") browser.storedValues.set(key, stillGrantsClarity);
    if (delivery === "unreadable backing") browser.localStorage.getItem.mockImplementationOnce(failStorage);
    browser.dispatchStorage(safe);
    browser.storedValues.set(key, stillGrantsClarity);
    browser.dispatchStorage(stillGrantsClarity);
    expect(session.getSnapshot()).toMatchObject({ decisions: decide(cloudflare), retry: requested, persistence: disputed.persistence });
    expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics"]);
    expect(browser.reload).not.toHaveBeenCalled();

    browser.storedValues.set(key, safe);
    browser.dispatchStorage(safe);
    expect(session.getSnapshot()).toEqual({ decisions: decide(cloudflare), hasChoice: true, persistence: "persisted" });
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  it.each(["deny all", "partial choice"])("holds withheld purposes when prior storage is unreadable (%s)", choice => {
    const stale = record(google);
    const browser = createTestBrowser({ [key]: stale });
    browser.localStorage.getItem.mockImplementation(failStorage);
    browser.localStorage.setItem.mockImplementation(failStorage);
    browser.localStorage.removeItem.mockImplementation(failStorage);
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    if (choice === "deny all") session.subscribe(() => {});
    const requested = choice === "deny all" ? denied : decide(clarity);

    expect(session.save(requested)).toEqual({ persistence: "stale-grant-retained", reloading: false });
    expect(browser.localStorage.removeItem).toHaveBeenCalledWith(key);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: requested });
    browser.localStorage.getItem.mockImplementation(name => browser.storedValues.get(name) ?? null);
    browser.dispatchStorage(stale);
    expect(present(browser)).toEqual([]);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: requested, persistence: "stale-grant-retained" });
    expect(browser.reload).not.toHaveBeenCalled();

    const safe = choice === "deny all" ? record() : record(clarity);
    browser.storedValues.set(key, safe);
    browser.dispatchStorage(safe);
    if (choice === "partial choice") {
      // The confirmed record withheld Clarity at the same instant as this remote choice.
      expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: requested, persistence: "stale-grant-retained" });
      expect(present(browser)).toEqual([]);
      expect(browser.reload).not.toHaveBeenCalled();
      vi.setSystemTime(new Date(now.getTime() + 1_000));
      const later = timedRecord(1_000, clarity);
      browser.storedValues.set(key, later);
      browser.dispatchStorage(later);
    }
    expect(session.getSnapshot()).toEqual({ decisions: requested, hasChoice: true, persistence: "persisted" });
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  it("allows a session-only expansion when storage recovers and confirms the missing record", () => {
    const browser = createTestBrowser();
    browser.localStorage.getItem.mockImplementationOnce(failStorage);
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.localStorage.setItem.mockImplementation(failStorage);

    expect(session.save(decide(google))).toEqual({ persistence: "session-only", reloading: false });
    expect(session.getSnapshot()).toEqual({ decisions: decide(google), hasChoice: true, persistence: "session-only" });
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each([false, true])("holds a queued grant behind a local denial when current storage is unreadable (Cloudflare active: %s)", active => {
    const browser = createTestBrowser(active ? { [key]: record(cloudflare) } : {});
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    expect(present(browser)).toEqual(active ? ["analytics-cloudflare-web-analytics"] : []);

    const queued = record(google);
    browser.storedValues.set(key, queued);
    browser.localStorage.getItem.mockImplementation(failStorage);
    browser.localStorage.setItem.mockImplementation(failStorage);
    browser.localStorage.removeItem.mockImplementation(failStorage);
    expect(session.save(denied)).toEqual({ persistence: "stale-grant-retained", reloading: false });
    expect(browser.localStorage.removeItem).toHaveBeenCalledWith(key);
    browser.localStorage.getItem.mockImplementation(name => browser.storedValues.get(name) ?? null);
    browser.dispatchStorage(queued);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: denied, persistence: "stale-grant-retained" });
    expect(present(browser)).toEqual([]);
    expect(browser.effects).not.toContain("append:analytics-google-analytics-4");
    expect(browser.reload).not.toHaveBeenCalled();

    const confirmed = record();
    browser.storedValues.set(key, confirmed);
    browser.dispatchStorage(confirmed);
    expect(session.getSnapshot()).toEqual({ decisions: denied, hasChoice: true, persistence: "persisted" });
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  it.each(["verified absence", "verified removal"] as const)("protects a session-only partial choice after %s", outcome => {
    vi.setSystemTime(new Date(now.getTime() + 2_000));
    const browser = createTestBrowser();
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    const earlier = timedRecord(outcome === "verified absence" ? 2_000 : 1_000, google, clarity);
    if (outcome === "verified removal") {
      browser.storedValues.set(key, earlier);
      browser.localStorage.getItem.mockImplementationOnce(failStorage);
    }
    browser.localStorage.setItem.mockImplementation(failStorage);

    const requested = decide(clarity);
    expect(session.save(requested)).toEqual({ persistence: "session-only", reloading: false });
    expect(browser.localStorage.removeItem).toHaveBeenCalledTimes(outcome === "verified removal" ? 1 : 0);
    expect(browser.storedValues.has(key)).toBe(false);
    expect(session.getSnapshot()).toEqual({ decisions: requested, hasChoice: true, persistence: "session-only" });
    expect(present(browser)).toEqual(["analytics-microsoft-clarity"]);

    vi.setSystemTime(new Date(now.getTime() + 4_000));
    browser.storedValues.set(key, earlier);
    browser.dispatchStorage(earlier);
    stop();
    session.subscribe(() => {});
    expect(session.getSnapshot()).toEqual({ decisions: requested, hasChoice: true, persistence: "stale-grant-retained", retry: requested });
    expect(present(browser)).toEqual(["analytics-microsoft-clarity"]);

    const later = timedRecord(3_000, google, clarity);
    browser.storedValues.set(key, later);
    browser.dispatchStorage(later);
    browser.dispatchStorage(later);
    expect(session.getSnapshot()).toEqual({ decisions: decide(google, clarity), hasChoice: true, persistence: "persisted" });
    expect(browser.effects.filter(effect => effect.startsWith("append:"))).toHaveLength(2);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it("retains the local withdrawal time after a disputed partial choice hands off to a later grant", () => {
    vi.setSystemTime(new Date(now.getTime() + 2_000));
    const browser = createTestBrowser();
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.storedValues.set(key, record(google));
    browser.localStorage.setItem.mockImplementation(failStorage);
    browser.localStorage.removeItem.mockImplementation(failStorage);
    const requested = decide(clarity);
    expect(session.save(requested)).toEqual({ persistence: "stale-grant-retained", reloading: false });
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: requested });

    vi.setSystemTime(new Date(now.getTime() + 4_000));
    const all = decide(cloudflare, google, clarity);
    const later = timedRecord(3_000, cloudflare, google, clarity);
    browser.storedValues.set(key, later);
    browser.dispatchStorage(later);
    expect(session.getSnapshot()).toEqual({ decisions: all, hasChoice: true, persistence: "persisted" });
    expect(present(browser)).toHaveLength(3);
    const earlier = timedRecord(1_000, cloudflare, google, clarity);
    browser.storedValues.set(key, earlier);
    browser.dispatchStorage(earlier);
    expect(session.getSnapshot()).toEqual({ decisions: requested, hasChoice: true, persistence: "stale-grant-retained", retry: requested });
    expect(present(browser)).toEqual(["analytics-microsoft-clarity"]);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each(["unreadable", "stale readable"])("keeps the disputed purpose through an unverified regrant (%s)", backing => {
    const stale = record(google);
    const browser = createTestBrowser({ [key]: stale });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.localStorage.setItem.mockImplementation(failStorage);
    browser.localStorage.removeItem.mockImplementation(failStorage);
    const disputed = { persistence: "stale-grant-retained", reloading: false };
    expect(session.save(denied)).toEqual(disputed);

    vi.setSystemTime(new Date(now.getTime() + 1_000));
    if (backing === "unreadable") browser.localStorage.getItem.mockImplementation(failStorage);
    expect(session.save(decide(google))).toEqual(disputed);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: decide(google) });
    expect(session.save(denied)).toEqual(disputed);
    browser.localStorage.getItem.mockImplementation(name => browser.storedValues.get(name) ?? null);
    browser.dispatchStorage(stale);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: denied, persistence: disputed.persistence });
    expect(browser.reload).not.toHaveBeenCalled();
    expect(present(browser)).toEqual([]);

    browser.localStorage.setItem.mockImplementation((name, value) => { browser.storedValues.set(name, value); });
    expect(session.save(decide(google))).toEqual({ persistence: "persisted", reloading: true });
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);
  });

  it("keeps a withdrawal incomplete while storage remains unreadable", () => {
    const browser = createTestBrowser({ [key]: record(google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.localStorage.getItem.mockImplementation(failStorage);
    browser.localStorage.setItem.mockImplementation(failStorage);
    browser.localStorage.removeItem.mockImplementation(failStorage);
    expect(session.save(denied)).toEqual({ persistence: "stale-grant-retained", reloading: false });
    browser.dispatchStorage(record());
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: denied, persistence: "stale-grant-retained" });
  });

  it("uses read-back to detect a concurrent replacement of a submitted decision", () => {
    const browser = createTestBrowser({ [key]: record(google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.localStorage.setItem.mockImplementation((_, value) => {
      expect(value).toContain("denied");
      browser.storedValues.set(key, record(google, clarity));
    });
    browser.localStorage.removeItem.mockImplementation(failStorage);
    expect(session.save(decide(cloudflare))).toEqual({ persistence: "stale-grant-retained", reloading: false });
    expect(present(browser)).toEqual([]);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, retry: decide(cloudflare) });
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each(["newer denial", "missing", "unreadable"] as const)(
    "does not activate a stale event superseded by %s",
    backing => {
      const browser = createTestBrowser({ [key]: record() }, "", true);
      const session = getBrowserAnalyticsConsentSession(analyticsSettings);
      session.subscribe(() => {});
      if (backing === "missing") browser.storedValues.delete(key);
      if (backing === "unreadable") browser.localStorage.getItem.mockImplementation(failStorage);
      browser.dispatchStorage(record(google));
      expect(session.getSnapshot().decisions).toEqual(denied);
      expect(present(browser)).toEqual([]);
      expect(browser.reload).not.toHaveBeenCalled();
    },
  );

  it("ignores events from another storage area or for another key", () => {
    const browser = createTestBrowser({ [key]: timedRecord(-1_000) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    const grant = timedRecord(0, google);
    browser.storedValues.set(key, grant);
    browser.dispatchStorage(grant, "another");
    browser.dispatchStorage(grant, key, null);
    expect(session.getSnapshot().decisions).toEqual(denied);
    expect(present(browser)).toEqual([]);
    browser.dispatchStorage(grant, key);
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);
  });

  it("applies a restrictive first event even if a later expansion was queued", () => {
    const browser = createTestBrowser({ [key]: record(google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.storedValues.set(key, record());
    browser.dispatchStorage(record(google, cloudflare));
    expect(present(browser)).toEqual([]);
    expect(session.getSnapshot().decisions).toEqual(denied);
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  it("stops a purpose without reloading into a conflicting readable grant", () => {
    const browser = createTestBrowser({ [key]: record(google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.dispatchStorage(record());
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, persistence: "stale-grant-retained" });
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each(["readable", "unreadable until remount"])("holds all purposes denied by the first restrictive event when backing is %s", backing => {
    const browser = createTestBrowser({ [key]: record(cloudflare) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics"]);

    const olderGrant = record(google);
    vi.setSystemTime(new Date(now.getTime() + 1_000));
    const withdrawal = JSON.stringify(createAnalyticsConsentRecord(denied, createAnalyticsConsentContext(analyticsSettings), new Date()));
    browser.storedValues.set(key, olderGrant);
    if (backing === "unreadable until remount") browser.localStorage.getItem.mockImplementationOnce(failStorage);
    browser.dispatchStorage(withdrawal);
    const incomplete = { decisions: denied, hasChoice: true, persistence: "stale-grant-retained", retry: denied };
    expect(session.getSnapshot()).toEqual(incomplete);
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();

    stop();
    session.subscribe(() => {});
    browser.dispatchStorage(olderGrant);
    expect(session.getSnapshot()).toEqual(incomplete);
    expect(browser.effects).not.toContain("append:analytics-google-analytics-4");
    expect(browser.reload).not.toHaveBeenCalled();

    if (backing === "readable") {
      vi.setSystemTime(new Date(now.getTime() + 2_000));
      expect(session.save(decide(google))).toEqual({ persistence: "persisted", reloading: true });
      expect(browser.storedValues.get(key)).not.toBe(olderGrant);
      expect(session.getSnapshot().decisions).toEqual(decide(google));
    } else {
      browser.storedValues.set(key, withdrawal);
      browser.dispatchStorage(withdrawal);
      expect(session.getSnapshot().decisions).toEqual(denied);
    }
    expect(session.getSnapshot().retry).toBeUndefined();
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  const timedRecord = (milliseconds: number, ...granted: AnalyticsPurposeIdentifier[]) =>
    JSON.stringify(createAnalyticsConsentRecord(decide(...granted), createAnalyticsConsentContext(analyticsSettings),
      new Date(now.getTime() + milliseconds)));

  it.each([
    { retainCloudflare: false, remount: false }, { retainCloudflare: true, remount: false },
    { retainCloudflare: false, remount: true }, { retainCloudflare: true, remount: true },
  ])("settles an unchanged verified choice in place (Cloudflare: $retainCloudflare, remount: $remount)", ({ retainCloudflare, remount }) => {
    const grants: readonly AnalyticsPurposeIdentifier[] = retainCloudflare ? [cloudflare] : [];
    const selected = decide(...grants);
    const browser = createTestBrowser({ [key]: record(...grants) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    vi.setSystemTime(new Date(now.getTime() + 3_000));
    expect(session.save(selected)).toEqual({ persistence: "persisted", reloading: false });
    const durable = timedRecord(3_000, ...grants);
    expect(browser.storedValues.get(key)).toBe(durable);
    browser.localStorage.getItem.mockImplementationOnce(failStorage);
    browser.dispatchStorage(timedRecord(1_000, ...grants));
    expect(session.getSnapshot()).toEqual({ decisions: selected, hasChoice: true, persistence: "stale-grant-retained", retry: selected });
    expect(browser.reload).not.toHaveBeenCalled();

    if (remount) {
      stop();
      session.subscribe(() => {});
    } else {
      browser.dispatchStorage(timedRecord(2_000, ...grants));
    }
    expect(session.getSnapshot()).toEqual({ decisions: selected, hasChoice: true, persistence: "persisted" });
    expect(browser.storedValues.get(key)).toBe(durable);
    expect(present(browser)).toEqual(retainCloudflare ? ["analytics-cloudflare-web-analytics"] : []);
    expect(browser.effects.filter(effect => effect.startsWith("append:"))).toHaveLength(grants.length);
    expect(browser.effects.some(effect => effect.startsWith("remove-script:"))).toBe(false);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each([
    "matching sibling", "first verified choice", "later equivalent notice", "explicit local confirmation",
    "queued sibling with newer backing",
  ] as const)("keeps the document when equivalent choices are confirmed by %s", confirmation => {
    const grants = confirmation === "later equivalent notice" ? [cloudflare] as const : [];
    const selected = decide(...grants);
    const browser = createTestBrowser();
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const observed = vi.fn();
    session.subscribe(observed);
    if (confirmation !== "first verified choice") {
      vi.setSystemTime(new Date(now.getTime() + (confirmation === "later equivalent notice" ? 2_000 : 0)));
      expect(session.save(selected)).toEqual({ persistence: "persisted", reloading: false });
    }

    const first = timedRecord(1_000, ...grants);
    const second = timedRecord(3_000, ...grants);
    // A local write prepared between the two notices can finish after both sibling writes.
    if (confirmation !== "later equivalent notice") {
      const backing = confirmation === "queued sibling with newer backing" ? timedRecord(3_500, ...grants) : second;
      browser.storedValues.set(key, backing);
    }
    const durable = browser.storedValues.get(key);
    vi.setSystemTime(new Date(now.getTime() + 4_000));
    observed.mockClear();
    browser.localStorage.getItem.mockImplementationOnce(failStorage);
    browser.dispatchStorage(first);
    expect(session.getSnapshot()).toEqual({ decisions: selected, hasChoice: true, persistence: "stale-grant-retained", retry: selected });
    expect(browser.reload).not.toHaveBeenCalled();

    if (confirmation === "explicit local confirmation") {
      expect(session.save(selected)).toEqual({ persistence: "persisted", reloading: false });
      expect(browser.storedValues.get(key)).toBe(timedRecord(4_000, ...grants));
    } else {
      browser.dispatchStorage(second);
      expect(browser.storedValues.get(key)).toBe(durable);
    }
    expect(session.getSnapshot()).toEqual({ decisions: selected, hasChoice: true, persistence: "persisted" });
    expect(observed).toHaveBeenCalledTimes(2);
    if (confirmation === "first verified choice") expect(browser.localStorage.setItem).not.toHaveBeenCalled();
    expect(browser.effects.filter(effect => effect.startsWith("append:"))).toHaveLength(grants.length);
    expect(browser.effects.some(effect => effect.startsWith("remove-script:"))).toBe(false);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each(["controls remount", "page restoration"])("settles unchanged sibling choices on passive %s", route => {
    const browser = createTestBrowser();
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    vi.setSystemTime(new Date(now.getTime() + 3_000));
    for (const instant of [1_000, 2_000]) {
      const sibling = timedRecord(instant);
      browser.storedValues.set(key, sibling);
      if (instant === 2_000) browser.localStorage.getItem.mockImplementationOnce(failStorage);
      browser.dispatchStorage(sibling);
      expect(session.getSnapshot()).toEqual(instant === 1_000
        ? { decisions: denied, hasChoice: true, persistence: "persisted" }
        : { decisions: denied, hasChoice: true, persistence: "stale-grant-retained", retry: denied });
    }
    if (route === "controls remount") {
      stop();
      session.subscribe(() => {});
    } else {
      const restore = browser.addEventListener.mock.calls.find(([type]) => type === "pageshow")?.[1];
      if (typeof restore !== "function") throw new Error("Missing page restoration listener");
      restore({ persisted: true } as PageTransitionEvent);
    }
    expect(session.getSnapshot()).toEqual({ decisions: denied, hasChoice: true, persistence: "persisted" });
    expect(browser.storedValues.get(key)).toBe(timedRecord(2_000));
    expect(browser.localStorage.setItem).not.toHaveBeenCalled();
    expect(browser.reload).not.toHaveBeenCalled();
    expect(browser.effects.some(effect => effect.startsWith("append:") || effect.startsWith("remove-script:"))).toBe(false);
  });

  it("keeps a conflicting sibling grant withheld on a passive read until its matching notice", () => {
    const browser = createTestBrowser({ [key]: timedRecord(0) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    vi.setSystemTime(new Date(now.getTime() + 3_000));
    browser.localStorage.getItem.mockImplementationOnce(failStorage);
    browser.dispatchStorage(timedRecord(1_000));
    const later = timedRecord(2_000, google);
    browser.storedValues.set(key, later);
    stop();
    session.subscribe(() => {});
    expect(session.getSnapshot()).toEqual({ decisions: denied, hasChoice: true, persistence: "stale-grant-retained", retry: denied });
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();
    browser.dispatchStorage(later);
    expect(session.getSnapshot().decisions).toEqual(decide(google));
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  it("reloads when a passive read confirms withdrawal of a retained sibling purpose", () => {
    const browser = createTestBrowser({ [key]: timedRecord(0, cloudflare) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    vi.setSystemTime(new Date(now.getTime() + 3_000));
    browser.localStorage.getItem.mockImplementationOnce(failStorage);
    browser.dispatchStorage(timedRecord(1_000, cloudflare));
    expect(session.getSnapshot()).toMatchObject({ decisions: decide(cloudflare), persistence: "stale-grant-retained" });
    expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics"]);
    browser.storedValues.set(key, timedRecord(2_000));
    stop();
    session.subscribe(() => {});
    expect(session.getSnapshot()).toEqual({ decisions: denied, hasChoice: true, persistence: "persisted" });
    expect(present(browser)).toEqual([]);
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  it.each([false, true])("reloads after a confirmed effective withdrawal with collection enabled: %s", enabled => {
    vi.stubEnv("NEXT_PUBLIC_ANALYTICS_ENABLED", String(enabled));
    const context = createAnalyticsConsentContext(analyticsSettings);
    const collection = collectionContext(context, enabled);
    const stored = (at: number, ...granted: AnalyticsPurposeIdentifier[]) => JSON.stringify(
      createRecord(decide(...granted), context, collection, new Date(now.getTime() + at)),
    );
    const browser = createTestBrowser({ [key]: stored(0, google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    expect(session.getSnapshot().decisions).toEqual(decide(google));
    expect(present(browser)).toHaveLength(enabled ? 1 : 0);
    vi.setSystemTime(new Date(now.getTime() + 3_000));
    const confirmed = stored(2_000);
    browser.storedValues.set(key, confirmed);
    browser.localStorage.getItem.mockImplementationOnce(failStorage);
    browser.dispatchStorage(stored(1_000));
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, persistence: "stale-grant-retained" });
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();
    browser.dispatchStorage(confirmed);
    browser.dispatchStorage(confirmed);
    expect(session.getSnapshot()).toEqual({ decisions: denied, hasChoice: true, persistence: "persisted" });
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  it.each([false, true])("requires a completed write for a matching same-tick save (write throws: %s)", throws => {
    const source = record(google);
    const browser = createTestBrowser({ [key]: source, "egeria.analytics.consent.v2": "older" });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    if (throws) browser.localStorage.setItem.mockImplementationOnce(failStorage);
    const persistence = throws ? "session-only" : "persisted";
    expect(session.save(decide(google))).toEqual({ persistence, reloading: false });
    expect(browser.localStorage.setItem).toHaveBeenCalledWith(key, source);
    expect(browser.storedValues.get(key)).toBe(source);
    expect(browser.storedValues.has("egeria.analytics.consent.v2")).toBe(throws);
    expect(session.getSnapshot()).toEqual({ decisions: decide(google), hasChoice: true, persistence });
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each([
    { case: "remount", denial: 1_000, recover: true },
    { case: "pageshow", denial: 1_000, recover: true },
    { case: "another earlier notice", denial: 1_000, recover: true },
    { case: "tied withdrawal", denial: 2_000, recover: false },
    { case: "later withdrawal", denial: 3_000, recover: false },
    { case: "undated withdrawal", denial: null, recover: false },
    { case: "different durable bytes", denial: 1_000, recover: false },
    { case: "first-seen backing", denial: 1_000, recover: false },
  ])("rechecks a disputed withdrawal against the original local verification ($case)", ({ case: scenario, denial, recover }) => {
    vi.setSystemTime(new Date(now.getTime() + 2_000));
    const original = timedRecord(2_000, google);
    const browser = createTestBrowser({ [key]: original });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    if (scenario !== "first-seen backing") {
      expect(session.save(decide(google))).toEqual({ persistence: "persisted", reloading: false });
    }
    vi.setSystemTime(new Date(now.getTime() + 4_000));
    browser.localStorage.getItem.mockImplementationOnce(failStorage);
    browser.dispatchStorage(denial === null ? null : timedRecord(denial));
    const waiting = { decisions: denied, hasChoice: true, persistence: "stale-grant-retained", retry: denied };
    expect(session.getSnapshot()).toEqual(waiting);
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();
    expect(browser.storedValues.get(key)).toBe(original);
    if (scenario === "different durable bytes") browser.storedValues.set(key, timedRecord(2_500, google));
    if (scenario === "another earlier notice") {
      browser.dispatchStorage(timedRecord(500));
    } else if (scenario === "pageshow") {
      const restore = browser.addEventListener.mock.calls.find(([type]) => type === "pageshow")?.[1];
      if (typeof restore !== "function") throw new Error("Missing page restoration listener");
      restore({ persisted: true } as PageTransitionEvent);
    } else {
      stop();
      session.subscribe(() => {});
    }
    expect(session.getSnapshot()).toEqual(recover
      ? { decisions: decide(google), hasChoice: true, persistence: "persisted" }
      : waiting);
    browser.dispatchStorage(timedRecord(500));
    expect(browser.reload).toHaveBeenCalledTimes(recover ? 1 : 0);
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);
  });

  it("recovers a verified grant after a passive read fails on page restoration", () => {
    const browser = createTestBrowser({ [key]: record(google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const observed = vi.fn();
    session.subscribe(observed);
    observed.mockClear();
    browser.localStorage.getItem.mockImplementationOnce(failStorage);
    const restore = browser.addEventListener.mock.calls.find(([type]) => type === "pageshow")?.[1];
    if (typeof restore !== "function") throw new Error("Missing page restoration listener");
    restore({ persisted: true } as PageTransitionEvent);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, persistence: "stale-grant-retained" });
    expect(present(browser)).toEqual([]);
    expect(browser.reload).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(now.getTime() + 1_000));
    const grant = timedRecord(1_000, google);
    browser.storedValues.set(key, grant);
    browser.dispatchStorage(grant);
    browser.dispatchStorage(grant);
    expect(session.getSnapshot()).toEqual({ decisions: decide(google), hasChoice: true, persistence: "persisted" });
    expect(observed).toHaveBeenCalledTimes(2);
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);
  });

  it.each([
    { order: "earlier", time: 1_000, sameBacking: true, kept: true },
    { order: "equal", time: 2_000, sameBacking: true, kept: false },
    { order: "later", time: 3_000, sameBacking: true, kept: false },
    { order: "earlier with different backing bytes", time: 1_000, sameBacking: false, kept: false },
    { order: "earlier after a failed repeat", time: 1_000, sameBacking: true, kept: true, repeat: true },
    { order: "later than the verified save before a failed repeat", time: 3_000, sameBacking: true, kept: false, repeat: true },
    { order: "earlier after a failed repeat with changed backing", time: 1_000, sameBacking: false, kept: false, repeat: true },
  ])("compares a verified local grant with a withdrawal ($order)", ({ time, sameBacking, kept, repeat }) => {
    const browser = createTestBrowser({ [key]: record(google) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const observed = vi.fn();
    const stop = session.subscribe(observed);
    vi.setSystemTime(new Date(now.getTime() + 2_000));
    expect(session.save(decide(google))).toEqual({ persistence: "persisted", reloading: false });
    expect(browser.storedValues.get(key)).toBe(timedRecord(2_000, google));
    vi.setSystemTime(new Date(now.getTime() + 4_000));
    if (!sameBacking) browser.storedValues.set(key, timedRecord(3_000, google));
    if (repeat) {
      browser.localStorage.setItem.mockImplementationOnce(failStorage);
      expect(session.save(decide(google))).toEqual({ persistence: "session-only", reloading: false });
      expect(browser.storedValues.get(key)).toBe(timedRecord(sameBacking ? 2_000 : 3_000, google));
      expect(session.getSnapshot()).toEqual({ decisions: decide(google), hasChoice: true, persistence: "session-only" });
    }
    observed.mockClear();
    browser.dispatchStorage(timedRecord(time));
    stop();
    session.subscribe(() => {});
    expect(session.getSnapshot()).toEqual(kept
      ? { decisions: decide(google), hasChoice: true, persistence: repeat ? "session-only" : "persisted" }
      : { decisions: denied, hasChoice: true, persistence: "stale-grant-retained", retry: denied });
    expect(present(browser)).toEqual(kept ? ["analytics-google-analytics-4"] : []);
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);
    expect(observed).toHaveBeenCalledTimes(kept ? 0 : 1);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it("keeps a backed independent denial when a different purpose has a pending withdrawal", () => {
    vi.setSystemTime(new Date(now.getTime() + 10_000));
    const browser = createTestBrowser({ [key]: record() });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.storedValues.set(key, timedRecord(1_000, google));
    browser.dispatchStorage(timedRecord(8_000, clarity));
    const waiting = session.getSnapshot();
    expect(waiting).toEqual({ decisions: denied, hasChoice: true, persistence: "stale-grant-retained", retry: denied });

    const confirmation = timedRecord(4_000, google);
    browser.storedValues.set(key, confirmation);
    browser.dispatchStorage(confirmation);
    expect(session.getSnapshot()).toEqual(waiting);
    const later = timedRecord(9_000, google);
    browser.storedValues.set(key, later);
    browser.dispatchStorage(later);
    expect(session.getSnapshot()).toEqual({ decisions: decide(google), hasChoice: true, persistence: "persisted" });
    expect(present(browser)).toEqual(["analytics-google-analytics-4"]);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it("keeps a persisted startup denial on a remote tie and admits a strictly later grant", () => {
    const kept = decide(cloudflare);
    const browser = createTestBrowser({ [key]: timedRecord(-1_000, cloudflare) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    expect(session.getSnapshot()).toEqual({ decisions: kept, hasChoice: true, persistence: "persisted" });

    const tied = timedRecord(-1_000, cloudflare, google);
    browser.storedValues.set(key, tied);
    browser.dispatchStorage(tied);
    stop();
    session.subscribe(() => {});
    expect(session.getSnapshot()).toEqual({ decisions: kept, hasChoice: true, persistence: "stale-grant-retained", retry: kept });
    expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics"]);
    expect(browser.effects).not.toContain("append:analytics-google-analytics-4");
    expect(browser.reload).not.toHaveBeenCalled();

    const later = timedRecord(0, cloudflare, google);
    browser.storedValues.set(key, later);
    browser.dispatchStorage(later);
    browser.dispatchStorage(later);
    expect(session.getSnapshot()).toEqual({ decisions: decide(cloudflare, google), hasChoice: true, persistence: "persisted" });
    expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics", "analytics-google-analytics-4"]);
    expect(browser.effects.filter(effect => effect === "append:analytics-google-analytics-4")).toHaveLength(1);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each(["older", "equal", "unreadable"] as const)(
    "keeps a remote partial withdrawal while an already withheld grant is %s", order => {
      vi.setSystemTime(new Date(now.getTime() + 10_000));
      const initial = record(cloudflare);
      const browser = createTestBrowser({ [key]: initial });
      const session = getBrowserAnalyticsConsentSession(analyticsSettings);
      const stop = session.subscribe(() => {});
      const withdrawal = timedRecord(2_000, cloudflare);
      const replay = timedRecord(order === "equal" ? 2_000 : 1_000, cloudflare, google);
      browser.storedValues.set(key, replay);
      if (order === "unreadable") browser.localStorage.getItem.mockImplementationOnce(failStorage);
      browser.dispatchStorage(withdrawal);
      browser.dispatchStorage(replay);
      stop();
      session.subscribe(() => {});
      expect(session.getSnapshot()).toEqual({ decisions: decide(cloudflare), hasChoice: true,
        persistence: "stale-grant-retained", retry: decide(cloudflare) });
      expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics"]);
      expect(browser.effects).not.toContain("append:analytics-google-analytics-4");
      expect(browser.reload).not.toHaveBeenCalled();

      browser.storedValues.set(key, withdrawal);
      browser.dispatchStorage(withdrawal);
      expect(session.getSnapshot()).toEqual({ decisions: decide(cloudflare), hasChoice: true, persistence: "persisted" });
    },
  );

  it.each(["before delivery", "after dispute"] as const)(
    "accepts a strictly later matched remote choice made %s", order => {
      vi.setSystemTime(new Date(now.getTime() + 10_000));
      const browser = createTestBrowser({ [key]: record(cloudflare) });
      const session = getBrowserAnalyticsConsentSession(analyticsSettings);
      const stop = session.subscribe(() => {});
      const withdrawal = timedRecord(2_000);
      const older = timedRecord(1_000, google);
      const later = timedRecord(3_000, google);
      browser.storedValues.set(key, order === "before delivery" ? later : older);
      browser.dispatchStorage(withdrawal);
      const disputed = { decisions: denied, hasChoice: true, persistence: "stale-grant-retained", retry: denied };
      expect(session.getSnapshot()).toEqual(disputed);
      if (order === "after dispute") {
        browser.dispatchStorage(older);
        expect(session.getSnapshot()).toEqual(disputed);
        browser.dispatchStorage(later);
        expect(session.getSnapshot()).toEqual(disputed);
        browser.storedValues.set(key, later);
        browser.dispatchStorage(JSON.stringify(JSON.parse(later), null, 2));
        expect(session.getSnapshot()).toEqual(disputed);
        browser.localStorage.getItem.mockImplementationOnce(failStorage);
        browser.dispatchStorage(later);
        expect(session.getSnapshot()).toEqual(disputed);
      }
      expect(present(browser)).toEqual([]);
      expect(browser.reload).not.toHaveBeenCalled();
      browser.dispatchStorage(later);
      stop();
      session.subscribe(() => {});
      browser.dispatchStorage(later);
      expect(session.getSnapshot()).toEqual({ decisions: decide(google), hasChoice: true, persistence: "persisted" });
      expect(browser.reload).toHaveBeenCalledOnce();
      expect(browser.effects).not.toContain("append:analytics-google-analytics-4");
      const fresh = createTestBrowser({ [key]: later });
      getBrowserAnalyticsConsentSession(analyticsSettings).subscribe(() => {});
      expect(present(fresh)).toEqual(["analytics-google-analytics-4"]);
    },
  );

  it("keeps a complete remote denial across changes to the set of stale durable grants", () => {
    vi.setSystemTime(new Date(now.getTime() + 10_000));
    const browser = createTestBrowser({ [key]: record(cloudflare) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.storedValues.set(key, timedRecord(1_000, google));
    browser.dispatchStorage(timedRecord(3_000));
    const clarityReplay = timedRecord(2_000, clarity);
    browser.storedValues.set(key, clarityReplay);
    browser.dispatchStorage(clarityReplay);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, persistence: "stale-grant-retained" });
    expect(browser.reload).not.toHaveBeenCalled();
    expect(present(browser)).toEqual([]);
  });

  it("starts a verified later grant once when the disputed purpose never ran", () => {
    vi.setSystemTime(new Date(now.getTime() + 10_000));
    const browser = createTestBrowser({ [key]: record(cloudflare) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.storedValues.set(key, timedRecord(1_000, google, cloudflare));
    browser.dispatchStorage(timedRecord(2_000, cloudflare));
    const grant = timedRecord(3_000, google, cloudflare);
    browser.storedValues.set(key, grant);
    browser.dispatchStorage(grant);
    browser.dispatchStorage(grant);
    expect(session.getSnapshot()).toEqual({ decisions: decide(cloudflare, google), hasChoice: true, persistence: "persisted" });
    expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics", "analytics-google-analytics-4"]);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each([1_000, 2_000])("retains a backed partial choice through a reordered durable grant at %i", grantInstant => {
    vi.setSystemTime(new Date(now.getTime() + 10_000));
    const browser = createTestBrowser({ [key]: record(cloudflare) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    for (const choice of [timedRecord(2_000, cloudflare), timedRecord(grantInstant, cloudflare, google)]) {
      browser.storedValues.set(key, choice);
      browser.dispatchStorage(choice);
    }
    expect(session.getSnapshot()).toMatchObject({ decisions: decide(cloudflare), persistence: "stale-grant-retained" });
    expect(present(browser)).toEqual(["analytics-cloudflare-web-analytics"]);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it.each([
    { withheld: google, retained: clarity, confirmed: "remote", intermediate: [4_000, 1_000], grantAt: 5_000 },
    { withheld: clarity, retained: google, confirmed: "local", intermediate: [1_000, 4_000], grantAt: 6_000 },
    { withheld: google, retained: clarity, confirmed: "queued", intermediate: [1_000, 4_000], grantAt: 5_000 },
    { withheld: clarity, retained: google, confirmed: "on subscription", intermediate: [4_000, 1_000], grantAt: 5_000 },
  ] as const)("keeps the newest $confirmed withdrawal of $withheld across equivalent confirmations", ({
    withheld, retained, confirmed, intermediate, grantAt,
  }) => {
    vi.setSystemTime(new Date(now.getTime() + 6_000));
    const kept = decide(cloudflare, retained);
    const browser = createTestBrowser({ [key]: timedRecord(confirmed === "on subscription" ? 6_000 : 0, cloudflare, retained) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    const stop = session.subscribe(() => {});
    const retainedProviders = present(browser);
    const acceptStored = (choice: string) => {
      browser.storedValues.set(key, choice);
      browser.dispatchStorage(choice);
    };

    if (confirmed === "local") {
      expect(session.save(kept)).toEqual({ persistence: "persisted", reloading: false });
    } else if (confirmed === "remote") {
      acceptStored(timedRecord(6_000, cloudflare, retained));
    } else if (confirmed === "queued") {
      browser.dispatchStorage(timedRecord(6_000, cloudflare, retained));
    }
    vi.setSystemTime(new Date(now.getTime() + 10_000));
    for (const time of intermediate) {
      acceptStored(timedRecord(time, cloudflare, retained));
      expect(session.getSnapshot()).toMatchObject({ decisions: kept, persistence: "persisted" });
    }
    acceptStored(timedRecord(grantAt, cloudflare, retained, withheld));
    stop();
    session.subscribe(() => {});
    expect(session.getSnapshot()).toEqual({ decisions: kept, hasChoice: true, persistence: "stale-grant-retained", retry: kept });
    expect(present(browser)).toEqual(retainedProviders);
    expect(browser.reload).not.toHaveBeenCalled();

    const later = timedRecord(7_000, cloudflare, retained, withheld);
    acceptStored(later);
    acceptStored(later);
    expect(session.getSnapshot()).toEqual({ decisions: decide(cloudflare, retained, withheld), hasChoice: true, persistence: "persisted" });
    expect(present(browser)).toHaveLength(retainedProviders.length + 1);
    expect(browser.effects.filter(effect => effect.startsWith("append:"))).toHaveLength(3);
    expect(browser.reload).not.toHaveBeenCalled();
  });

  it("holds a withdrawal with no decision instant until storage confirms the denial", () => {
    vi.setSystemTime(new Date(now.getTime() + 10_000));
    const browser = createTestBrowser({ [key]: record(google, cloudflare) });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    browser.dispatchStorage(null);
    const grant = timedRecord(5_000, google);
    browser.storedValues.set(key, grant);
    browser.dispatchStorage(grant);
    expect(session.getSnapshot()).toMatchObject({ decisions: denied, persistence: "stale-grant-retained" });
    expect(browser.reload).not.toHaveBeenCalled();
    browser.storedValues.delete(key);
    browser.dispatchStorage(null);
    expect(session.getSnapshot().hasChoice).toBe(false);
    expect(browser.reload).toHaveBeenCalledOnce();
  });

  it("keeps collection off even when a matching durable choice grants every purpose", () => {
    vi.stubEnv("NEXT_PUBLIC_ANALYTICS_ENABLED", "false");
    const context = createAnalyticsConsentContext(analyticsSettings);
    const grant = createRecord(decide(google, cloudflare, clarity), context, collectionContext(context, false), now);
    const browser = createTestBrowser({ [key]: JSON.stringify(grant) }, "", true);
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    expect(session.getSnapshot().decisions).toEqual(decide(google, cloudflare, clarity));
    expect(present(browser)).toEqual([]);
    expect(browser.window).not.toHaveProperty("gtag");
  });

  it("uses one script and provider-specific privacy defaults across repeat choices", () => {
    const browser = createTestBrowser({}, "", true);
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    session.save(decide(google, clarity));
    session.save(decide(google, clarity));
    expect(present(browser)).toEqual(["analytics-google-analytics-4", "analytics-microsoft-clarity"]);
    expect(browser.window).toHaveProperty("dataLayer", expect.arrayContaining([
      expect.objectContaining({ 0: "consent", 1: "default", 2: {
        analytics_storage: "denied", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied",
      } }),
    ]));
    expect(browser.window).toHaveProperty("clarity.q", [
      ["consentv2", { analytics_Storage: "denied", ad_Storage: "denied" }],
      ["consentv2", { analytics_Storage: "granted", ad_Storage: "denied" }],
    ]);
  });

  it("replaces only obsolete preference keys after a verified save", () => {
    const browser = createTestBrowser({ "egeria.analytics.consent.v1": "old", "egeria.analytics.consent.v2": "older", "unrelated": "keep" });
    const session = getBrowserAnalyticsConsentSession(analyticsSettings);
    session.subscribe(() => {});
    expect(session.getSnapshot().decisions).toEqual(denied);
    expect(session.save(denied)).toEqual({ persistence: "persisted", reloading: false });
    expect([...browser.storedValues.keys()].sort()).toEqual([key, "unrelated"]);
  });
});
