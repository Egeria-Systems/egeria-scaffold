import { isDeepStrictEqual } from "node:util";

const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

export function hasAppRuntimeEvidence(result, identifier) {
  const builds = result.appBuildEvidence;
  const build = builds?.[0];
  return isDeepStrictEqual(result.workerIntegration, { executed: [identifier], skipped: [] }) &&
    Array.isArray(builds) && builds.length === 1 && build?.fixture === identifier &&
    build.effect?.version === "4.0.0-rc.112" &&
    /^[a-f0-9]{64}$/u.test(build.effect?.packageSha256 ?? "") &&
    Array.isArray(build.client?.files) && build.client.files.length > 0 &&
    positiveInteger(build.client.bytes) &&
    Array.isArray(build.client.inspectedEffectMarkers) && build.client.inspectedEffectMarkers.length > 0 &&
    positiveInteger(build.server?.files) && positiveInteger(build.server?.bytes) &&
    build.worker?.path === "apps/web/.open-next/server-functions/default/handler.mjs" &&
    positiveInteger(build.worker.bytes) && /^[a-f0-9]{64}$/u.test(build.worker.sha256 ?? "");
}
