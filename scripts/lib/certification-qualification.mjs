import { successfulJob } from "./clarity-standing-admission.mjs";

const partitions = {
  analytics: ["analytics-public-profiles", "analytics-app-and-install-order"],
  contact: ["contact-composition-and-preservation", "contact-environment-profiles"],
};
const scopes = ["contracts", "analytics", "contact", "booking-and-multilingual", "app-transitions", "foundation-optionals"];

export function compiledGroupNames(selections, split = true) {
  if (!Array.isArray(selections) || selections.length === 0 ||
      selections.some(scope => !scopes.includes(scope))) return undefined;
  const groups = selections.flatMap(scope => split ? partitions[scope] ?? [scope] : [scope]);
  return new Set(groups).size === groups.length ? groups : undefined;
}

const compiledJob = "verify-compiled-cli";
const compiledLabel = "Compiled CLI (${{ matrix.group }})";
const mainFirstAttempt = "github.repository == 'Egeria-Systems/egeria-scaffold' && github.ref == 'refs/heads/main' && github.run_attempt == '1'";
const fixtureStep = "Check generated certification fixture";
const contractsOnly = "matrix.group == 'contracts'";
const proofSteps = ["Record compiled Clarity qualification proof", "Upload compiled Clarity qualification proof"];
const commands = new Map([
  ["Verify approved revision", "node scripts/verify-approved-revision.mjs"],
  ["Install builder dependencies", "pnpm install --frozen-lockfile"],
  ["Build builder", "pnpm run build:builder"],
  ["Test compiled CLI scope", "pnpm --filter @egeria-systems/cli run test"],
]);

export const manualClarityQualification = { scopes: ["contracts", "analytics"], fixture: "clarity", clarityProof: true };
export const web3formsQualification = { scopes: ["contracts", "contact"], fixture: "web3forms" };

function onlyStep(steps, name) {
  const matches = steps.filter(step => step?.name === name);
  return matches.length === 1 ? matches[0] : undefined;
}

function requiredStep(steps, name, condition) {
  const step = onlyStep(steps, name);
  return step?.if === condition && step?.["continue-on-error"] === undefined ? step : undefined;
}

export function compiledQualificationJobs(selection) {
  const groups = compiledGroupNames(selection.scopes, selection.split);
  if (!groups || (selection.fixture && !groups.includes("contracts"))) return undefined;
  return groups.map(group => ({ name: "Compiled CLI (" + group + ")", steps: [
    ...commands.keys(),
    ...(selection.fixture && group === "contracts" ? [fixtureStep] : []),
    ...(selection.clarityProof ? proofSteps : []),
  ] }));
}

function validCompiledJob(definition, job, selection, requirements) {
  const matrix = job?.strategy?.matrix;
  if (!job || job.name !== compiledLabel || job.if !== mainFirstAttempt || job.needs !== undefined || job.environment ||
      job["continue-on-error"] !== undefined || !Array.isArray(job.steps) || job.permissions?.contents !== "read" ||
      Object.keys(job.permissions).length !== 1 || job.strategy?.["fail-fast"] !== false ||
      !matrix || Object.keys(matrix).length !== 1 || !Array.isArray(matrix.group) ||
      !sameEntries(matrix.group, requirements.map(({ name }) => name.slice("Compiled CLI (".length, -1)))) return false;
  const expressions = JSON.stringify([definition.env, job]).matchAll(/\$\{\{(.*?)\}\}/gu);
  if ([...expressions].some(([, value]) => /\b(?:secrets|vars)\b|\bgithub\s*(?:\.\s*token\b|\[)|\btoJSON\(\s*github\b/iu.test(value))) {
    return false;
  }
  const checkout = requiredStep(job.steps, "Check out repository");
  if (!checkout?.uses?.startsWith("actions/checkout@") || checkout.with?.["persist-credentials"] !== false ||
      checkout.with?.ref !== "${{ github.sha }}") return false;
  if ([...commands].some(([name, command]) => requiredStep(job.steps, name)?.run?.trim() !== command) ||
      requiredStep(job.steps, "Test compiled CLI scope")?.env?.EGERIA_CLI_TEST_SCOPE !== "${{ matrix.group }}") return false;
  if (selection.fixture &&
      requiredStep(job.steps, fixtureStep, contractsOnly)?.run !== "node scripts/qualify-certification-fixture.mjs " + selection.fixture) {
    return false;
  }
  if (selection.clarityProof) {
    const record = requiredStep(job.steps, proofSteps[0]);
    const upload = requiredStep(job.steps, proofSteps[1]);
    if (record?.run !== "node scripts/clarity-staging.mjs compiled-proof" ||
        !upload?.uses?.startsWith("actions/upload-artifact@") || upload.with?.["if-no-files-found"] !== "error" ||
        upload.with?.name !== "clarity-compiled-${{ matrix.group }}" ||
        upload.with?.path !== "${{ runner.temp }}/clarity-compiled-${{ matrix.group }}.json" ||
        job.steps.indexOf(upload) <= job.steps.indexOf(record) ||
        job.steps.indexOf(record) <= job.steps.indexOf(onlyStep(job.steps, "Test compiled CLI scope")) ||
        job.steps.indexOf(record) <= job.steps.indexOf(onlyStep(job.steps, fixtureStep))) return false;
  }
  return true;
}

function sameEntries(actual, expected) {
  return actual.length === expected.length && new Set(actual).size === actual.length &&
    expected.every(entry => actual.includes(entry));
}

export function workflowQualification(definition, jobName, selection) {
  const job = definition?.jobs?.[jobName];
  if (!job || !selection) return undefined;
  const needs = [job.needs ?? []].flat();
  if (selection.scopes) {
    const requirements = compiledQualificationJobs(selection);
    if (!requirements || !sameEntries(needs, [compiledJob]) || job.if !== mainFirstAttempt ||
        !validCompiledJob(definition, definition.jobs[compiledJob], selection, requirements)) return undefined;
    return requirements;
  }
  if (!Array.isArray(selection.jobs) || !sameEntries(needs, selection.jobs.map(({ name }) => name))) return undefined;
  if (selection.jobs.length === 0) return selection.reason ? [] : undefined;
  if (job.if !== mainFirstAttempt) return undefined;
  return selection.jobs.every(({ name, steps }) => {
    const prerequisite = definition.jobs[name];
    return prerequisite && !prerequisite.environment && !prerequisite.strategy?.matrix &&
      (prerequisite.name ?? name) === name && prerequisite.if === mainFirstAttempt &&
      prerequisite["continue-on-error"] === undefined && Array.isArray(prerequisite.steps) &&
      steps.every(step => requiredStep(prerequisite.steps, step));
  }) ? selection.jobs : undefined;
}

export function currentRunJob(job, run) {
  return Number.isSafeInteger(job?.id) && job.id > 0 && job.run_id === run.id &&
    job.run_attempt === 1 && job.head_sha === run.head_sha;
}

export function verifiedQualification(jobs, run, requirements, protectedJob) {
  if (!Array.isArray(jobs) || jobs.some(job => !currentRunJob(job, run)) ||
      new Set(jobs.map(job => job.id)).size !== jobs.length ||
      (requirements.some(({ name }) => name.startsWith("Compiled CLI (")) &&
        jobs.some(job => job.name?.startsWith("Compiled CLI (") && !requirements.some(({ name }) => name === job.name)))) {
    return false;
  }
  return (!protectedJob || currentRunJob(protectedJob, run)) && requirements.every(({ name, steps }) =>
    successfulJob(jobs, run, name, steps));
}
