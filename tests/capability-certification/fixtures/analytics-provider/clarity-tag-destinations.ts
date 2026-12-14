export const boundSdkUrl = "https://scripts.clarity.ms/0.8.78/clarity.js";
export const boundCollectionUrl = "https://k.clarity.ms/collect";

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

export function requireBoundTag(body: Buffer | string): void {
  if (!matchesBoundClarityTag(clarityTagDestinations(body.toString()))) {
    throw new Error("CLARITY_TAG_DESTINATIONS_REFUSED");
  }
}
