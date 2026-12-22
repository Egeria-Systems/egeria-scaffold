#!/usr/bin/env node
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readLiveTestReadiness } from "./prepare-live-test.mjs";
import { authenticatedDispatcher, clarityWorkflow, dispatchClarity, readGitHub } from "./lib/live-test-github.mjs";
import { clarityEnvironment, observeClarityRun, parseCertificationReview, scopeApprovalComment } from "./lib/live-test-continuation.mjs";
import { blocked, currentRevision, fingerprint, isEvidenceSource, matchingDispatchRun, positiveId, repository, scopeFingerprint, stamp } from "./lib/live-test-readiness.mjs";

const maximumBytes = 256 * 1024;
const sha256 = /^[a-f0-9]{64}$/u;
const outcomeUrl = "https://github.com/" + repository + "/actions/runs/";

class ContinuationBlocked extends Error {}

function requireEvidence(condition, reason) {
  if (!condition) throw new ContinuationBlocked(reason);
}

async function ownedBytes(path, optional = false) {
  requireEvidence(typeof path === "string" && isAbsolute(path) && resolve(path) === path &&
    await realpath(dirname(path)) === dirname(path), "private_path_unverified");
  const parent = await lstat(dirname(path));
  requireEvidence(parent.isDirectory() && parent.uid === process.getuid() && (parent.mode & 0o022) === 0,
    "private_path_unverified");
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (optional && error.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const info = await handle.stat();
    requireEvidence(info.isFile() && info.uid === process.getuid() && (info.mode & 0o077) === 0 &&
      info.nlink === 1 && info.size <= maximumBytes, "private_record_unverified");
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    requireEvidence(bytesRead === info.size, "private_record_changed");
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function readRecord(path, optional = false) {
  const bytes = await ownedBytes(path, optional);
  if (!bytes) return undefined;
  const value = JSON.parse(bytes.toString("utf8"));
  requireEvidence(value && typeof value === "object" && !Array.isArray(value), "private_record_unverified");
  return { path, bytes, value };
}

async function flushDirectory(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function recordBytes(value) {
  const bytes = Buffer.from(JSON.stringify(value) + "\n");
  requireEvidence(bytes.length <= maximumBytes, "private_record_too_large");
  return bytes;
}

async function persistNewRecord(path, handle, bytes) {
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await flushDirectory(dirname(path));
}

async function writeNew(path, value) {
  const bytes = recordBytes(value);
  const handle = await open(path, "wx", 0o600);
  await persistNewRecord(path, handle, bytes);
}

async function replaceRecord(record, next) {
  if (isDeepStrictEqual(record.value, next)) return;
  const temporary = join(dirname(record.path), ".egeria-" + randomUUID() + ".json");
  await writeNew(temporary, next);
  try {
    requireEvidence((await ownedBytes(record.path)).equals(record.bytes), "private_record_changed");
    await rename(temporary, record.path);
    await flushDirectory(dirname(record.path));
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}

async function withStageClaim(stagingPath, action) {
  const claim = stagingPath + ".live-certification.lock";
  const owner = recordBytes({ owner: process.pid });
  let handle;
  try {
    handle = await open(claim, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") throw new ContinuationBlocked("dispatch_claim_held");
    throw error;
  }
  try {
    await persistNewRecord(claim, handle, owner);
    return await action();
  } finally {
    await unlink(claim);
    await flushDirectory(dirname(claim));
  }
}

function journalPaths(stagingPath, grantDigest) {
  requireEvidence(typeof grantDigest === "string" && sha256.test(grantDigest), "dispatch_binding_unverified");
  const directory = join(dirname(stagingPath), "." + basename(stagingPath) + ".live-certification");
  return {
    directory, intent: join(directory, grantDigest + ".intent.json"),
    receipt: join(directory, grantDigest + ".receipt.json"),
    review: join(directory, grantDigest + ".review.json"),
  };
}

async function checkJournal(paths, create = false) {
  if (create) {
    await mkdir(paths.directory, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    await flushDirectory(dirname(paths.directory));
  }
  const info = await lstat(paths.directory).catch(error => {
    if (!create && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return false;
  requireEvidence(info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o077) === 0,
    "private_journal_unverified");
  return true;
}

async function hasJournalRecord(paths) {
  if (!await checkJournal(paths)) return false;
  for (const path of [paths.intent, paths.receipt, paths.review]) {
    // A malformed record spends the grant as surely as a readable one.
    if (await lstat(path).catch(error => { if (error.code !== "ENOENT") throw error; })) return true;
  }
  return false;
}

async function intake(requestPath, stagingPath) {
  const [request, staging] = await Promise.all([readRecord(requestPath), readRecord(stagingPath)]);
  requireEvidence(request.path !== staging.path && request.value.schemaVersion === 1 && staging.value.schemaVersion === 1 &&
    request.value.workflow === clarityWorkflow && request.value.case === "exercise", "unsupported_pilot_request");
  const lane = staging.value.lanes?.[clarityEnvironment];
  const lease = lane?.lease;
  requireEvidence(lease?.state === "held" && typeof lease.id === "string" && sha256.test(lease.id) &&
    lease.scopeSha256 === request.value.scope?.sha256, "pilot_lease_unverified");
  return { request, staging, lane, lease };
}

async function ownerGrant(files, entry, inputs, { historical = false } = {}) {
  const { request, staging, lane } = files;
  requireEvidence(entry?.revision && typeof entry.sha256 === "string" && sha256.test(entry.sha256),
    "pilot_grant_unverified");
  const [grant, scopeBytes] = await Promise.all([
    readRecord(entry.source), ownedBytes(request.value.scope.source),
  ]);
  const raw = grant.value;
  const review = parseCertificationReview(inputs?.certification_review);
  requireEvidence(review && fingerprint(grant.bytes) === entry.sha256 && fingerprint(scopeBytes) === request.value.scope.sha256 &&
    Object.keys(inputs).length === 2 && (inputs.expected_revision === entry.revision) &&
    raw.schemaVersion === 1 && raw.workflow === clarityWorkflow && raw.case === "exercise" &&
    raw.workflowSha256 === entry.workflowSha256 && raw.revision === entry.revision &&
    raw.dispatcherId === entry.dispatcherId && raw.reviewerId === review.reviewerId &&
    raw.environmentId === review.environmentId &&
    (historical || (raw.dispatcherId === lane.dispatcherId && raw.reviewerId === lane.protection?.reviewerId &&
      raw.identitySha256 === lane.identitySha256)) &&
    raw.scopeSource === request.value.scope.source && raw.scopeSha256 === review.scopeSha256 &&
    raw.scopeSha256 === request.value.scope.sha256 && raw.scopeSha256 === entry.scopeSha256 &&
    raw.stagingPath === staging.path && raw.maximumDispatches === 1 && raw.inputsSha256 === scopeFingerprint(inputs) &&
    raw.startsAt === request.value.scope.startsAt && stamp(raw.startsAt) < stamp(raw.reviewBy) &&
    raw.reviewBy === review.reviewBy && raw.effectsEnd === review.effectsEnd && raw.effectsEnd === request.value.scope.endsAt &&
    typeof raw.returnRoute === "string" && raw.returnRoute.length <= 1024 && raw.returnRoute.trim() !== "",
  "pilot_grant_unverified");
  return { grant: raw, review };
}

function requestFingerprint(request) {
  const { dispatch, ...scope } = request;
  return scopeFingerprint(scope);
}

async function queueCandidate(files) {
  const { request, staging, lane, lease } = files;
  const prepared = await readLiveTestReadiness(request.value, staging.value);
  if (prepared.result.status !== "ready_to_queue") return prepared;
  const { admitted, result } = prepared;
  requireEvidence(Object.hasOwn(request.value.inputs ?? {}, "certification_review"), "pilot_grant_unverified");
  const entry = recordedGrant(files, admitted.preparation?.sha256);
  const { grant, review } = await ownerGrant(files, entry, admitted.inputs);
  requireEvidence(review.environmentId === admitted.environmentId && grant.inputsSha256 === result.inputsSha256 &&
    grant.revision === result.revision && grant.workflowSha256 === result.workflowSha256 &&
    // The protected path and its names come from the reviewed workflow.
    admitted.jobName === "verify-and-deploy" && positiveId(admitted.workflowId), "pilot_grant_unverified");
  requireEvidence(Date.now() < stamp(review.reviewBy), "review_cutoff_passed");
  const binding = {
    repository, workflow: clarityWorkflow, environment: clarityEnvironment, case: "exercise",
    workflowId: admitted.workflowId, jobName: admitted.jobName, needs: admitted.needs,
    workflowSha256: result.workflowSha256, revision: result.revision, approvalKey: result.approvalKey,
    dispatcherId: lane.dispatcherId, identitySha256: lane.identitySha256, leaseId: lease.id,
    grantSha256: entry.sha256, grantSource: entry.source, requestSha256: requestFingerprint(request.value),
    inputsSha256: result.inputsSha256, startsAt: grant.startsAt, ...review,
  };
  const paths = journalPaths(grant.stagingPath, entry.sha256);
  requireEvidence(isEvidenceSource(paths.receipt), "dispatch_receipt_unverified");
  // Reserve space for the receipt with the widest run ID GitHub can return to this command.
  const largestReceipt = dispatchReceipt(binding, Number.MAX_SAFE_INTEGER);
  mirroredRecords(files, binding, { path: paths.receipt, value: largestReceipt, bytes: recordBytes(largestReceipt) });
  return { result, binding, paths, inputs: admitted.inputs };
}

function dispatchReceipt(binding, runId) {
  const { repository, workflow, grantSha256, approvalKey, inputsSha256 } = binding;
  return { repository, workflow, ref: "main", runId, grantSha256, approvalKey, inputsSha256 };
}

function references(binding, receipt) {
  const request = { approvalKey: binding.approvalKey, grantSha256: binding.grantSha256 };
  if (!receipt) return { request, dispatch: request };
  request.runId = receipt.value.runId;
  const { repository, workflow, ref, runId, inputsSha256 } = receipt.value;
  return { request, dispatch: { ...request, receipt: { repository, workflow, ref, runId, inputsSha256,
    source: receipt.path, sha256: fingerprint(receipt.bytes) } } };
}

function requireCompatibleMirrors(files, binding, receipt) {
  const intent = references(binding).request;
  const next = references(binding, receipt);
  requireEvidence(files.lease.id === binding.leaseId && requestFingerprint(files.request.value) === binding.requestSha256 &&
    [undefined, intent, next.request].some(value => isDeepStrictEqual(value, files.request.value.dispatch)) &&
    [undefined, intent, next.dispatch].some(value => isDeepStrictEqual(value, files.lease.dispatch)) &&
    (files.lease.runId === undefined || files.lease.runId === receipt?.value.runId),
  "dispatch_binding_unverified");
  return next;
}

function mirroredRecords(files, binding, receipt) {
  const next = requireCompatibleMirrors(files, binding, receipt);
  const staging = structuredClone(files.staging.value);
  const lease = staging.lanes[clarityEnvironment].lease;
  lease.dispatch = next.dispatch;
  if (receipt) lease.runId = receipt.value.runId;
  const request = { ...files.request.value, dispatch: next.request };
  recordBytes(staging);
  recordBytes(request);
  return { staging, request };
}

async function mirrorDispatch(files, binding, receipt) {
  const { staging, request } = mirroredRecords(files, binding, receipt);
  await replaceRecord(files.staging, staging);
  await replaceRecord(files.request, request);
  return { request, staging };
}

async function sendOnce(requestPath, stagingPath, initial) {
  return withStageClaim(stagingPath, async () => {
    const files = await intake(requestPath, stagingPath);
    if (files.lease.dispatch || files.request.value.dispatch || files.lease.runId !== undefined) {
      return blocked(["dispatch_intent_unresolved"]);
    }
    const candidate = await queueCandidate(files);
    if (!candidate.binding) return candidate.result;
    const { binding, paths, inputs } = candidate;
    requireEvidence(isDeepStrictEqual(initial.binding, binding) &&
      await authenticatedDispatcher() === binding.dispatcherId, "dispatch_actor_or_binding_unverified");
    await checkJournal(paths, true);
    requireEvidence(!await hasJournalRecord(paths), "dispatch_grant_already_claimed");
    try {
      await writeNew(paths.intent, binding);
    } catch (error) {
      if (error.code === "EEXIST") throw new ContinuationBlocked("dispatch_grant_already_claimed");
      throw error;
    }
    const postIntent = await mirrorDispatch(files, binding);
    const armed = await intake(requestPath, stagingPath);
    requireEvidence(isDeepStrictEqual(armed.request.value, postIntent.request) &&
      isDeepStrictEqual(armed.staging.value, postIntent.staging), "dispatch_preflight_changed");
    const entry = recordedGrant(armed, binding.grantSha256);
    const { grant } = await ownerGrant(armed, entry, inputs);
    requireEvidence(await checkJournal(paths) && isDeepStrictEqual((await readRecord(paths.intent)).value, binding) &&
      !await readRecord(paths.receipt, true) && !await readRecord(paths.review, true) &&
      grant.revision === binding.revision, "dispatch_preflight_changed");
    const [head, dispatcher] = await Promise.all([readGitHub("git/ref/heads/main"), authenticatedDispatcher()]);
    requireEvidence(currentRevision(head) === binding.revision && dispatcher === binding.dispatcherId,
      "dispatch_preflight_changed");
    // The hosted reads can outlast a local grant or custody change.
    const [requestBytes, stagingBytes, grantBytes, scopeBytes] = await Promise.all([
      ownedBytes(requestPath), ownedBytes(stagingPath), ownedBytes(entry.source), ownedBytes(grant.scopeSource),
    ]);
    requireEvidence(requestBytes.equals(armed.request.bytes) && stagingBytes.equals(armed.staging.bytes) &&
      fingerprint(grantBytes) === entry.sha256 && fingerprint(scopeBytes) === grant.scopeSha256 &&
      Date.now() < stamp(binding.reviewBy), "dispatch_preflight_changed");
    const runId = await dispatchClarity(inputs);
    requireEvidence(runId, "dispatch_delivery_unverified");
    await writeNew(paths.receipt, dispatchReceipt(binding, runId));
    await mirrorDispatch(armed, binding, await readRecord(paths.receipt));
    const hostedRun = await readGitHub("actions/runs/" + runId);
    const status = matchingDispatchRun(hostedRun, { ...binding, runId }) ? "dispatched" : "dispatch_acknowledged";
    return { status, runId, runUrl: outcomeUrl + runId };
  });
}

function recordedGrant(files, grantDigest) {
  const grants = files.lane.dispatchGrants;
  const entries = Array.isArray(grants) ? grants.filter(grant => grant?.sha256 === grantDigest) : [];
  requireEvidence(entries.length === 1, "pilot_grant_unverified");
  return entries[0];
}

async function resumeRun(requestPath, stagingPath, initial) {
  const grantDigest = initial.lease.dispatch?.grantSha256 ?? initial.request.value.dispatch?.grantSha256;
  const paths = journalPaths(initial.staging.path, grantDigest);
  requireEvidence(await checkJournal(paths), "dispatch_intent_unresolved");
  const [intent, receipt] = await Promise.all([readRecord(paths.intent), readRecord(paths.receipt, true)]);
  requireEvidence(receipt, "dispatch_delivery_unverified");
  const { value: record } = receipt;
  const binding = intent.value;
  const historicalGrant = { ...binding, source: binding.grantSource, sha256: grantDigest };
  const inputs = { expected_revision: binding.revision, ...initial.request.value.inputs };
  const { grant, review } = await ownerGrant(initial, historicalGrant, inputs, { historical: true });
  requireEvidence(binding.repository === repository && binding.workflow === clarityWorkflow &&
    binding.case === "exercise" && binding.environment === clarityEnvironment && binding.jobName === "verify-and-deploy" &&
    positiveId(binding.workflowId) && /^[a-f0-9]{64}$/u.test(binding.approvalKey ?? "") &&
    Array.isArray(binding.needs) && binding.needs.every(name => typeof name === "string") &&
    binding.grantSha256 === grantDigest && binding.inputsSha256 === grant.inputsSha256 &&
    binding.startsAt === grant.startsAt && binding.revision === grant.revision && binding.workflowSha256 === grant.workflowSha256 &&
    binding.identitySha256 === grant.identitySha256 && binding.dispatcherId === grant.dispatcherId &&
    Object.entries(review).every(([key, value]) => binding[key] === value) &&
    record.repository === repository && record.workflow === clarityWorkflow && record.ref === "main" &&
    positiveId(record.runId) && record.approvalKey === binding.approvalKey &&
    record.inputsSha256 === binding.inputsSha256 && record.grantSha256 === grantDigest, "dispatch_binding_unverified");
  const mirrors = requireCompatibleMirrors(initial, binding, receipt);
  const path = "actions/runs/" + record.runId;
  const approvalHistoryPath = path + "/approvals";
  const runBinding = { ...binding, runId: record.runId };
  const run = await readGitHub(path);
  requireEvidence(matchingDispatchRun(run, runBinding), "dispatch_binding_unverified");
  if (!isDeepStrictEqual(initial.lease.dispatch, mirrors.dispatch) ||
      !isDeepStrictEqual(initial.request.value.dispatch, mirrors.request) || initial.lease.runId !== record.runId) {
    await withStageClaim(stagingPath, async () => {
      const files = await intake(requestPath, stagingPath);
      requireEvidence((await ownedBytes(paths.intent)).equals(intent.bytes) &&
        (await ownedBytes(paths.receipt)).equals(receipt.bytes), "dispatch_binding_unverified");
      await ownerGrant(files, historicalGrant, inputs, { historical: true });
      await mirrorDispatch(files, binding, receipt);
    });
  }
  const [jobs, history, artifacts] = await Promise.all([
    readGitHub(path + "/attempts/1/jobs?per_page=100"),
    readGitHub(approvalHistoryPath),
    run?.status === "completed" ? readGitHub(path + "/artifacts?per_page=100") : undefined,
  ]);
  const outcome = { runId: record.runId, runUrl: outcomeUrl + record.runId };
  const reviewDeadline = stamp(review.reviewBy);
  const observed = observeClarityRun(runBinding, run, jobs, history, artifacts, Date.now());
  if (["waiting", "preparing"].includes(observed.status) && Date.now() >= reviewDeadline) {
    return { ...outcome, status: "review_cutoff_passed" };
  }
  if (observed.status !== "waiting") return { ...outcome, ...observed };
  // A stale pending view is insufficient. Recheck the scope, environments and job through normal readiness.
  const current = await intake(requestPath, stagingPath);
  const currentBinding = requireCompatibleMirrors(current, binding, receipt);
  requireEvidence(isDeepStrictEqual(current.lease.dispatch, currentBinding.dispatch) &&
    isDeepStrictEqual(current.request.value.dispatch, currentBinding.request), "dispatch_binding_unverified");
  const handoff = await withStageClaim(stagingPath, async () => {
    const prepared = await readLiveTestReadiness(current.request.value, current.staging.value);
    const ready = prepared.result;
    if (ready.status !== "awaiting_environment_review") return { ...outcome, ...ready };
    if (Date.now() >= reviewDeadline) return { ...outcome, status: "review_cutoff_passed" };
    requireEvidence(positiveId(observed.jobId) && ready.approvalKey === binding.approvalKey &&
      prepared.admitted.environmentId === binding.environmentId && prepared.admitted.workflowId === binding.workflowId &&
      prepared.admitted.jobId === observed.jobId,
    "pending_review_unverified");
    // Read history after readiness so a decision made during the refresh suppresses the handoff.
    const latestHistory = await readGitHub(approvalHistoryPath);
    const refreshed = observeClarityRun(runBinding, run, jobs, latestHistory, artifacts, Date.now());
    if (refreshed.status !== "waiting") return { ...outcome, ...refreshed };
    const latest = await intake(requestPath, stagingPath);
    requireEvidence(isDeepStrictEqual(latest.request.value, current.request.value) &&
      isDeepStrictEqual(latest.lane, current.lane), "pending_review_unverified");
    await ownerGrant(latest, recordedGrant(latest, grantDigest), inputs);
    if (Date.now() >= reviewDeadline) return { ...outcome, status: "review_cutoff_passed" };
    const notice = { runId: record.runId, jobId: observed.jobId, reviewKey: ready.reviewKey, reviewUrl: outcome.runUrl,
      reviewerId: binding.reviewerId, scopeSource: grant.scopeSource, reviewBy: review.reviewBy,
      returnRoute: grant.returnRoute };
    let notification = "new";
    try {
      await writeNew(paths.review, notice);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      requireEvidence(isDeepStrictEqual((await readRecord(paths.review)).value, notice), "pending_review_unverified");
      notification = "existing";
    }
    return { ...outcome, status: ready.status, reviewKey: ready.reviewKey, reviewUrl: outcome.runUrl,
      reviewerId: binding.reviewerId, reviewBy: review.reviewBy, notification, comment: scopeApprovalComment(review.scopeSha256) };
  });
  if (handoff.status === "awaiting_environment_review" && Date.now() >= reviewDeadline) {
    return { ...outcome, status: "review_cutoff_passed" };
  }
  return handoff;
}

async function tick(args) {
  if ((args.length !== 4 && !(args.length === 5 && args[4] === "--dispatch")) ||
      args[0] !== "--request" || args[2] !== "--staging") return blocked(["usage_invalid"]);
  const requestPath = args[1];
  const stagingPath = args[3];
  const files = await intake(requestPath, stagingPath);
  if (files.lease.dispatch || files.request.value.dispatch) return resumeRun(requestPath, stagingPath, files);
  const candidate = await queueCandidate(files);
  if (!candidate.binding) return candidate.result;
  if (await hasJournalRecord(candidate.paths)) {
    return blocked(["dispatch_grant_already_claimed"]);
  }
  return args.length === 5 ? sendOnce(requestPath, stagingPath, candidate) : candidate.result;
}

let result;
try {
  result = await tick(process.argv.slice(2));
} catch (error) {
  result = blocked([error instanceof ContinuationBlocked ? error.message : "private_continuation_unverified"]);
}
process.stdout.write(JSON.stringify(result) + "\n");
process.exitCode = result.status === "blocked" ? 1 : 0;
