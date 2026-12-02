import { googleAnalyticsCookiePrefix, readCompiledAnalyticsConfiguration, type AnalyticsConfiguration, type AnalyticsConfigurationField } from "./analytics-configuration";
import {
  compareAnalyticsPurposeDecisions,
  createAnalyticsConsentContext,
  createAnalyticsCollectionContext,
  createAnalyticsConsentRecord,
  parseAnalyticsConsentRecord,
  type AnalyticsConsentResolution,
  type AnalyticsPurposeDecision,
} from "./analytics-consent-state";
import {
  createAnalyticsProviderDeclarations,
  type AnalyticsCookieCleanupRule,
  type AnalyticsProviderDeclaration,
  type AnalyticsPurposeIdentifier,
  type AnalyticsSettings,
} from "./analytics-provider-contract";

export const analyticsConsentPolicy = "explicit-opt-in" as const;
export const analyticsConsentStorageKey = "egeria.analytics.consent.v3";

const legacyAnalyticsConsentStorageKeys = ["egeria.analytics.consent.v1", "egeria.analytics.consent.v2"];

export type AnalyticsConsentPersistence =
  | "persisted"
  | "session-only"
  | "stale-grant-retained";

export type UndecidedConsentReason = Extract<AnalyticsConsentResolution, { status: "undecided" }>["reason"];

export type AnalyticsConsentSnapshot = Readonly<{
  decisions: readonly AnalyticsPurposeDecision[];
  hasChoice: boolean;
  undecidedReason?: UndecidedConsentReason;
  persistence?: AnalyticsConsentPersistence;
  retry?: readonly AnalyticsPurposeDecision[];
}>;

export type AnalyticsConsentSaveResult = Readonly<{
  persistence: AnalyticsConsentPersistence;
  reloading: boolean;
}>;

export type AnalyticsConsentSession = Readonly<{
  getSnapshot: () => AnalyticsConsentSnapshot;
  subscribe: (listener: () => void) => () => void;
  save: (requested: readonly AnalyticsPurposeDecision[]) => AnalyticsConsentSaveResult;
}>;

type ClarityCommand = ((...parameters: unknown[]) => void) & {
  q?: unknown[][];
};

type AnalyticsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...parameters: unknown[]) => void;
  clarity?: ClarityCommand;
};

type AnalyticsBrowser = Readonly<{
  document: Document;
  window: AnalyticsWindow;
}>;

function currentBrowser(): AnalyticsBrowser {
  return { document, window };
}

function deniedDecisions(
  settings: AnalyticsSettings,
): readonly AnalyticsPurposeDecision[] {
  return createAnalyticsConsentContext(settings).map(({ purpose }) => ({
    purpose,
    decision: "denied",
  }));
}

function insertScript(
  browser: AnalyticsBrowser,
  declaration: AnalyticsProviderDeclaration,
  source: string,
  configure?: (script: HTMLScriptElement) => void,
): void {
  if (browser.document.getElementById(declaration.scriptId) !== null) {
    return;
  }

  const script = browser.document.createElement("script");
  script.id = declaration.scriptId;
  script.src = source;
  script.async = true;
  configure?.(script);
  browser.document.head.append(script);
}

function googleCommand(
  browser: AnalyticsBrowser,
): (...parameters: unknown[]) => void {
  if (browser.window.gtag !== undefined) return browser.window.gtag;
  browser.window.dataLayer ??= [];
  browser.window.gtag ??= function () {
    // Google Tag consumes the native Arguments shape used by its documented snippet.
    // eslint-disable-next-line prefer-rest-params
    browser.window.dataLayer?.push(arguments);
  };
  return browser.window.gtag;
}

function configureGoogleConsent(
  browser: AnalyticsBrowser,
  operation: "default" | "update",
  analyticsStorage: "granted" | "denied",
): void {
  googleCommand(browser)("consent", operation, {
    analytics_storage: analyticsStorage,
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });
}

function clarityCommand(browser: AnalyticsBrowser): ClarityCommand {
  if (browser.window.clarity !== undefined) {
    return browser.window.clarity;
  }

  const command: ClarityCommand = (...parameters: unknown[]) => {
    command.q ??= [];
    command.q.push(parameters);
  };
  browser.window.clarity = command;
  return command;
}

function configureClarityConsent(
  browser: AnalyticsBrowser,
  analyticsStorage: "granted" | "denied",
): void {
  clarityCommand(browser)("consentv2", {
    ad_Storage: "denied",
    analytics_Storage: analyticsStorage,
  });
}

function loadCloudflareWebAnalytics(
  siteToken: string | undefined,
  declaration: AnalyticsProviderDeclaration,
  browser: AnalyticsBrowser,
): void {
  if (siteToken === undefined) {
    return;
  }

  insertScript(browser, declaration, declaration.scriptSource, (script) => {
    script.defer = true;
    script.dataset.cfBeacon = JSON.stringify({ token: siteToken });
  });
}

function loadGoogleAnalytics4(
  configuration: AnalyticsConfiguration,
  declaration: AnalyticsProviderDeclaration,
  browser: AnalyticsBrowser,
): void {
  const measurementId = configuration.googleMeasurementId;
  if (measurementId === undefined) {
    return;
  }

  if (browser.document.getElementById(declaration.scriptId) === null) configureGoogleConsent(browser, "default", "denied");
  configureGoogleConsent(browser, "update", "granted");
  if (browser.document.getElementById(declaration.scriptId) !== null) {
    return;
  }

  googleCommand(browser)("js", new Date());
  googleCommand(browser)("config", measurementId, {
    send_page_view: true,
    cookie_domain: "none",
    cookie_path: "/",
    cookie_prefix: googleAnalyticsCookiePrefix(configuration.applicationEnvironment),
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  insertScript(
    browser,
    declaration,
    `${declaration.scriptSource}?id=${encodeURIComponent(measurementId)}`,
  );
}

function loadMicrosoftClarity(
  projectId: string | undefined,
  declaration: AnalyticsProviderDeclaration,
  browser: AnalyticsBrowser,
): void {
  if (projectId === undefined) {
    return;
  }

  if (browser.document.getElementById(declaration.scriptId) === null) configureClarityConsent(browser, "denied");
  configureClarityConsent(browser, "granted");
  insertScript(
    browser,
    declaration,
    `${declaration.scriptSource}${encodeURIComponent(projectId)}`,
  );
}

const reportedUnavailableBrowsers = new WeakSet<AnalyticsWindow>();
function reportUnavailableCollection(browser: AnalyticsBrowser, fields: readonly AnalyticsConfigurationField[]): void {
  if (reportedUnavailableBrowsers.has(browser.window)) return;
  reportedUnavailableBrowsers.add(browser.window);
  console.warn("ANALYTICS_COLLECTION_DISABLED", ...fields);
}

function loadPurposes(
  settings: AnalyticsSettings,
  purposes: readonly AnalyticsPurposeIdentifier[],
  browser: AnalyticsBrowser,
): void {
  const configuration = readCompiledAnalyticsConfiguration(settings);
  if (!configuration.ok || !configuration.configuration.collectionEnabled) return;
  if (!configuration.configuration.collectionAvailable) {
    reportUnavailableCollection(browser, configuration.configuration.missingFields);
    return;
  }
  if (settings.providers.microsoftClarity !== undefined && browser.window.location.origin !== configuration.configuration.siteOrigin) {
    reportUnavailableCollection(browser, ["NEXT_PUBLIC_SITE_URL"]);
    return;
  }
  const permitted = new Set(purposes);
  for (const declaration of createAnalyticsProviderDeclarations(settings)) {
    if (!permitted.has(declaration.purpose)) {
      continue;
    }

    switch (declaration.identifier) {
      case "cloudflare-web-analytics":
        loadCloudflareWebAnalytics(configuration.configuration.cloudflareToken, declaration, browser);
        break;
      case "google-analytics-4":
        loadGoogleAnalytics4(configuration.configuration, declaration, browser);
        break;
      case "microsoft-clarity":
        loadMicrosoftClarity(configuration.configuration.clarityProjectId, declaration, browser);
        break;
    }
  }
}

function grantedPurposes(
  decisions: readonly AnalyticsPurposeDecision[],
): readonly AnalyticsPurposeIdentifier[] {
  return decisions
    .filter(({ decision }) => decision === "granted")
    .map(({ purpose }) => purpose);
}

function cookieDomainVariants(hostname: string): readonly string[] {
  const normalizedHostname = hostname.toLowerCase().replace(/\.$/u, "");
  const labels = normalizedHostname.split(".");
  const isIpAddress =
    labels.length === 4 && labels.every((label) => /^\d{1,3}$/u.test(label));
  if (labels.length < 2 || normalizedHostname.includes(":") || isIpAddress) {
    return [];
  }

  return labels
    .slice(0, -1)
    .map((_, index) => labels.slice(index).join("."));
}

function matchesCookieRule(
  name: string,
  rule: AnalyticsCookieCleanupRule,
): boolean {
  return rule.match === "exact"
    ? name === rule.value
    : name.startsWith(rule.value);
}

function reportProviderFailure(): void {
  console.error("ANALYTICS_CONSENT_PROVIDER_FAILED");
}

function clearAccessibleCookies(
  settings: AnalyticsSettings,
  browser: AnalyticsBrowser,
  declarations: readonly AnalyticsProviderDeclaration[],
): void {
  const configuration = readCompiledAnalyticsConfiguration(settings);
  const googleCookies = new Set<string>();
  if (configuration.ok && configuration.configuration.googleMeasurementId !== undefined && declarations.some(({ identifier }) => identifier === "google-analytics-4")) {
    const prefix = googleAnalyticsCookiePrefix(configuration.configuration.applicationEnvironment);
    googleCookies.add(`${prefix}_ga`);
    googleCookies.add(`${prefix}_ga_${configuration.configuration.googleMeasurementId.slice(2)}`);
  }
  const cleanupRules = declarations.filter(({ identifier }) => identifier !== "google-analytics-4").flatMap(
    ({ cookieCleanupRules }) => cookieCleanupRules,
  );
  if (googleCookies.size === 0 && cleanupRules.length === 0) return;

  let cookies: string;
  try {
    cookies = browser.document.cookie;
  } catch {
    reportProviderFailure();
    return;
  }

  let expirationFailed = false;
  function expire(directive: string): void {
    try {
      browser.document.cookie = directive;
    } catch {
      expirationFailed = true;
    }
  }
  const domainVariants = cookieDomainVariants(browser.window.location.hostname);
  for (const cookie of cookies.split(";")) {
    const name = cookie.split("=", 1)[0]?.trim();
    if (
      name === undefined ||
      (!googleCookies.has(name) && !cleanupRules.some((rule) => matchesCookieRule(name, rule)))
    ) {
      continue;
    }

    expire(`${name}=; Max-Age=0; Path=/; SameSite=Lax`);
    if (googleCookies.has(name)) continue;
    for (const domain of domainVariants) {
      expire(`${name}=; Max-Age=0; Path=/; Domain=${domain}; SameSite=Lax`);
    }
  }
  if (expirationFailed) reportProviderFailure();
}

function attemptProviderReduction(effect: () => void): void {
  try {
    effect();
  } catch {
    reportProviderFailure();
  }
}

function applyReductionEffects(
  settings: AnalyticsSettings,
  removedPurposes: readonly AnalyticsPurposeIdentifier[],
  browser: AnalyticsBrowser,
): readonly AnalyticsPurposeIdentifier[] {
  const removed = new Set(removedPurposes);
  const declarations = createAnalyticsProviderDeclarations(settings).filter(
    ({ purpose }) => removed.has(purpose),
  );
  const retired: AnalyticsPurposeIdentifier[] = [];

  for (const declaration of declarations) {
    switch (declaration.identifier) {
      case "cloudflare-web-analytics":
        break;
      case "google-analytics-4":
        if (typeof browser.window.gtag === "function") {
          attemptProviderReduction(() => configureGoogleConsent(browser, "update", "denied"));
        }
        break;
      case "microsoft-clarity":
        if (typeof browser.window.clarity === "function") {
          attemptProviderReduction(() => configureClarityConsent(browser, "denied"));
          attemptProviderReduction(() => browser.window.clarity?.("consent", false));
        }
        break;
    }

    const script = browser.document.getElementById(declaration.scriptId);
    if (script !== null) {
      script.remove();
      retired.push(declaration.purpose);
    }
  }
  clearAccessibleCookies(settings, browser, declarations);
  return retired;
}

type StoredConsentRead = Readonly<{
  readable: boolean;
  resolution: AnalyticsConsentResolution;
  source?: string | null;
}>;

function readStoredConsent(
  browser: AnalyticsBrowser,
  settings: AnalyticsSettings,
): StoredConsentRead {
  const configuration = readCompiledAnalyticsConfiguration(settings);
  if (!configuration.ok) return { readable: true, resolution: { status: "undecided", reason: "invalid" } };
  const collectionContext = createAnalyticsCollectionContext(settings, configuration.configuration);
  try {
    const source = browser.window.localStorage.getItem(analyticsConsentStorageKey);
    return {
      readable: true,
      source,
      resolution: parseAnalyticsConsentRecord(
        source,
        createAnalyticsConsentContext(settings),
        collectionContext,
        new Date(),
      ),
    };
  } catch {
    return {
      readable: false,
      resolution: parseAnalyticsConsentRecord(
        null,
        createAnalyticsConsentContext(settings),
        collectionContext,
        new Date(),
      ),
    };
  }
}

function recordsEqual(
  left: Extract<AnalyticsConsentResolution, { status: "valid" }>["record"],
  right: Extract<AnalyticsConsentResolution, { status: "valid" }>["record"],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function persistDecisions(
  settings: AnalyticsSettings,
  decisions: readonly AnalyticsPurposeDecision[],
  browser: AnalyticsBrowser,
  decidedAt: Date,
): Readonly<{ persisted: boolean; stored: StoredConsentRead }> {
  const configuration = readCompiledAnalyticsConfiguration(settings);
  if (!configuration.ok) return { persisted: false, stored: readStoredConsent(browser, settings) };
  const record = createAnalyticsConsentRecord(
    decisions,
    createAnalyticsConsentContext(settings),
    createAnalyticsCollectionContext(settings, configuration.configuration),
    decidedAt,
  );
  try {
    browser.window.localStorage.setItem(
      analyticsConsentStorageKey,
      JSON.stringify(record),
    );
  } catch {
    return { persisted: false, stored: readStoredConsent(browser, settings) };
  }

  const stored = readStoredConsent(browser, settings);
  const persisted =
    stored.resolution.status === "valid" &&
    recordsEqual(stored.resolution.record, record);
  if (persisted) {
    try {
      for (const key of legacyAnalyticsConsentStorageKeys) browser.window.localStorage.removeItem(key);
    } catch {
      // The verified current record is authoritative; obsolete-key removal is best effort.
    }
  }
  return { persisted, stored };
}

function removeUnverifiedRecord(
  settings: AnalyticsSettings,
  browser: AnalyticsBrowser,
): StoredConsentRead {
  try {
    browser.window.localStorage.removeItem(analyticsConsentStorageKey);
  } catch {
    // Read-back below determines whether a valid stale grant remains.
  }
  return readStoredConsent(browser, settings);
}

type PendingWithdrawal = Readonly<{
  purposes: readonly AnalyticsPurposeIdentifier[];
  requested: readonly AnalyticsPurposeDecision[];
  deniedAt: ReadonlyMap<AnalyticsPurposeIdentifier, number>;
  verificationOnly: boolean;
}>;

function rememberDenials(
  deniedAt: Map<AnalyticsPurposeIdentifier, number>,
  decisions: readonly AnalyticsPurposeDecision[],
  instant: number,
): void {
  for (const { purpose, decision } of decisions) {
    if (decision === "denied") deniedAt.set(purpose, Math.max(deniedAt.get(purpose) ?? -Infinity, instant));
  }
}

function restrictDecisions(
  decisions: readonly AnalyticsPurposeDecision[],
  withheld: readonly AnalyticsPurposeIdentifier[],
): readonly AnalyticsPurposeDecision[] {
  return decisions.map(({ purpose, decision }) => ({
    purpose, decision: withheld.includes(purpose) ? "denied" : decision,
  }));
}

function sameStoredConsent(left: StoredConsentRead | undefined, right: StoredConsentRead): boolean {
  if (left === undefined || left.readable !== right.readable) return false;
  if (left.resolution.status === "valid" && right.resolution.status === "valid") {
    return recordsEqual(left.resolution.record, right.resolution.record);
  }
  return left.resolution.status === "undecided" && right.resolution.status === "undecided" &&
    left.resolution.reason === right.resolution.reason;
}

function storageSnapshot(
  stored: StoredConsentRead,
  denied: readonly AnalyticsPurposeDecision[],
): AnalyticsConsentSnapshot {
  return stored.resolution.status === "valid"
    ? { decisions: stored.resolution.record.purposes, hasChoice: true, persistence: "persisted" }
    : { decisions: denied, hasChoice: false, undecidedReason: stored.resolution.reason };
}

function canRunProviders(settings: AnalyticsSettings, browser: AnalyticsBrowser): boolean {
  const result = readCompiledAnalyticsConfiguration(settings);
  return result.ok && result.configuration.collectionEnabled && result.configuration.collectionAvailable &&
    (settings.providers.microsoftClarity === undefined || browser.window.location.origin === result.configuration.siteOrigin);
}

function immutableDecisions(decisions: readonly AnalyticsPurposeDecision[]): readonly AnalyticsPurposeDecision[] {
  return Object.freeze(decisions.map(({ purpose, decision }) => Object.freeze({ purpose, decision })));
}

type BrowserConsentSession = Readonly<{
  session: AnalyticsConsentSession;
  stop: () => (() => void) | undefined;
}>;

type DocumentConsentSessions = {
  sessions: Map<string, BrowserConsentSession>;
  active?: string;
};

const consentByDocument = new WeakMap<Document, DocumentConsentSessions>();

function createBrowserConsentSession(
  settings: AnalyticsSettings,
  browser: AnalyticsBrowser,
  runWithActiveSession: <Result>(operation: () => Result) => Result,
): BrowserConsentSession {
  const denied = immutableDecisions(deniedDecisions(settings));
  const initialSnapshot: AnalyticsConsentSnapshot = Object.freeze({ decisions: denied, hasChoice: false, undecidedReason: "missing" });
  const subscribers = new Set<() => void>();
  const retiredPurposes = new Set<AnalyticsPurposeIdentifier>();
  const latestDenials = new Map<AnalyticsPurposeIdentifier, number>();
  let snapshot = initialSnapshot;
  let observedStorage: StoredConsentRead | undefined;
  let verifiedLocalSource: string | undefined;
  let pending: PendingWithdrawal | undefined;
  let listening = false;
  let active = false;
  let reloading = false;

  function notifySubscribers(): void {
    for (const subscriber of subscribers) {
      try {
        subscriber();
      } catch {
        console.error("ANALYTICS_CONSENT_SUBSCRIBER_FAILED");
      }
    }
  }

  function reduce(purposes: readonly AnalyticsPurposeIdentifier[]): void {
    for (const purpose of applyReductionEffects(settings, purposes, browser)) retiredPurposes.add(purpose);
  }

  function canSettleDisputeInPlace(grants: readonly AnalyticsPurposeIdentifier[], unchanged: boolean): boolean {
    return pending !== undefined && !grants.some(purpose => retiredPurposes.has(purpose)) &&
      ((pending.verificationOnly && unchanged) || pending.purposes.every(purpose => grants.includes(purpose)));
  }

  function publish(next: AnalyticsConsentSnapshot, applyEffects?: () => void, reload = false, deferNotification = false): boolean {
    const changed = JSON.stringify(snapshot) !== JSON.stringify(next);
    if (changed) {
      snapshot = Object.freeze({
        ...next,
        decisions: immutableDecisions(next.decisions),
        ...(next.retry === undefined ? {} : { retry: immutableDecisions(next.retry) }),
      });
    }
    // Complete the browser transition before calling application-supplied listeners.
    applyEffects?.();
    updateListener();
    if (reload) browser.window.location.reload();
    if (changed && !deferNotification) notifySubscribers();
    return changed;
  }

  function reflectStorage(stored: StoredConsentRead, notified?: AnalyticsConsentResolution, matchesBacking = false): void {
    const storedSnapshot = storageSnapshot(stored, denied);
    const oldStorage = observedStorage;
    observedStorage = stored;
    if (stored.readable && stored.source !== verifiedLocalSource) verifiedLocalSource = undefined;
    const notifiedAt = notified?.status === "valid" ? Date.parse(notified.record.decidedAt) : undefined;
    // This document receives no storage event for its own verified save.
    const localAt = verifiedLocalSource !== undefined && stored.source === verifiedLocalSource && stored.resolution.status === "valid"
      ? Date.parse(stored.resolution.record.decidedAt) : undefined;
    const earlierNotice = notifiedAt !== undefined && localAt !== undefined && notifiedAt < localAt;
    if (earlierNotice && pending === undefined) return;
    // An equivalent notice can confirm the existing local choice only at its original verified time.
    const repeatsLocalChoice = pending?.verificationOnly === true && localAt !== undefined && notified?.status === "valid" &&
      JSON.stringify(notified.record.purposes) === JSON.stringify(storedSnapshot.decisions);
    const verifiedAt = matchesBacking ? notifiedAt : (notified === undefined || earlierNotice || repeatsLocalChoice) ? localAt : undefined;
    if (pending === undefined && notified === undefined && snapshot.persistence === "session-only" &&
        (!stored.readable || sameStoredConsent(oldStorage, stored) ||
          (oldStorage?.readable === false && stored.resolution.status === "undecided" && stored.resolution.reason === "missing"))) {
      return;
    }

    const previous = snapshot.decisions;
    const retained = grantedPurposes(storedSnapshot.decisions);
    const possibleGrants = stored.readable ? retained : denied.map(({ purpose }) => purpose);
    const activeGrants = grantedPurposes(previous);
    const deniedAt = new Map(pending?.deniedAt);
    const notifiedDecisions = notified?.status === "valid" ? notified.record.purposes : denied;
    const notifiedGrants = grantedPurposes(notifiedDecisions);
    if (notifiedAt !== undefined) rememberDenials(latestDenials, notifiedDecisions, notifiedAt);
    const notifiedReduction = notified !== undefined && [...activeGrants, ...possibleGrants].some(purpose => !notifiedGrants.includes(purpose));
    if (notifiedReduction) {
      // A notification without a valid decision instant cannot order a conflicting grant.
      rememberDenials(deniedAt, notifiedDecisions, notifiedAt ?? Infinity);
    }
    if (stored.resolution.status === "valid") {
      const instant = Date.parse(stored.resolution.record.decidedAt);
      if (!matchesBacking) rememberDenials(latestDenials, storedSnapshot.decisions, instant);
      rememberDenials(deniedAt, storedSnapshot.decisions.filter(({ purpose }) => activeGrants.includes(purpose)),
        instant);
      for (const purpose of retained) {
        const denial = latestDenials.get(purpose);
        if (denial !== undefined && instant <= denial) {
          deniedAt.set(purpose, Math.max(deniedAt.get(purpose) ?? -Infinity, denial));
        }
      }
    }

    let next = storedSnapshot;
    if (notified !== undefined && verifiedAt === undefined) {
      const removed = activeGrants.filter(purpose =>
        !notifiedGrants.includes(purpose) || (stored.readable && !retained.includes(purpose)));
      next = notified.status === "valid" ? { ...snapshot, decisions: restrictDecisions(previous, removed) }
        : storedSnapshot.hasChoice && retained.length === 0 ? storedSnapshot
        : { decisions: denied, hasChoice: false, undecidedReason: notified.reason };
    } else if (!stored.readable && notified === undefined) {
      if (pending !== undefined) return;
      // A failed read requires verified backing but supplies no withdrawal time.
      if (activeGrants.length > 0) rememberDenials(deniedAt, denied, -Infinity);
    }

    // Only matching durable bytes from a strictly later choice can lift a disputed denial.
    const blocked = possibleGrants.filter(purpose => {
      const instant = deniedAt.get(purpose);
      return instant !== undefined && (verifiedAt ?? -Infinity) <= instant;
    });
    if (blocked.length > 0) {
      const effective = restrictDecisions(next.decisions, blocked);
      const { removed } = compareAnalyticsPurposeDecisions(previous, effective);
      const purposes = [...new Set([...(pending?.purposes ?? []), ...removed, ...blocked])];
      const requested = pending?.requested ?? effective;
      // A failed read can dispute already-denied purposes without reducing the effective choice.
      const verificationOnly = !stored.readable && removed.length === 0 && (pending?.verificationOnly ?? true);
      pending = { purposes, requested, deniedAt, verificationOnly };
      publish({ decisions: restrictDecisions(previous, [...removed, ...blocked]), hasChoice: true,
        persistence: "stale-grant-retained", retry: requested }, () => reduce(removed));
      return;
    }

    if (pending !== undefined) {
      if (!stored.readable) return;
      next = storedSnapshot;
    }
    const { added, removed } = compareAnalyticsPurposeDecisions(previous, next.decisions);
    reloading = removed.length > 0;
    if (pending !== undefined) {
      const unchanged = added.length === 0 && removed.length === 0;
      // A passive read can confirm unchanged permissions without establishing a new grant time.
      const passiveConfirmation = pending.verificationOnly && unchanged && notified === undefined && stored.resolution.status === "valid";
      reloading ||= (verifiedAt === undefined && !passiveConfirmation) || !canSettleDisputeInPlace(retained, unchanged);
      pending = undefined;
    }
    publish(next, () => {
      if (reloading) reduce(removed);
      else loadPurposes(settings, added, browser);
    }, reloading);
  }

  function storageChanged(event: StorageEvent): void {
    if (reloading || (event.key !== analyticsConsentStorageKey && event.key !== null)) return;
    try {
      if (event.storageArea !== browser.window.localStorage) return;
    } catch {
      return;
    }
    const configuration = readCompiledAnalyticsConfiguration(settings);
    const notified = configuration.ok ? parseAnalyticsConsentRecord(
      event.newValue, createAnalyticsConsentContext(settings),
      createAnalyticsCollectionContext(settings, configuration.configuration), new Date(),
    ) : { status: "undecided", reason: "invalid" } as const;
    const stored = readStoredConsent(browser, settings);
    const matchesBacking = notified.status === "valid" && stored.resolution.status === "valid" && event.newValue === stored.source;
    reflectStorage(stored, notified, matchesBacking);
  }

  function pageHidden(event: PageTransitionEvent): void {
    if (!event.persisted) removeListener();
  }

  function pageShown(event: PageTransitionEvent): void {
    if (event.persisted && !reloading) {
      reflectStorage(readStoredConsent(browser, settings));
    }
  }

  function removeListener(): void {
    if (!listening) return;
    listening = false;
    browser.window.removeEventListener("storage", storageChanged);
    browser.window.removeEventListener("pagehide", pageHidden);
    browser.window.removeEventListener("pageshow", pageShown);
  }

  function updateListener(): void {
    const needed = active && (subscribers.size > 0 || pending !== undefined ||
      (canRunProviders(settings, browser) && grantedPurposes(snapshot.decisions).length > 0));
    if (!needed) {
      removeListener();
    } else if (!listening) {
      listening = true;
      browser.window.addEventListener("storage", storageChanged);
      browser.window.addEventListener("pagehide", pageHidden);
      browser.window.addEventListener("pageshow", pageShown);
    }
  }

  function save(requested: readonly AnalyticsPurposeDecision[]): AnalyticsConsentSaveResult {
    active = true;
    // A direct action before subscription must not publish a grant it is about to withdraw.
    const previous = observedStorage === undefined
      ? storageSnapshot(readStoredConsent(browser, settings), denied).decisions
      : snapshot.decisions;
    const next = requested.map(({ purpose, decision }) => ({ purpose, decision }));
    const transition = compareAnalyticsPurposeDecisions(previous, next);
    const requestedGrants = grantedPurposes(next);
    const withheld = next.filter(({ decision }) => decision === "denied").map(({ purpose }) => purpose);
    const decidedAt = new Date();
    const { persisted, stored } = persistDecisions(settings, next, browser, decidedAt);
    const storedDecisions = storageSnapshot(stored, denied).decisions;
    const { added: unstoredGrants, removed: firstConflicts } = compareAnalyticsPurposeDecisions(storedDecisions, next);
    if (persisted) {
      verifiedLocalSource = stored.source ?? undefined;
    } else if (stored.resolution.status !== "valid" || stored.source !== verifiedLocalSource ||
        unstoredGrants.length > 0 || firstConflicts.length > 0) {
      verifiedLocalSource = undefined;
    }
    const withdrawing = transition.removed.length > 0 || pending !== undefined || firstConflicts.length > 0;
    const needsRemoval = firstConflicts.length > 0 || (!stored.readable && (pending !== undefined || withheld.length > 0));
    const remaining = !persisted && needsRemoval
      ? removeUnverifiedRecord(settings, browser) : stored;
    observedStorage = remaining;
    const retained = storageSnapshot(remaining, denied).decisions;
    const conflicts = compareAnalyticsPurposeDecisions(retained, next).removed;
    const locallyRemoved = remaining.readable ? compareAnalyticsPurposeDecisions(previous, retained).removed : [];
    const removed = [...transition.removed, ...firstConflicts, ...conflicts, ...locallyRemoved];
    const purposes = [...new Set([
      ...(pending?.purposes ?? []), ...removed, ...(remaining.readable ? [] : withheld),
    ])];
    const retainedGrants = grantedPurposes(retained);
    // A local withdrawal takes effect in this document even when the record cannot be persisted.
    rememberDenials(latestDenials, next, decidedAt.getTime());
    if (!persisted && (purposes.some(purpose => !remaining.readable || retainedGrants.includes(purpose)) ||
        retainedGrants.some(purpose => pending?.deniedAt.has(purpose)))) {
      const deniedAt = new Map(pending?.deniedAt);
      rememberDenials(deniedAt, next, decidedAt.getTime());
      if (remaining.resolution.status === "valid") {
        rememberDenials(deniedAt, retained.filter(({ purpose }) => locallyRemoved.includes(purpose)),
          Date.parse(remaining.resolution.record.decidedAt));
      }
      pending = { purposes, requested: next, deniedAt, verificationOnly: false };
      publish(
        { decisions: restrictDecisions(previous, purposes), hasChoice: true, persistence: "stale-grant-retained", retry: next },
        () => reduce(removed),
      );
      return { persistence: "stale-grant-retained", reloading: false };
    }

    const persistence = persisted ? "persisted" : "session-only";
    // Retired loaders can still have executed code. Restore those grants in a fresh document.
    const supersedesDispute = persisted && transition.removed.length === 0 &&
      canSettleDisputeInPlace(requestedGrants, transition.added.length === 0);
    if (persisted) {
      // The local action is explicitly ordered after earlier choices, even within one clock tick.
      for (const purpose of requestedGrants) latestDenials.delete(purpose);
    }
    pending = undefined;
    const shouldReload = withdrawing && !supersedesDispute;
    reloading = shouldReload;
    const effective = withdrawing && !persisted ? retained : next;
    publish({ decisions: effective, hasChoice: true, persistence }, () => {
      if (shouldReload) reduce(removed);
      else loadPurposes(settings, transition.added, browser);
    }, shouldReload);
    return { persistence, reloading: shouldReload };
  }

  function subscribe(listener: () => void): () => void {
    const needsStorageCheck = !active || subscribers.size === 0;
    active = true;
    subscribers.add(listener);
    if (needsStorageCheck && !reloading) reflectStorage(readStoredConsent(browser, settings));
    updateListener();
    return () => {
      subscribers.delete(listener);
      updateListener();
    };
  }

  return {
    session: {
      getSnapshot: () => snapshot,
      subscribe: listener => runWithActiveSession(() => subscribe(listener)),
      save: requested => runWithActiveSession(() => save(requested)),
    },
    stop() {
      active = false;
      removeListener();
      const grants = grantedPurposes(snapshot.decisions);
      const retainDispute = pending !== undefined;
      if (!retainDispute) observedStorage = undefined;
      reloading = false;
      // Retain the retry and disputed purposes, without leaving any providers active.
      const changed = publish(retainDispute ? { ...snapshot, decisions: denied } : initialSnapshot, () => {
        if (grants.length > 0) reduce(grants);
      }, false, true);
      return changed ? notifySubscribers : undefined;
    },
  };
}

export function getBrowserAnalyticsConsentSession(settings: AnalyticsSettings): AnalyticsConsentSession {
  const browser = currentBrowser();
  const configuration = readCompiledAnalyticsConfiguration(settings);
  const key = JSON.stringify([
    createAnalyticsConsentContext(settings),
    configuration.ok ? createAnalyticsCollectionContext(settings, configuration.configuration) : null,
  ]);
  let documentSessions = consentByDocument.get(browser.document);
  if (documentSessions === undefined) {
    documentSessions = { sessions: new Map() };
    consentByDocument.set(browser.document, documentSessions);
  }
  const owner = documentSessions;
  const existing = owner.sessions.get(key);
  if (existing !== undefined) return existing.session;
  const created = createBrowserConsentSession(settings, browser, operation => {
    const previous = owner.active;
    owner.active = key;
    if (previous === undefined || previous === key) return operation();
    const notifyStoppedSession = owner.sessions.get(previous)?.stop();
    // A callback can take ownership again, so notify after the incoming transition settles.
    try {
      return operation();
    } finally {
      notifyStoppedSession?.();
    }
  });
  // Custom controls can retain a handle after its context stops. Keep it canonical for this document.
  owner.sessions.set(key, created);
  return created.session;
}
