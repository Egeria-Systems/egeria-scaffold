import { fileURLToPath } from "node:url";
import {
  boundCollectionUrl,
  boundSdkUrl,
  clarityTagDestinations,
  matchesBoundClarityTag,
} from "../tests/capability-certification/fixtures/analytics-provider/clarity-tag-destinations.ts";
import { approvedClarityPreflightDispatch, requestClarityDiagnosticOnce } from "./clarity-staging-preflight-diagnostic.mjs";
import { requireObservabilityStagingOrigin } from "./observability-staging-worker.mjs";

const scriptMedia = /^(?:application|text)\/(?:x-)?javascript(?:;|$)/iu;
const scriptLimit = 1024 * 1024;
const sdkLiteral = /^https:\/\/scripts\.clarity\.ms\/([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})\/clarity\.js$/u;
const collectorLiteral = /^https:\/\/((?:[a-z]|www)\.clarity\.ms)\/collect$/u;
const reportedValuesLimit = 8;

function summarizeDestinations(body) {
  const destinations = clarityTagDestinations(body);
  const sdkVersions = [];
  const collectorHosts = [];
  for (const destination of destinations) {
    const sdk = sdkLiteral.exec(destination);
    const collector = collectorLiteral.exec(destination);
    if (sdk) sdkVersions.push(sdk[1]);
    if (collector) collectorHosts.push(collector[1]);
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

async function inspectTag(env, requestTag) {
  if (!approvedClarityPreflightDispatch(env) || env.INSPECT_PROVIDER_TAG !== "true" ||
      env.CLOSED_CLARITY_PREFLIGHT_OUTCOME !== "success") return { outcome: "not-admitted" };

  const { DEPLOY_URL: origin, MICROSOFT_CLARITY_PROJECT_ID: project } = env;
  try {
    requireObservabilityStagingOrigin(origin);
  } catch {
    return { outcome: "input" };
  }
  if (typeof project !== "string" || !/^[a-z0-9]{8,32}$/u.test(project)) return { outcome: "input" };

  let response;
  try {
    response = await requestTag("https://www.clarity.ms/tag/" + project, {
      method: "GET", agent: false, signal: AbortSignal.timeout(8000),
      headers: { Origin: origin, "Accept-Encoding": "identity" },
    });
  } catch {
    return { outcome: "transport" };
  }

  try {
    const httpStatus = response.statusCode;
    if (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) return { outcome: "transport" };
    if (httpStatus !== 200) return { outcome: "http", httpStatus };
    const types = response.headersDistinct["content-type"];
    const encoding = response.headers["content-encoding"]?.toLowerCase();
    if (types?.length !== 1 || !scriptMedia.test(types[0]) || (encoding !== undefined && encoding !== "identity")) {
      return { outcome: "headers", httpStatus };
    }

    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of response) {
        size += chunk.byteLength;
        if (size > scriptLimit) return { outcome: "body", httpStatus };
        chunks.push(chunk);
      }
    } catch {
      return { outcome: "body", httpStatus };
    }
    if (!response.complete || size === 0) return { outcome: "body", httpStatus };

    return { outcome: "observed", httpStatus, ...summarizeDestinations(Buffer.concat(chunks).toString("utf8")) };
  } finally {
    response.destroy();
  }
}

export async function runClarityTagDestinationDiagnostic(env, {
  requestTag = requestClarityDiagnosticOnce, writeReport = (report) => process.stdout.write(report),
} = {}) {
  const report = await inspectTag(env, requestTag);
  writeReport(JSON.stringify(report) + "\n");
  return report.outcome === "observed";
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    if (process.argv.length !== 2) throw new Error("Unexpected diagnostic arguments");
    if (!await runClarityTagDestinationDiagnostic(process.env)) process.exitCode = 1;
  } catch {
    process.stdout.write('{"outcome":"unverified"}\n');
    process.exitCode = 1;
  }
}
