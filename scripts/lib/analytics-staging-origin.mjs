const dedicatedWorkersDevHostnamePattern =
  /^integration-test-deploy\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/u;
const customStagingHostnamePattern =
  /^(?=.{1,253}$)(?!.*(?:^|\.)workers\.dev$)(?!.*\.(?:localhost|local|internal)$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

export function isAnalyticsWorkersDevHostname(hostname) {
  return typeof hostname === "string" && dedicatedWorkersDevHostnamePattern.test(hostname);
}

export function isAnalyticsStagingHostname(hostname) {
  return typeof hostname === "string" &&
    (customStagingHostnamePattern.test(hostname) || isAnalyticsWorkersDevHostname(hostname));
}

export function requireAnalyticsStagingOrigin(origin) {
  const target = URL.parse(typeof origin === "string" ? origin : "");
  if (target?.protocol !== "https:" || target.port !== "" ||
      target.origin !== origin || !isAnalyticsStagingHostname(target.hostname)) {
    throw new Error("ANALYTICS_STAGING_ORIGIN_INVALID");
  }
  return target;
}
