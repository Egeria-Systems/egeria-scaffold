export const boundSdkUrl = "https://scripts.clarity.ms/0.8.78/clarity.js";
export const boundCollectionUrl = "https://f.clarity.ms/collect";
export const clarityScriptByteLimit = 1024 * 1024;

const sdkLiteral = /^https:\/\/scripts\.clarity\.ms\/([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})\/clarity\.js$/u;
const collectorLiteral = /^https:\/\/((?:[a-z]|www)\.clarity\.ms)\/collect$/u;
const reportedValuesLimit = 8;

export function clarityTagDestinations(body: string) {
  const urls = body.replaceAll("\\/", "/").match(/https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._~!$&()*+,;=:@%/?#-]+)?/giu) ?? [];
  return new Set(urls.filter(url => {
    const target = URL.parse(url);
    return target?.hostname.endsWith(".clarity.ms") &&
      (target.pathname.endsWith("/clarity.js") || target.pathname === "/collect");
  }));
}

export function matchesBoundClarityTag(destinations: ReadonlySet<string>): boolean {
  return destinations.size === 2 && destinations.has(boundSdkUrl) && destinations.has(boundCollectionUrl);
}

export function summarizeClarityTagDestinations(destinations: ReadonlySet<string>) {
  const sdkVersions: string[] = [];
  const collectorHosts: string[] = [];
  for (const destination of destinations) {
    const sdk = sdkLiteral.exec(destination)?.[1];
    const collector = collectorLiteral.exec(destination)?.[1];
    if (sdk) sdkVersions.push(sdk);
    if (collector) collectorHosts.push(collector);
  }
  return {
    matchesApprovedDestinations: matchesBoundClarityTag(destinations),
    approvedSdkPresent: destinations.has(boundSdkUrl),
    approvedCollectorPresent: destinations.has(boundCollectionUrl),
    destinationCount: destinations.size,
    sdkVersions: sdkVersions.sort().slice(0, reportedValuesLimit),
    collectorHosts: collectorHosts.sort().slice(0, reportedValuesLimit),
  };
}

export type ClarityTagDestinationSummary = ReturnType<typeof summarizeClarityTagDestinations>;

export function requireBoundTag(body: Buffer | string, reportRefusal?: (summary: ClarityTagDestinationSummary) => void): void {
  const destinations = clarityTagDestinations(body.toString());
  if (!matchesBoundClarityTag(destinations)) {
    reportRefusal?.(summarizeClarityTagDestinations(destinations));
    throw new Error("CLARITY_TAG_DESTINATIONS_REFUSED");
  }
}
