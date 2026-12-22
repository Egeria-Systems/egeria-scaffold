#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { nativeReviewDecision, parseCertificationReview } from "./lib/live-test-continuation.mjs";
import { positiveId, repository, stamp } from "./lib/live-test-readiness.mjs";

async function readApprovals(id, token) {
  const url = "https://api.github.com/repos/" + repository + "/actions/runs/" + id + "/approvals";
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + token, "X-GitHub-Api-Version": "2026-03-10",
      Accept: "application/vnd.github+json" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return undefined;
  return response.json();
}

async function verified(env) {
  const input = env.CERTIFICATION_REVIEW;
  if (input === undefined || input === "") return true;
  const binding = parseCertificationReview(input);
  const id = Number(env.GITHUB_RUN_ID);
  if (!binding || !positiveId(id) || String(id) !== env.GITHUB_RUN_ID ||
      env.GITHUB_REPOSITORY !== repository || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" || env.GITHUB_RUN_ATTEMPT !== "1" ||
      !/^[a-f0-9]{40}$/u.test(env.GITHUB_SHA ?? "") || env.EXPECTED_REVISION !== env.GITHUB_SHA ||
      !env.GITHUB_TOKEN || Date.now() >= stamp(binding.reviewBy)) return false;
  const history = await readApprovals(id, env.GITHUB_TOKEN);
  return Date.now() < stamp(binding.reviewBy) && nativeReviewDecision(history, binding) === "approved";
}

if (process.argv[1] === fileURLToPath(import.meta.url) && !await verified(process.env).catch(() => false)) {
  process.stderr.write("CLARITY_LIVE_APPROVAL_UNVERIFIED\n");
  process.exitCode = 1;
}
