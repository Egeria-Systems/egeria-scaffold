import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { listRepositoryPaths } from "../../scripts/check-semantic-naming.mjs";
import { generatedFixtureContracts } from "../../scripts/verify-generated-skeletons.mjs";

import { isPinnedGitHubActionReference } from "../helpers/github-actions.mjs";
import { exactSemanticVersionPattern } from "../helpers/semantic-version.mjs";

const execFileAsync = promisify(execFile);

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const requireFromBuilderCore = createRequire(
  resolve(repositoryRoot, "packages/builder-core/package.json"),
);
const { parse } = requireFromBuilderCore("yaml");
const compactLabel = (...parts) => parts.join("");
const namedLabel = (prefix, ordinal, separator = " ") =>
  [prefix, separator, ordinal].join("");
const credentialBoundPackageCommandPattern =
  /(?:\b(?:pnpm|npm|yarn)\b[^\n]*(?:\bbuild|\btest)(?=[:\s]|$)|\bopennextjs-cloudflare\b[^\n]*\bbuild\b)/iu;

test("credential-bearing workflow steps forbid package and direct OpenNext builds", () => {
  for (const command of [
    "pnpm run build",
    "npm test",
    "yarn build:cloudflare",
    "opennextjs-cloudflare build --skipNextBuild",
  ]) {
    assert.match(command, credentialBoundPackageCommandPattern);
  }
});

const expectedJobTitles = {
  portfolio: [
    "portfolio environment jobs prepare all targets with independent selected services {}",
  ],
  site: [
    'site environment jobs prepare all targets with independent selected services {"transactionalEmailResend":true,"multilingual":true}',
  ],
  "site-runtime": ["site jobs generation verifies its actual runtime before persisting confirmed state"],
  "app-environment-persistence": ['app environment jobs prepare all targets with independent selected services {"applicationPersistence":true}'],
  "app-environment-persistence-email": ['app environment jobs prepare all targets with independent selected services {"applicationPersistence":true,"transactionalEmailResend":true}'],
};
const allJobGroups = Object.keys(expectedJobTitles);

function assertGeneratedJobsOutputs(required, encodedMatrix, expectedGroups) {
  assert.equal(required, String(expectedGroups.length > 0));
  const matrix = JSON.parse(encodedMatrix);
  assert.deepEqual(Object.keys(matrix), ["include"]);
  assert.deepEqual(matrix.include.map(({ group }) => group), expectedGroups);
  const hostedTitles = Object.values(expectedJobTitles).flat();
  const excludedTitles = [
    ...hostedTitles.flatMap(title => [`prefix ${title}`, `${title} extra`]),
    "portfolio jobs generation verifies its actual runtime before persisting confirmed state",
    "app jobs generation verifies its actual runtime before persisting confirmed state",
    "independent email-only site verifies its actual HTTP sender without jobs or persistence",
    "unknown jobs generation verifies its actual runtime before persisting confirmed state",
    "app environment jobs prepare all targets with independent selected services {}",
    'app environment jobs prepare all targets with independent selected services {"applicationPersistence":false}',
    'site environment jobs prepare all targets with independent selected services {"transactionalEmailResend":true}',
  ];
  for (const row of matrix.include) {
    assert.deepEqual(Object.keys(row).sort(), ["group", "profile", "test-pattern"]);
    assert.equal(row.profile, row.group.split("-", 1)[0]);
    const selector = new RegExp(row["test-pattern"], "u");
    assert.deepEqual(hostedTitles.filter(title => selector.test(title)), expectedJobTitles[row.group]);
    assert.deepEqual(excludedTitles.filter(title => selector.test(title)), []);
  }
}

async function runRepositoryQualityScopeClassifier(input) {
  const executionRoot = await mkdtemp(
    join(tmpdir(), "egeria-quality-scope-execution-"),
  );
  const outputPath = join(executionRoot, "github-output");

  try {
    let executablePath = process.env.PATH ?? "";
    const listingProbe = join(executionRoot, "listed-paths");
    if (input.diffFault) {
      const gitPath = (await execFileAsync("which", ["git"], { encoding: "utf8" })).stdout.trim();
      const wrapperRoot = join(executionRoot, "bin");
      const wrapperPath = join(wrapperRoot, "git");
      await mkdir(wrapperRoot);
      await writeFile(wrapperPath, `#!/bin/bash
if [[ "$1" == diff && "$2" == --quiet && "$DIFF_FAULT" == quiet ]]; then exit 2; fi
if [[ "$1" == diff && "$2" == --name-only ]]; then
  touch "$LISTING_PROBE"
  case "$DIFF_FAULT" in
    listing) exit 2 ;;
    empty) exit 0 ;;
    truncated) printf 'apps/cli/src/unclosed'; exit 0 ;;
    invalid-path) printf 'apps/cli/src/../file\\0'; exit 0 ;;
    empty-record) printf 'apps/cli/src/file\\0\\0'; exit 0 ;;
    invalid-utf8) printf 'apps/cli/src/\\377\\0'; exit 0 ;;
  esac
fi
exec "${gitPath}" "$@"
`);
      await chmod(wrapperPath, 0o755);
      executablePath = `${wrapperRoot}:${executablePath}`;
    }

    await execFileAsync("bash", ["-c", input.scopeRun], {
      cwd: input.repositoryRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: executablePath,
        EVENT_NAME: input.eventName,
        PULL_REQUEST_DRAFT: String(input.draft ?? false),
        DIFF_FAULT: input.diffFault ?? "",
        LISTING_PROBE: listingProbe,
        PULL_REQUEST_BASE_SHA: input.pullRequestBaseSha,
        PULL_REQUEST_HEAD_SHA: input.pullRequestHeadSha,
        PUSH_BASE_SHA: input.pushBaseSha,
        PUSH_HEAD_SHA: input.pushHeadSha,
        GITHUB_OUTPUT: outputPath,
      },
    });

    const entries = (await readFile(outputPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => {
        const separatorIndex = line.indexOf("=");
        assert.ok(separatorIndex > 0);
        return [line.slice(0, separatorIndex), line.slice(separatorIndex + 1)];
      });
    assert.deepEqual(
      entries.map(([name]) => name).toSorted(),
      ["builder-core-required", "cli-contracts-required", "compatibility-proof",
        "documentation-only", "generated-jobs-matrix", "generated-jobs-required", "generated-projects"],
    );
    if (input.diffFault === "quiet") await assert.rejects(access(listingProbe), { code: "ENOENT" });
    else if (input.diffFault) await access(listingProbe);
    const { "generated-jobs-required": required, "generated-jobs-matrix": matrix, ...scope } = Object.fromEntries(entries);
    assertGeneratedJobsOutputs(required, matrix, input.expectedGroups ?? (scope["generated-projects"] === "true" ? allJobGroups : []));
    return scope;
  } finally {
    await rm(executionRoot, { recursive: true, force: true });
  }
}

function enumerateSecretReferences(value, path = "") {
  if (typeof value === "string") {
    return [...value.matchAll(/\$\{\{([\s\S]*?)\}\}/gu)].flatMap(
      ([, expression]) =>
        [...expression.matchAll(/\bsecrets\b/gu)].map(
          (secretContextMatch) => {
            const referenceSuffix = expression.slice(secretContextMatch.index);
            const approvedReference =
              /^secrets\.([A-Za-z_][A-Za-z0-9_]*)\b/u.exec(referenceSuffix);

            return {
              path,
              reference: approvedReference
                ? `secrets.${approvedReference[1]}`
                : "secrets",
            };
          },
        ),
    );
  }

  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => {
      const entryIdentifier =
        entry && typeof entry === "object" && typeof entry.name === "string"
          ? JSON.stringify(entry.name)
          : index;

      return enumerateSecretReferences(
        entry,
        `${path}[${entryIdentifier}]`,
      );
    });
  }

  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) =>
      enumerateSecretReferences(entry, path ? `${path}.${key}` : key),
    );
  }

  return [];
}

function assertWorkflowSecretBoundary(workflow, expectedReferences) {
  assert.deepEqual(enumerateSecretReferences(workflow), expectedReferences);
}

async function readRepositoryFile(relativePath) {
  return readFile(resolve(repositoryRoot, relativePath), "utf8");
}

function listRepositoryMarkdownFiles(repositoryPaths) {
  return repositoryPaths
    .filter((path) => path.endsWith(".md"))
    .map((path) => resolve(repositoryRoot, path));
}

function isInsideRepository(path, root = repositoryRoot) {
  const relativePath = relative(root, path);

  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath)
  );
}

test("generic increment requests preserve the complete delivery lifecycle", async () => {
  const [reviewProtocol, sourcePlan] = await Promise.all([
    readRepositoryFile("docs/governance/review-and-contribution.md"),
    readRepositoryFile(
      "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
    ),
  ]);
  const preparationGate = namedLabel("Gate", "1");
  const planGate = namedLabel("Gate", "2");
  const finalDiffGate = namedLabel("Gate", "3");

  assert.match(reviewProtocol, /^## Increment request routing$/mu);
  const routingSection = reviewProtocol
    .split("## Increment request routing\n", 2)[1]
    .split(`## ${preparationGate}: preparation evidence`, 1)[0];
  assert.ok(routingSection, "increment request routing is missing");
  assert.match(
    routingSection,
    new RegExp(
      `generic[^.]+request[^.]+(?:does not|is not)[^.]+approval[^.]+${escapeRegularExpression(planGate)}[^.]+plan`,
      "iu",
    ),
  );
  assert.match(
    routingSection,
    /generic start request[\s\S]+not approval[\s\S]+later authority gate[\s\S]+commit[\s\S]+push[\s\S]+pull-request/iu,
  );

  const lifecycleHeadings = [
    "## Test-driven implementation",
    "## Ponytail simplification gate",
    "## Independent review",
    "## Final verification and packet",
    `## ${finalDiffGate}: verified-final-diff approval`,
  ];
  const lifecycleHeadingIndexes = lifecycleHeadings.map((heading) =>
    reviewProtocol.indexOf(heading),
  );
  assert.ok(
    lifecycleHeadingIndexes.every((index) => index >= 0),
    "a required lifecycle heading is missing",
  );
  assert.deepEqual(
    lifecycleHeadingIndexes,
    lifecycleHeadingIndexes.toSorted((left, right) => left - right),
    "the Ponytail pass must precede independent review and final approval",
  );

  const ponytailSection = reviewProtocol
    .split("## Ponytail simplification gate\n", 2)[1]
    .split("## Independent review", 1)[0];
  assert.ok(ponytailSection, "Ponytail simplification gate is missing");
  assert.match(ponytailSection, /@ponytail-review/u);
  assert.match(ponytailSection, /exact frozen comparison/iu);
  assert.match(
    ponytailSection,
    /approval of that plan explicitly authorizes[\s\S]+one read-only invocation[\s\S]+each frozen comparison/iu,
  );
  assert.match(
    ponytailSection,
    /evidence, not authority[\s\S]+validat/iu,
  );
  assert.match(
    ponytailSection,
    /separate explicit (?:request|approval)[\s\S]+repair/iu,
  );
  assert.match(
    ponytailSection,
    /candidate changes[\s\S]+rerun[\s\S]+@ponytail-review/iu,
  );
  assert.match(
    ponytailSection,
    /unavailable|fails/iu,
  );
  assert.match(
    ponytailSection,
    /plugin version[\s\S]+comparison[\s\S]+dispositions/iu,
  );

  const independentReviewSection = reviewProtocol
    .split("## Independent review\n", 2)[1]
    .split("## Final verification and packet", 1)[0];
  assert.ok(independentReviewSection, "independent review is missing");
  for (const scope of [
    "Requirements reviewer",
    "Architecture and anti-overengineering reviewer",
    "Test-evidence reviewer",
  ]) {
    assert.match(independentReviewSection, new RegExp(scope, "u"));
  }
  assert.match(
    independentReviewSection,
    /Ponytail[\s\S]+does not replace[\s\S]+three/iu,
  );

  const agentGovernanceSection = sourcePlan
    .split("## 20. AI-agent governance\n", 2)[1]
    .split("## 21. Gradual implementation roadmap", 1)[0];
  assert.ok(agentGovernanceSection, "AI-agent governance is missing");
  const governanceMilestones = [
    "test-driven development",
    "@ponytail-review",
    "independent non-overlapping reviewers",
    "mandatory pause for user approval",
  ].map((milestone) => agentGovernanceSection.indexOf(milestone));
  assert.ok(
    governanceMilestones.every((index) => index >= 0),
    "a required per-increment governance milestone is missing",
  );
  assert.deepEqual(
    governanceMilestones,
    governanceMilestones.toSorted((left, right) => left - right),
    "the source plan must place Ponytail before independent review",
  );
});

test("the root workspace remains private and pins the compatibility-proof toolchain", async () => {
  const manifest = JSON.parse(await readRepositoryFile("package.json"));
  const nvmVersion = await readRepositoryFile(".nvmrc");
  const proofContent = JSON.parse(
    await readRepositoryFile("proofs/nextjs-cloudflare/content/en-CA.json"),
  );

  assert.equal(manifest.name, "@egeria-systems/scaffold");
  assert.equal(manifest.private, true);
  assert.equal(
    manifest.scripts.test
      .split(" && ")
      .includes(
        "pnpm --filter @egeria-systems/nextjs-cloudflare-proof test:unit",
      ),
    true,
  );
  assert.equal(
    manifest.scripts["test:constitution"],
    "node --test tests/constitution/*.test.mjs",
  );
  assert.equal(
    manifest.scripts["test:synthetic-client-journey"],
    "node --test tests/client-journey/*.test.mjs",
  );
  assert.equal(
    manifest.scripts.test
      .split(" && ")
      .filter(command => command === "pnpm run test:synthetic-client-journey").length,
    1,
    "test must invoke the synthetic client journey exactly once",
  );
  assert.equal(
    manifest.scripts["check:semantic-naming"],
    "node scripts/check-semantic-naming.mjs",
  );
  assert.equal(
    manifest.scripts["verify:compatibility-proof"],
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof verify",
  );
  assert.equal("dependencies" in manifest, false);
  assert.deepEqual(Object.keys(manifest.devDependencies ?? {}).sort(), [
    "@changesets/cli",
    "@egeria-systems/standards",
    "@eslint/js",
    "eslint",
    "npm",
  ]);
  assert.equal(manifest.packageManager, "pnpm@11.28.1");
  assert.deepEqual(manifest.engines, {
    node: "22.23.2",
    pnpm: "11.28.1",
  });
  assert.deepEqual(manifest.volta, { node: "22.23.2" });
  assert.equal(nvmVersion, `${manifest.volta.node}\n`);
  assert.equal(
    proofContent.page.facts.find(({ identifier }) => identifier === "node")
      ?.value,
    manifest.volta.node,
  );
});

test("each authored code context names its test runner, command, and evidence boundary", async () => {
  const contracts = [
    {
      path: "AGENTS.md",
      required: [
        /node --test/u,
        /Vitest/u,
        /Playwright/u,
        /createTestHarness\(\)/u,
        /fast-check/u,
        /Workers Vitest/u,
        /test:capability-certification/u,
      ],
    },
    {
      path: "apps/cli/AGENTS.md",
      required: [/node --test/u, /pnpm run test:cli/u, /subprocess/iu],
    },
    {
      path: "packages/builder-core/AGENTS.md",
      required: [
        /node --test/u,
        /pnpm run test:builder-core/u,
        /test:generated-project/u,
        /test:unit.*test:component/su,
        /fast-check/u,
      ],
    },
    {
      path: "packages/standards/AGENTS.md",
      required: [
        /node --test/u,
        /@egeria-systems\/standards run test/u,
        /public Vitest preset/u,
      ],
    },
    {
      path: "packages/observability/AGENTS.md",
      required: [
        /node --test/u,
        /@egeria-systems\/observability run test/u,
        /redaction/u,
        /failure/iu,
      ],
    },
    {
      path: "proofs/nextjs-cloudflare/AGENTS.md",
      required: [
        /test:unit/u,
        /createTestHarness\(\)/u,
        /test:e2e:dev/u,
        /test:e2e:preview/u,
        /product architecture/u,
      ],
    },
    {
      path: "packages/builder-core/templates/common/AGENTS.md.template",
      required: [
        /pnpm run test:unit/u,
        /pnpm run test:component/u,
        /pnpm --dir apps\/web run test:e2e:dev/u,
        /pnpm --dir apps\/web run test:e2e:preview/u,
      ],
    },
    {
      path: "packages/builder-core/templates/common/apps/web/AGENTS.md.template",
      required: [
        /getByRole/u,
        /userEvent/u,
        /cleanup/u,
        /jsdom/u,
        /broad snapshots/u,
        /WCAG conformance/u,
        /Workers Vitest/u,
      ],
    },
  ];

  for (const contract of contracts) {
    const source = await readFile(resolve(repositoryRoot, contract.path), "utf8");
    for (const requirement of contract.required) {
      assert.match(source, requirement, contract.path);
    }
  }
});

const withVerificationGit = command => `sh packages/builder-core/templates/common/application-environments/apps/web/scripts/prepare-ci-git.sh ${command}`;

function assertAuditUpload(job, name, condition = "always()") {
  const uploads = job.steps.filter(step => step.id === "audit_upload");
  assert.equal(uploads.length, 1);
  const [upload] = uploads;
  assert.equal(upload.uses, "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a");
  assert.equal(upload.if, condition);
  assert.equal(upload["continue-on-error"], true);
  assert.deepEqual(upload.with, {
    name: name + "-attempt-${{ github.run_attempt }}",
    path: "generated-visual-artifacts/dependency-audit/",
    "if-no-files-found": "warn",
    "include-hidden-files": false,
    "retention-days": 7,
  });
  const warning = job.steps[job.steps.indexOf(upload) + 1];
  assert.equal(warning.if, "always() && steps.audit_upload.outcome == 'failure'");
  assert.equal(warning["continue-on-error"], undefined);
  assert.equal(warning.run, 'echo "::warning::Dependency audit evidence upload failed."');
}

function workflowCommands(job) {
  return job.steps
    .flatMap(({ run }) => (typeof run === "string" ? [run] : []))
    .join("\n");
}

function assertQualityMatrixSummary(job, identifier, matrixJob) {
  assert.equal(job.name, identifier);
  assert.equal(job["timeout-minutes"], 2);
  assert.equal(Object.hasOwn(job, "continue-on-error"), false, identifier);
  assert.equal(Object.hasOwn(job, "strategy"), false, identifier);
  assert.equal(job.steps.length, 1);
  const [step] = job.steps;
  assert.deepEqual(Object.keys(step).sort(), ["env", "name", "run", "shell"]);
  assert.equal(step.shell, "bash");
  assert.deepEqual(step.env, {
    SCOPE_RESULT: "${{ needs.scope.result }}",
    GENERATED_REQUIRED: "${{ needs.scope.outputs.generated-projects }}",
    MATRIX_RESULT: "${{ needs." + matrixJob + ".result }}",
  });
}

function assertConsolidatedRepositoryQualityWorkflow(source, workflow) {
  const expectedJobIdentifiers = [
    "scope",
    "builder-and-packages",
    "cli-lifecycle-cases",
    "cli-lifecycle",
    "generated-project-fixtures",
    "generated-projects",
    "generated-determinism-fixtures",
    "generated-fixtures",
    "generated-jobs-profiles",
    "generated-jobs",
    "app-transition-visuals",
    "compatibility-proof",
    "dependency-review",
  ];
  const generatedPaths = [
    ".github/workflows/repository-quality.yml",
    ".gitattributes",
    ".npmrc",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "apps/cli/**",
    "packages/builder-core/**",
    "packages/observability/**",
    "packages/standards/**",
    "fixtures/generated/**",
    "scripts/verify-generated-skeletons.mjs",
    "scripts/select-generated-jobs.mjs",
    "scripts/verify-app-transition-visuals.mjs",
    "scripts/lib/isolated-process.mjs",
    "scripts/lib/dependency-audit.mjs",
    "tests/generated-fixtures/**",
    "tests/helpers/installed-fixture-ancestor.mjs",
    "tests/helpers/synthetic-app-transition-admission.mjs",
    ":(exclude,top,glob)packages/builder-core/tests/*.test.mjs",
  ];
  const compatibilityPaths = [
    ".github/workflows/repository-quality.yml",
    ".npmrc",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "packages/standards/**",
    "proofs/nextjs-cloudflare/**",
  ];

  assert.equal(workflow.name, "Repository quality");
  assert.deepEqual(workflow.on, {
    pull_request: { types: ["opened", "synchronize", "reopened", "ready_for_review"] },
    push: { branches: ["main"] },
  });
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.concurrency, {
    group: "repository-quality-${{ github.ref }}",
    "cancel-in-progress": true,
  });
  assert.deepEqual(Object.keys(workflow.jobs), expectedJobIdentifiers);
  const readyPullRequest = "github.event_name == 'pull_request' && !github.event.pull_request.draft";
  const ordinaryQualityEvent = "github.event_name == 'push' || (" + readyPullRequest + ")";
  const generatedScope = "needs.scope.outputs.generated-projects == 'true'";
  const generatedQualityEvent = "(" + ordinaryQualityEvent + ") && " + generatedScope;
  const summaryCondition = "${{ always() && (" + ordinaryQualityEvent + ") }}";
  const expectedScheduling = {
    scope: {},
    "builder-and-packages": { condition: summaryCondition, needs: ["scope"] },
    "cli-lifecycle-cases": { condition: generatedQualityEvent, needs: ["scope"] },
    "cli-lifecycle": { condition: summaryCondition, needs: ["scope", "cli-lifecycle-cases"] },
    "generated-project-fixtures": { condition: generatedQualityEvent, needs: ["scope"] },
    "generated-projects": { condition: summaryCondition, needs: ["scope", "generated-project-fixtures"] },
    "generated-determinism-fixtures": { condition: generatedQualityEvent, needs: ["scope"] },
    "generated-fixtures": { condition: summaryCondition, needs: ["scope", "generated-determinism-fixtures"] },
    "generated-jobs-profiles": {
      condition: "(" + ordinaryQualityEvent + ") && needs.scope.outputs.generated-jobs-required == 'true'",
      needs: ["scope"],
    },
    "generated-jobs": {
      condition: "${{ always() && (" + ordinaryQualityEvent + ") }}",
      needs: ["scope", "generated-jobs-profiles"],
    },
    "app-transition-visuals": { condition: generatedScope, needs: ["scope"] },
    "compatibility-proof": {
      condition: "(" + ordinaryQualityEvent + ") && needs.scope.outputs.compatibility-proof == 'true'",
      needs: ["scope"],
    },
    "dependency-review": { condition: readyPullRequest },
  };
  for (const [identifier, { condition, needs }] of Object.entries(expectedScheduling)) {
    assert.equal(workflow.jobs[identifier].if, condition, identifier);
    assert.deepEqual(workflow.jobs[identifier].needs, needs, identifier);
  }
  for (const identifier of ["builder-and-packages", "cli-lifecycle-cases"]) {
    const job = workflow.jobs[identifier];
    assert.equal(job["timeout-minutes"], identifier === "builder-and-packages" ? 180 : 45);
    for (const property of ["continue-on-error", "concurrency"]) {
      assert.equal(Object.hasOwn(job, property), false, identifier);
    }
    const buildIndex = job.steps.findIndex(({ name }) => name === "Build builder and packages");
    assert.ok(buildIndex >= 0, identifier);
    for (const [index, step] of job.steps.entries()) {
      let condition = identifier === "builder-and-packages" && index >= buildIndex
        ? "needs.scope.outputs.documentation-only != 'true'"
        : undefined;
      if (step.name === "Test builder core") condition = "needs.scope.outputs.builder-core-required != 'false'";
      if (step.name === "Test CLI contracts") condition = "needs.scope.outputs.cli-contracts-required != 'false'";
      assert.equal(step.if, condition, step.name);
      assert.equal(Object.hasOwn(step, "continue-on-error"), false, identifier);
    }
  }
  assert.doesNotMatch(
    source,
    /\bpaths(?:-ignore)?:|\bsecrets\b|id-token:\s*write|environment:|pull_request_target|workflow_run/iu,
  );

  const scopeJob = workflow.jobs.scope;
  const scopeStep = scopeJob.steps.find(({ id }) => id === "classify");
  const scopeRun = scopeStep?.run ?? "";
  assert.deepEqual(scopeJob.outputs, {
    "generated-projects": "${{ steps.classify.outputs.generated-projects }}",
    "generated-jobs-required": "${{ steps.classify.outputs.generated-jobs-required }}",
    "generated-jobs-matrix": "${{ steps.classify.outputs.generated-jobs-matrix }}",
    "compatibility-proof": "${{ steps.classify.outputs.compatibility-proof }}",
    "documentation-only": "${{ steps.classify.outputs.documentation-only }}",
    "builder-core-required": "${{ steps.classify.outputs.builder-core-required }}",
    "cli-contracts-required": "${{ steps.classify.outputs.cli-contracts-required }}",
  });
  assert.deepEqual(scopeStep?.env, {
    EVENT_NAME: "${{ github.event_name }}",
    PULL_REQUEST_DRAFT: "${{ github.event.pull_request.draft }}",
    PULL_REQUEST_BASE_SHA: "${{ github.event.pull_request.base.sha }}",
    PULL_REQUEST_HEAD_SHA: "${{ github.event.pull_request.head.sha }}",
    PUSH_BASE_SHA: "${{ github.event.before }}",
    PUSH_HEAD_SHA: "${{ github.sha }}",
  });
  assert.doesNotMatch(scopeRun, /\$\{\{/u);
  assert.match(scopeRun, /\^\[0-9a-f\]\{40\}\$/u);
  assert.match(scopeRun, /0000000000000000000000000000000000000000/u);
  assert.match(scopeRun, /git cat-file -e "\$\{BASE_SHA\}\^\{commit\}"/u);
  assert.match(scopeRun, /git cat-file -e "\$\{HEAD_SHA\}\^\{commit\}"/u);
  assert.match(
    scopeRun,
    /git diff --quiet --no-renames "\$BASE_SHA" "\$HEAD_SHA" -- "\$\{generated_paths\[@\]\}"/u,
  );
  assert.match(
    scopeRun,
    /git diff --quiet --no-renames "\$BASE_SHA" "\$HEAD_SHA" -- "\$\{compatibility_paths\[@\]\}"/u,
  );
  assert.match(
    scopeRun,
    /set -euo pipefail\s+generated_projects="true"\s+compatibility_proof="true"/u,
  );
  assert.match(
    scopeRun,
    /case "\$generated_status" in[\s\S]+0\)[\s\S]+generated_projects="false"[\s\S]+1\)[\s\S]+generated_projects="true"[\s\S]+\*\)[\s\S]+scope_error="true"/u,
  );
  assert.match(
    scopeRun,
    /case "\$compatibility_status" in[\s\S]+0\)[\s\S]+compatibility_proof="false"[\s\S]+1\)[\s\S]+compatibility_proof="true"[\s\S]+\*\)[\s\S]+scope_error="true"/u,
  );
  assert.match(
    scopeRun,
    /if \[\[ "\$scope_error" == "true" \]\]; then[\s\S]+generated_projects="true"[\s\S]+compatibility_proof="true"/u,
  );
  assert.match(
    scopeRun,
    /printf 'generated-projects=%s\\n' "\$generated_projects" >> "\$GITHUB_OUTPUT"/u,
  );
  assert.match(
    scopeRun,
    /printf 'compatibility-proof=%s\\n' "\$compatibility_proof" >> "\$GITHUB_OUTPUT"/u,
  );
  for (const [name, expectedPaths] of [
    ["generated_paths", generatedPaths],
    ["compatibility_paths", compatibilityPaths],
  ]) {
    const arrayBody = new RegExp(
      `(?:^|\\n)\\s*${name}=\\(\\n([\\s\\S]*?)\\n\\s*\\)`,
      "u",
    ).exec(scopeRun)?.[1];
    assert.equal(typeof arrayBody, "string", name);
    assert.deepEqual(
      arrayBody
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line.trim())),
      expectedPaths,
      name,
    );
  }

  assert.deepEqual(workflow.jobs["generated-project-fixtures"].container, {
    image:
      "mcr.microsoft.com/playwright:v1.62.1-noble@sha256:dcc5531e97840b9b5e794f2814476b21571c5124a3fca2267d73041f56e7580e",
    options: "--shm-size=1g",
  });
  assert.deepEqual(workflow.jobs["app-transition-visuals"].container,
    workflow.jobs["generated-project-fixtures"].container);
  assert.equal(workflow.jobs["app-transition-visuals"].env.EGERIA_VISUAL_IMAGE,
    workflow.jobs["app-transition-visuals"].container.image);
  assert.equal(workflow.jobs["app-transition-visuals"].steps.filter(
    ({ run }) => run === withVerificationGit("pnpm run verify:app-transition-visuals")).length, 1);
  assert.equal(workflow.jobs["app-transition-visuals"].steps.find(
    ({ run }) => run === withVerificationGit("pnpm run verify:app-transition-visuals")).if,
    "github.event_name != 'pull_request' || !github.event.pull_request.draft");
  assert.equal(workflow.jobs["app-transition-visuals"].steps.find(
    ({ run }) => run === withVerificationGit("pnpm run verify:app-transition-visuals -- --candidates")).if,
    "github.event_name == 'pull_request' && github.event.pull_request.draft");
  assert.equal(workflow.jobs["app-transition-visuals"].steps.find(
    ({ uses }) => uses?.startsWith("actions/checkout@")).with.ref,
    "${{ github.event.pull_request.head.sha || github.sha }}");
  assert.doesNotMatch(workflowCommands(workflow.jobs["app-transition-visuals"]),
    /--promote|--update-snapshots/u);

  const commandsByJob = Object.fromEntries(
    Object.entries(workflow.jobs).map(([identifier, job]) => [
      identifier,
      workflowCommands(job),
    ]),
  );
  const cliTestCommand = "node --test apps/cli/tests/cli.test.mjs";
  const mainCliStep = workflow.jobs["builder-and-packages"].steps.find(
    ({ name }) => name === "Test CLI contracts",
  );
  assert.equal(mainCliStep?.run, cliTestCommand);
  assert.deepEqual(mainCliStep.env, { EGERIA_CLI_TEST_SCOPE: "contracts" });
  const lifecycle = workflow.jobs["cli-lifecycle-cases"];
  assert.equal(lifecycle.name, "CLI lifecycle (${{ matrix.group }})");
  assert.deepEqual(lifecycle.strategy, {
    "fail-fast": false,
    "max-parallel": 4,
    matrix: { group: ["contact", "analytics-public-profiles", "foundation-optionals",
      "analytics-app-and-install-order", "app-transitions", "booking-and-multilingual"] },
  });
  assert.deepEqual(lifecycle.steps.filter(({ run }) => run).map(({ run }) => run), [
    "pnpm install --frozen-lockfile",
    "pnpm run build:builder",
    cliTestCommand,
  ]);
  assert.deepEqual(lifecycle.steps.find(({ run }) => run === cliTestCommand).env, {
    EGERIA_CLI_TEST_SCOPE: "${{ matrix.group }}",
  });
  assertQualityMatrixSummary(workflow.jobs["cli-lifecycle"], "cli-lifecycle", "cli-lifecycle-cases");
  assert.deepEqual(workflow.jobs["builder-and-packages"].steps.filter(({ run }) => run).map(({ run }) => run), [
    "pnpm install --frozen-lockfile",
    "pnpm run test:constitution",
    "pnpm run check:semantic-naming",
    "pnpm run test:package-boundaries",
    "pnpm run build:builder",
    "node --test packages/builder-core/tests/*.test.mjs",
    cliTestCommand,
    "pnpm run test:packages",
    "node --test tests/capability-certification/*.test.mjs",
    "node scripts/check-capability-certification.mjs",
    "pnpm run lint:builder",
    "pnpm run typecheck:builder",
    "pnpm run check:package-release dependency-update origin/main || pnpm run check:package-release pull-request origin/main || pnpm exec changeset status --since origin/main",
  ]);
  const generatedJobsCommand = withVerificationGit('node --test --test-name-pattern="$GENERATED_JOBS_TEST_PATTERN" packages/builder-core/tests/background-job-generation.integration.mjs');
  const generatedJobs = workflow.jobs["generated-jobs-profiles"];
  assert.equal(generatedJobs.name, "Generated jobs (${{ matrix.group }})");
  assert.deepEqual(generatedJobs.strategy, {
    "fail-fast": false,
    "max-parallel": 5,
    matrix: "${{ fromJSON(needs.scope.outputs.generated-jobs-matrix) }}",
  });
  assert.deepEqual(generatedJobs.steps.find(({ run }) => run === generatedJobsCommand)?.env, {
    GENERATED_JOBS_TEST_PATTERN: "${{ matrix.test-pattern }}",
  });
  const jobsUpload = generatedJobs.steps.find(({ name }) => name === "Upload generated jobs failure reports");
  assert.ok(generatedJobs.steps.indexOf(jobsUpload) > generatedJobs.steps.findIndex(({ run }) => run === generatedJobsCommand));
  assert.deepEqual(jobsUpload, {
    name: "Upload generated jobs failure reports",
    if: "failure()",
    uses: "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a",
    with: {
      name: "generated-jobs-${{ matrix.group }}-failure-reports-attempt-${{ github.run_attempt }}",
      path: "generated-visual-artifacts/application-environment-${{ matrix.profile }}-*/failure.json\ngenerated-visual-artifacts/application-environment-${{ matrix.profile }}-*/preview-diagnostics.json\n",
      "if-no-files-found": "ignore", "include-hidden-files": false, "retention-days": 7,
    },
  });
  const aggregate = workflow.jobs["generated-jobs"];
  assert.deepEqual(Object.keys(aggregate).sort(), ["if", "name", "needs", "runs-on", "steps", "timeout-minutes"]);
  assert.equal(aggregate.name, "generated-jobs");
  assert.equal(aggregate["timeout-minutes"], 2);
  assert.equal(aggregate.steps.length, 1);
  assert.deepEqual(Object.keys(aggregate.steps[0]).sort(), ["env", "name", "run", "shell"]);
  assert.equal(aggregate.steps[0].shell, "bash");
  assert.equal(typeof aggregate.steps[0].run, "string");
  assert.deepEqual(aggregate.steps[0].env, {
    SCOPE_RESULT: "${{ needs.scope.result }}",
    GENERATED_REQUIRED: "${{ needs.scope.outputs.generated-jobs-required }}",
    PROFILE_RESULT: "${{ needs.generated-jobs-profiles.result }}",
  });
  const retainedFixtureCommand = withVerificationGit('node scripts/verify-generated-skeletons.mjs --visual --shard="$EGERIA_GENERATED_FIXTURE_SHARD"');
  const completeFixtureCommand = withVerificationGit("pnpm run test:generated-fixtures");
  const determinismCommand = withVerificationGit('node --test --test-reporter=spec --test-name-pattern="^(compiled project generation matches every committed fixture identifier|generated app enforces the installed released provider boundaries)$" tests/generated-fixtures/determinism.test.mjs');
  const generatedCommands = {
    "generated-project-fixtures": ["pnpm run build:builder", retainedFixtureCommand],
    "generated-determinism-fixtures": ["pnpm run build:builder", completeFixtureCommand, determinismCommand],
    "generated-jobs-profiles": ["pnpm --filter @egeria-systems/builder-core run build", generatedJobsCommand],
  };
  for (const [identifier, commands] of Object.entries(generatedCommands)) {
    const job = workflow.jobs[identifier];
    assert.deepEqual(job.container, workflow.jobs["generated-project-fixtures"].container, identifier);
    assert.equal(job["timeout-minutes"], identifier === "generated-project-fixtures" ? 90 : identifier === "generated-determinism-fixtures" ? 75 : 45);
    for (const property of ["continue-on-error", "concurrency"]) {
      assert.equal(Object.hasOwn(job, property), false, identifier);
    }
    if (identifier !== "generated-jobs-profiles") {
      assert.deepEqual(job.strategy, {
        "fail-fast": false,
        "max-parallel": 4,
        matrix: { shard: [1, 2, 3, 4] },
      }, identifier);
      assert.deepEqual(job.env, { EGERIA_GENERATED_FIXTURE_SHARD: "${{ matrix.shard }}/4" }, identifier);
    }
    const checkout = job.steps.find(({ uses }) => uses?.startsWith("actions/checkout@"));
    assert.deepEqual(checkout.with, { "persist-credentials": false }, identifier);
    const auditUpload = job.steps.findIndex(step => step.id === "audit_upload");
    const runSteps = job.steps.filter((step, index) => step.run && (auditUpload < 0 || index !== auditUpload + 1));
    if (identifier === "generated-determinism-fixtures") {
      const diagnosticStep = runSteps[0];
      assert.ok(diagnosticStep);
      assert.equal(job.steps.filter(({ id }) => id === "git_prerequisite").length, 1);
      const { run: diagnosticCommand, ...diagnosticSettings } = diagnosticStep;
      assert.deepEqual(diagnosticSettings, {
        name: "Record native Git prerequisite outcomes",
        id: "git_prerequisite",
        "continue-on-error": true,
        "timeout-minutes": 2,
      });
      assert.equal(typeof diagnosticCommand, "string");
      const diagnosticCommandLines = diagnosticCommand.trimEnd().split("\n");
      assert.equal(diagnosticCommandLines[0], "node --input-type=module <<'NODE'");
      assert.equal(diagnosticCommandLines.at(-1), "NODE");
      assert.equal(diagnosticCommandLines.filter(line => line === "NODE").length, 1);
      const setupIndex = job.steps.findIndex(({ uses }) => uses?.startsWith("pnpm/setup@"));
      assert.ok(setupIndex >= 0 && setupIndex < job.steps.indexOf(diagnosticStep));
    }
    const verificationSteps = identifier === "generated-determinism-fixtures" ? runSteps.slice(1) : runSteps;
    assert.deepEqual(verificationSteps.map(({ run }) => run), [
      "pnpm install --frozen-lockfile", ...commands,
    ], identifier);
    for (const step of verificationSteps) {
      const condition = step.run === completeFixtureCommand ? "matrix.shard == 1"
        : step.run === determinismCommand ? "matrix.shard != 1" : undefined;
      assert.equal(step.if, condition, step.name);
      assert.equal(Object.hasOwn(step, "continue-on-error"), false, identifier);
    }
    const artifactUploads = job.steps.filter(step => step.uses?.startsWith("actions/upload-artifact@") && step.id !== "audit_upload");
    if (identifier === "generated-determinism-fixtures") {
      assert.equal(artifactUploads.length, 1);
      assert.deepEqual(artifactUploads[0], {
        name: "Retain native Git prerequisite evidence",
        if: "always() && steps.git_prerequisite.outputs.directory != ''",
        "continue-on-error": true,
        uses: "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a",
        with: {
          name: "generated-fixtures-git-prerequisite-${{ matrix.shard }}-attempt-${{ github.run_attempt }}",
          path: [
            "${{ steps.git_prerequisite.outputs.directory }}/context.json",
            "${{ steps.git_prerequisite.outputs.directory }}/inherited.stdout",
            "${{ steps.git_prerequisite.outputs.directory }}/inherited.stderr",
            "${{ steps.git_prerequisite.outputs.directory }}/inherited.process.json",
            "${{ steps.git_prerequisite.outputs.directory }}/exact-root.stdout",
            "${{ steps.git_prerequisite.outputs.directory }}/exact-root.stderr",
            "${{ steps.git_prerequisite.outputs.directory }}/exact-root.process.json",
            "${{ steps.git_prerequisite.outputs.directory }}/summary.json",
            "",
          ].join("\n"),
          "if-no-files-found": "error",
          "include-hidden-files": false,
          "retention-days": 7,
        },
      });
      assert.ok(job.steps.indexOf(artifactUploads[0]) > job.steps.indexOf(verificationSteps.at(-1)));
    }
    for (const command of commands.slice(1)) {
      const owners = Object.entries(workflow.jobs).flatMap(([owner, candidate]) =>
        candidate.steps.filter(({ run }) => run === command).map(() => owner));
      assert.deepEqual(owners, [identifier]);
    }
  }
  assertQualityMatrixSummary(workflow.jobs["generated-projects"], "generated-projects", "generated-project-fixtures");
  assertQualityMatrixSummary(workflow.jobs["generated-fixtures"], "generated-fixtures", "generated-determinism-fixtures");
  const generatedProjectSteps = workflow.jobs["generated-project-fixtures"].steps;
  const visualVerificationIndex = generatedProjectSteps.findIndex(
    ({ run }) => run === retainedFixtureCommand,
  );
  const visualArtifactUploadIndex = generatedProjectSteps.findIndex(
    ({ name }) => name === "Upload generated visual failure artifacts",
  );
  assert.ok(visualArtifactUploadIndex > visualVerificationIndex);
  assert.deepEqual(generatedProjectSteps[visualArtifactUploadIndex], {
    name: "Upload generated visual failure artifacts",
    if: "failure()",
    uses: "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a",
    with: {
      name: "generated-visual-failure-artifacts-${{ matrix.shard }}-attempt-${{ github.run_attempt }}",
      path: "generated-visual-artifacts/",
      "if-no-files-found": "ignore",
      "include-hidden-files": false,
      "retention-days": 7,
    },
  });
  for (const [identifier, commands, name, condition] of [
    ["generated-project-fixtures", [retainedFixtureCommand], "generated-dependency-audits-${{ matrix.shard }}"],
    ["generated-determinism-fixtures", [completeFixtureCommand, determinismCommand],
      "installed-dependency-audits-${{ matrix.shard }}", "always() && matrix.shard == 3"],
    ["app-transition-visuals", [withVerificationGit("pnpm run verify:app-transition-visuals"),
      withVerificationGit("pnpm run verify:app-transition-visuals -- --candidates")], "app-transition-dependency-audits"],
  ]) {
    const job = workflow.jobs[identifier];
    assertAuditUpload(job, name, condition);
    const uploadIndex = job.steps.findIndex(step => step.id === "audit_upload");
    for (const command of commands) {
      const verification = job.steps.find(step => step.run === command);
      assert.equal(verification.env?.EGERIA_REPORT_DEPENDENCY_AUDIT, "true");
      assert.equal(verification["continue-on-error"], undefined);
      assert.ok(job.steps.indexOf(verification) < uploadIndex);
    }
  }
  for (const job of Object.values(workflow.jobs)) {
    assert.equal(job["continue-on-error"], undefined);
    for (const step of job.steps) {
      assert.doesNotMatch(step.run ?? "", /\b(?:pnpm|npm|yarn)\b[^\n]*\baudit\b(?! signatures)/u);
    }
  }
  for (const command of [
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run lint",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run typecheck",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run test:unit",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run build",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof exec opennextjs-cloudflare build --skipNextBuild",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run cf-typegen:check",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run test:integration:cloudflare",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof exec playwright install --with-deps chromium",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run test:e2e:dev",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run test:e2e:preview",
  ]) {
    assert.match(
      commandsByJob["compatibility-proof"],
      new RegExp(escapeRegularExpression(command), "u"),
    );
  }
  assert.doesNotMatch(
    Object.values(commandsByJob).join("\n"),
    /\bdeploy\b|\bpublish\b|npm publish|wrangler deploy/iu,
  );

  const jobsWithCheckout = [
    "scope",
    "builder-and-packages",
    "cli-lifecycle-cases",
    "generated-project-fixtures",
    "generated-determinism-fixtures",
    "generated-jobs-profiles",
    "app-transition-visuals",
    "compatibility-proof",
  ];
  const jobsWithToolchain = [
    "builder-and-packages",
    "cli-lifecycle-cases",
    "generated-project-fixtures",
    "generated-determinism-fixtures",
    "generated-jobs-profiles",
    "app-transition-visuals",
    "compatibility-proof",
  ];
  for (const [identifier, job] of Object.entries(workflow.jobs)) {
    assert.equal(job["runs-on"], "ubuntu-24.04", identifier);
    assert.equal(typeof job["timeout-minutes"], "number", identifier);
    const maximumMinutes = identifier === "builder-and-packages" ? 180 : identifier === "generated-project-fixtures" ? 90 : identifier === "generated-determinism-fixtures" ? 75 : 45;
    assert.ok(job["timeout-minutes"] > 0 && job["timeout-minutes"] <= maximumMinutes);
  }
  for (const identifier of jobsWithCheckout) {
    const checkout = workflow.jobs[identifier].steps.find(({ uses }) =>
      uses?.startsWith("actions/checkout@"),
    );
    assert.equal(
      isPinnedGitHubActionReference(checkout?.uses, "actions/checkout"),
      true,
      identifier,
    );
    assert.equal(checkout?.with?.["persist-credentials"], false, identifier);
  }
  for (const identifier of ["scope", "builder-and-packages", "cli-lifecycle-cases"]) {
    const checkout = workflow.jobs[identifier].steps.find(({ uses }) =>
      uses?.startsWith("actions/checkout@"),
    );
    assert.equal(checkout?.with?.["fetch-depth"], 0, identifier);
  }
  for (const identifier of jobsWithToolchain) {
    const setup = workflow.jobs[identifier].steps.find(({ uses }) =>
      uses?.startsWith("pnpm/setup@"),
    );
    assert.equal(
      isPinnedGitHubActionReference(setup?.uses, "pnpm/setup"),
      true,
      identifier,
    );
    assert.deepEqual(setup?.with, {
      version: "11.28.1",
      runtime: "node@22.23.2",
      cache: false,
      install: false,
    });
    const steps = workflow.jobs[identifier].steps;
    assert.ok(steps.indexOf(setup) < steps.findIndex(
      ({ run }) => run === "pnpm install --frozen-lockfile",
    ), identifier);
    assert.ok(
      workflow.jobs[identifier].steps.some(
        ({ run }) => run === "pnpm install --frozen-lockfile",
      ),
      identifier,
    );
  }

  const dependencySteps = workflow.jobs["dependency-review"].steps;
  assert.equal(dependencySteps.length, 2);
  const [dependencyReview, warning] = dependencySteps;
  assert.equal(dependencyReview.uses, "actions/dependency-review-action@a1d282b36b6f3519aa1f3fc636f609c47dddb294");
  assert.equal(dependencyReview.id, "review");
  assert.equal(dependencyReview.if, undefined);
  assert.equal(dependencyReview["continue-on-error"], true);
  assert.ok(dependencyReview["timeout-minutes"] < workflow.jobs["dependency-review"]["timeout-minutes"]);
  assert.deepEqual(dependencyReview.with, {
    "warn-only": true,
    "fail-on-scopes": "runtime, development",
  });
  assert.equal(warning.if, "always() && steps.review.outcome == 'failure'");
  assert.match(warning.run, /::warning::.*incomplete/iu);
  assert.match(warning.run, /GITHUB_STEP_SUMMARY/u);
}

test("Dependabot groups weekly GitHub Actions version updates", async () => {
  const configuration = parse(
    await readRepositoryFile(".github/dependabot.yml"),
  );
  const actionUpdates = configuration.updates.filter(
    (update) => update["package-ecosystem"] === "github-actions",
  );

  assert.equal(actionUpdates.length, 1);
  assert.equal(actionUpdates[0].directory, "/");
  assert.deepEqual(actionUpdates[0].schedule, { interval: "weekly" });
  assert.deepEqual(actionUpdates[0].groups, {
    "action-updates": {
      "applies-to": "version-updates",
      patterns: ["*"],
    },
  });
});

test("ordinary repository CI exposes stable fail-safe quality jobs", async () => {
  for (const path of [
    ".github/workflows/generated-project-quality.yml",
    ".github/workflows/compatibility-proof-quality.yml",
  ]) {
    await assert.rejects(access(resolve(repositoryRoot, path)), undefined, path);
  }

  const source = await readRepositoryFile(
    ".github/workflows/repository-quality.yml",
  );
  const workflow = parse(source);
  assertConsolidatedRepositoryQualityWorkflow(source, workflow);

  const negativeCases = [
    {
      name: "dependency review hides a fatal error behind the tolerated conclusion",
      mutateWorkflow(candidate) { candidate.jobs["dependency-review"].steps[1].if = "steps.review.conclusion == 'failure'"; },
    },
    {
      name: "new blocking vulnerability audit in verification",
      mutateWorkflow(candidate) { candidate.jobs["compatibility-proof"].steps.push({ run: "pnpm audit" }); },
    },
    {
      name: "unsafe event interpolation",
      mutateWorkflow(candidate) {
        candidate.jobs.scope.steps.find(({ id }) => id === "classify").run +=
          "\necho ${{ github.event.before }}";
      },
    },
    {
      name: "secret context",
      mutateSource: (candidateSource) => candidateSource.replace(
        "permissions:\n  contents: read",
        "env:\n  TOKEN: ${{ secrets.UNSAFE }}\n\npermissions:\n  contents: read",
      ),
    },
    {
      name: "write token",
      mutateSource: (candidateSource) => candidateSource.replace(
        "permissions:\n  contents: read",
        "permissions:\n  contents: read\n  id-token: write",
      ),
    },
    {
      name: "workflow path filter",
      mutateWorkflow(candidate) {
        candidate.on.pull_request = { paths: ["docs/**"] };
      },
    },
    {
      name: "reusable toolchain cache",
      mutateWorkflow(candidate) {
        candidate.jobs["builder-and-packages"].steps.find(({ uses }) =>
          uses?.startsWith("pnpm/setup@"),
        ).with.cache = true;
      },
    },
    {
      name: "draft builder policy work",
      mutateWorkflow(candidate) { delete candidate.jobs["builder-and-packages"].if; },
    },
    {
      name: "draft dependency review",
      mutateWorkflow(candidate) { candidate.jobs["dependency-review"].if = "github.event_name == 'pull_request'"; },
    },
    {
      name: "restricted builder policy lane",
      mutateWorkflow(candidate) {
        candidate.jobs["builder-and-packages"].if =
          "github.actor != 'dependabot[bot]'";
      },
    },
    {
      name: "dependent builder policy lane",
      mutateWorkflow(candidate) {
        candidate.jobs["builder-and-packages"].needs = ["generated-determinism-fixtures"];
      },
    },
    {
      name: "incomplete non-jobs selector",
      mutateWorkflow(candidate) {
        candidate.jobs["builder-and-packages"].steps.find(
          ({ name }) => name === "Test CLI contracts",
        ).run = "node --test --test-name-pattern='^parser' apps/cli/tests/*.test.mjs";
      },
    },
    {
      name: "scope skip omits a repository policy check",
      mutateWorkflow(candidate) {
        candidate.jobs["builder-and-packages"].steps.find(
          ({ name }) => name === "Test repository constitution",
        ).if = "needs.scope.outputs.documentation-only != 'true'";
      },
    },
    {
      name: "disabled fail-safe default",
      mutateWorkflow(candidate) {
        const scopeStep = candidate.jobs.scope.steps.find(
          ({ id }) => id === "classify",
        );
        scopeStep.run = scopeStep.run.replace(
          'generated_projects="true"',
          'generated_projects="false"',
        );
      },
    },
    {
      name: "write authority",
      mutateWorkflow(candidate) {
        candidate.permissions.contents = "write";
      },
    },
    {
      name: "removed generated verification",
      mutateWorkflow(candidate) {
        candidate.jobs["generated-project-fixtures"].steps = candidate.jobs[
          "generated-project-fixtures"
        ].steps.filter(
          ({ run }) => !run?.includes("node scripts/verify-generated-skeletons.mjs"),
        );
      },
    },
  ];
  negativeCases.push(
    {
      name: "omitted lifecycle group",
      mutateWorkflow(candidate) { candidate.jobs["cli-lifecycle-cases"].strategy.matrix.group.pop(); },
    },
    {
      name: "overlapping lifecycle selectors",
      mutateWorkflow(candidate) {
        const groups = candidate.jobs["cli-lifecycle-cases"].strategy.matrix.group;
        groups[1] = groups[0];
      },
    },
    ...["unknown", "analytics"].map((scope) => ({
      name: `incorrect CLI contract scope ${scope}`,
      mutateWorkflow(candidate) {
        candidate.jobs["builder-and-packages"].steps.find(
          ({ name }) => name === "Test CLI contracts",
        ).env.EGERIA_CLI_TEST_SCOPE = scope;
      },
    })),
  );
  for (const identifier of ["cli-lifecycle-cases", "generated-project-fixtures", "generated-determinism-fixtures", "generated-jobs-profiles"]) {
    for (const [property, value] of [["needs", ["builder-and-packages"]], ["if", "false"],
      ["continue-on-error", true], ["concurrency", "shared-verification"]]) {
      negativeCases.push({
        name: `${identifier} unsafe ${property}`,
        mutateWorkflow(candidate) { candidate.jobs[identifier][property] = value; },
      });
    }
    for (const step of workflow.jobs[identifier].steps.filter(({ run }) => run)) {
      negativeCases.push({
        name: `${identifier} missing ${step.name}`,
        mutateWorkflow(candidate) {
          candidate.jobs[identifier].steps = candidate.jobs[identifier].steps.filter(
            ({ name }) => name !== step.name,
          );
        },
      });
      const forbiddenProperties = [
        ["if", "false"],
        ["continue-on-error", !step["continue-on-error"]],
      ];
      for (const [property, value] of forbiddenProperties) {
        negativeCases.push({
          name: `${identifier} ${property} on ${step.name}`,
          mutateWorkflow(candidate) {
            candidate.jobs[identifier].steps.find(({ name }) => name === step.name)[property] = value;
          },
        });
      }
    }
    negativeCases.push({
      name: `${identifier} missing setup`,
      mutateWorkflow(candidate) {
        candidate.jobs[identifier].steps = candidate.jobs[identifier].steps.filter(
          ({ uses }) => !uses?.startsWith("pnpm/setup@"),
        );
      },
    });
  }
  for (const identifier of ["cli-lifecycle-cases"]) {
    negativeCases.push({
      name: `${identifier} cancels sibling verification`,
      mutateWorkflow(candidate) { candidate.jobs[identifier].strategy["fail-fast"] = true; },
    }, {
      name: `${identifier} shallow retained-fixture history`,
      mutateWorkflow(candidate) {
        candidate.jobs[identifier].steps.find(
          ({ uses }) => uses?.startsWith("actions/checkout@"),
        ).with["fetch-depth"] = 1;
      },
    });
  }
  for (const identifier of ["generated-project-fixtures", "generated-determinism-fixtures"]) {
    negativeCases.push(
      {
        name: `${identifier} duplicate shard`,
        mutateWorkflow(candidate) { candidate.jobs[identifier].strategy.matrix.shard[3] = 1; },
      },
      {
        name: `${identifier} incorrect shard count`,
        mutateWorkflow(candidate) { candidate.jobs[identifier].env.EGERIA_GENERATED_FIXTURE_SHARD = "${{ matrix.shard }}/3"; },
      },
    );
  }
  for (const identifier of ["generated-project-fixtures", "generated-determinism-fixtures", "generated-jobs-profiles"]) {
    negativeCases.push({
      name: `${identifier} duplicate verification`,
      mutateWorkflow(candidate) {
        const steps = candidate.jobs[identifier].steps;
        steps.push(structuredClone(steps.findLast(step => step.run?.startsWith(withVerificationGit("")))));
      },
    });
  }
  for (const identifier of ["generated-determinism-fixtures", "generated-jobs-profiles"]) {
    for (const [property, value] of [["image", "untrusted:latest"], ["options", "--shm-size=64m"]]) {
      negativeCases.push({
        name: `${identifier} wrong ${property}`,
        mutateWorkflow(candidate) { candidate.jobs[identifier].container[property] = value; },
      });
    }
    negativeCases.push({
      name: `${identifier} wrong command owner`,
      mutateWorkflow(candidate) {
        const steps = candidate.jobs[identifier].steps;
        const command = steps.findLast(step => step.run?.startsWith(withVerificationGit("")));
        steps.splice(steps.indexOf(command), 1);
        candidate.jobs["generated-project-fixtures"].steps.push(command);
      },
    });
  }
  negativeCases.push(
    {
      name: "duplicate native Git diagnostic command",
      mutateWorkflow(candidate) {
        const steps = candidate.jobs["generated-determinism-fixtures"].steps;
        steps.push(structuredClone(steps.find(({ id }) => id === "git_prerequisite")));
      },
    },
    {
      name: "native Git diagnostic replaced by a shell command",
      mutateWorkflow(candidate) {
        candidate.jobs["generated-determinism-fixtures"].steps.find(({ id }) => id === "git_prerequisite").run = "echo diagnostic";
      },
    },
    {
      name: "shell command after the native Git diagnostic",
      mutateWorkflow(candidate) {
        candidate.jobs["generated-determinism-fixtures"].steps.find(({ id }) => id === "git_prerequisite").run += "echo unexpected\n";
      },
    },
    {
      name: "native Git diagnostic before pinned setup",
      mutateWorkflow(candidate) {
        const steps = candidate.jobs["generated-determinism-fixtures"].steps;
        const diagnosticIndex = steps.findIndex(({ id }) => id === "git_prerequisite");
        const setupIndex = steps.findIndex(({ uses }) => uses?.startsWith("pnpm/setup@"));
        [steps[diagnosticIndex], steps[setupIndex]] = [steps[setupIndex], steps[diagnosticIndex]];
      },
    },
    {
      name: "native Git diagnostic exception on another verification job",
      mutateWorkflow(candidate) {
        candidate.jobs["generated-jobs"].steps.push(structuredClone(
          candidate.jobs["generated-determinism-fixtures"].steps.find(({ id }) => id === "git_prerequisite"),
        ));
      },
    },
    {
      name: "duplicate native Git diagnostic uploader",
      mutateWorkflow(candidate) {
        const steps = candidate.jobs["generated-determinism-fixtures"].steps;
        steps.push(structuredClone(steps.find(({ with: settings }) => settings?.name === "generated-fixtures-git-prerequisite-${{ matrix.shard }}-attempt-${{ github.run_attempt }}")));
      },
    },
  );
  for (const [identifier, artifactName] of [
    ["generated-project-fixtures", "generated-dependency-audits-${{ matrix.shard }}-attempt-${{ github.run_attempt }}"],
    ["generated-project-fixtures", "generated-visual-failure-artifacts-${{ matrix.shard }}-attempt-${{ github.run_attempt }}"],
    ["generated-determinism-fixtures", "generated-fixtures-git-prerequisite-${{ matrix.shard }}-attempt-${{ github.run_attempt }}"],
  ]) {
    const findArtifact = (candidate) => candidate.jobs[identifier].steps.find(
      ({ with: settings }) => settings?.name === artifactName,
    );
    negativeCases.push({
      name: `${artifactName} moved to another runner`,
      mutateWorkflow(candidate) {
        const artifact = findArtifact(candidate);
        const destination = identifier === "generated-determinism-fixtures" ? "generated-jobs" : "generated-determinism-fixtures";
        candidate.jobs[destination].steps.push(artifact);
        candidate.jobs[identifier].steps = candidate.jobs[identifier].steps.filter(
          (step) => step !== artifact,
        );
      },
    });
    negativeCases.push({
      name: `${artifactName} wrong upload condition`,
      mutateWorkflow(candidate) { findArtifact(candidate).if = "success()"; },
    });
    for (const [property, value] of [["path", "wrong/"], ["retention-days", 90], ["include-hidden-files", true]]) {
      negativeCases.push({
        name: `${artifactName} wrong ${property}`,
        mutateWorkflow(candidate) { findArtifact(candidate).with[property] = value; },
      });
    }
  }
  const findJobsUpload = candidate => candidate.jobs["generated-jobs-profiles"].steps.find(({ name }) => name === "Upload generated jobs failure reports");
  for (const [name, mutate] of [
    ["static matrix", job => { job.strategy.matrix = { include: [] }; }],
    ["wrong matrix output", job => { job.strategy.matrix = "${{ fromJSON(needs.scope.outputs.generated-projects) }}"; }],
    ["broad gate", job => { job.if = job.if.replace("generated-jobs-required", "generated-projects"); }],
    ["cancelled siblings", job => { job.strategy["fail-fast"] = true; }],
    ["unbounded parallelism", job => { delete job.strategy["max-parallel"]; }],
    ["unfiltered command", job => { job.steps.find(({ name }) => name === "Verify fresh jobs runtime generation").run = "pnpm run test:generated-jobs"; }],
    ["missing upload", job => { job.steps.pop(); }],
  ]) negativeCases.push({ name: `generated jobs ${name}`, mutateWorkflow(candidate) { mutate(candidate.jobs["generated-jobs-profiles"]); } });
  for (const [property, value] of [["name", "shared-jobs-report"], ["path", "generated-visual-artifacts/"], ["retention-days", 90], ["include-hidden-files", true]]) {
    negativeCases.push({ name: `generated jobs unsafe artifact ${property}`, mutateWorkflow(candidate) { findJobsUpload(candidate).with[property] = value; } });
  }
  negativeCases.push({ name: "generated jobs non-failure upload", mutateWorkflow(candidate) { findJobsUpload(candidate).if = "success()"; } });
  for (const [property, value] of [["name", "renamed-check"], ["if", "success()"], ["if", "${{ always() }}"], ["needs", ["scope"]], ["continue-on-error", true]]) {
    negativeCases.push({ name: `generated jobs aggregate unsafe ${property}`, mutateWorkflow(candidate) { candidate.jobs["generated-jobs"][property] = value; } });
  }
  for (const { name, mutateSource, mutateWorkflow } of negativeCases) {
    const candidate = structuredClone(workflow);
    mutateWorkflow?.(candidate);
    const candidateSource = mutateSource?.(source) ?? source;
    assert.throws(
      () => assertConsolidatedRepositoryQualityWorkflow(candidateSource, candidate),
      { name: "AssertionError" },
      name,
    );
  }

  const builderSteps = workflow.jobs["builder-and-packages"].steps;
  const buildIndex = builderSteps.findIndex(
    ({ run }) => run === "pnpm run build:builder",
  );
  const packageTestIndex = builderSteps.findIndex(
    ({ run }) => run === "pnpm run test:packages",
  );
  assert.ok(buildIndex >= 0 && buildIndex < packageTestIndex);
  const cliTestIndex = builderSteps.findIndex(
    ({ name }) => name === "Test CLI contracts",
  );
  assert.ok(buildIndex < cliTestIndex && cliTestIndex < packageTestIndex);
  assert.deepEqual(builderSteps.slice(cliTestIndex + 1).map(({ name }) => name), [
    "Test public packages",
    "Test capability certification contracts",
    "Check capability admission",
    "Lint builder and packages",
    "Typecheck builder and packages",
    "Check release intent",
  ]);
  assert.equal(
    builderSteps.find(({ name }) => name === "Check release intent")?.run,
    "pnpm run check:package-release dependency-update origin/main || pnpm run check:package-release pull-request origin/main || pnpm exec changeset status --since origin/main",
  );

  const rootManifest = JSON.parse(await readRepositoryFile("package.json"));
  const cliManifest = JSON.parse(await readRepositoryFile("apps/cli/package.json"));
  assert.equal(rootManifest.scripts["test:cli"],
    "pnpm --filter @egeria-systems/cli run build && pnpm --filter @egeria-systems/cli run test");
  assert.equal(cliManifest.scripts.test, "node --test tests/*.test.mjs");
  assert.equal(
    rootManifest.scripts["verify:generated-visuals"],
    "node scripts/verify-generated-skeletons.mjs --visual",
  );
  const coreManifest = JSON.parse(await readRepositoryFile("packages/builder-core/package.json"));
  assert.equal(rootManifest.scripts["test:generated-jobs"],
    "pnpm --filter @egeria-systems/builder-core run build && pnpm --filter @egeria-systems/builder-core run test:generated-jobs");
  assert.equal(coreManifest.scripts["test:generated-jobs"],
    "node --test tests/background-job-generation.integration.mjs");

  const bookingWorkflow = await readFile(
    resolve(repositoryRoot, ".github/workflows/booking-calendly-certification.yml"),
    "utf8",
  );
  assert.match(bookingWorkflow, /run test:unit[\s\S]+run test:component[\s\S]+Deploy closed Worker/u);
});

test("generated jobs aggregate rejects incomplete selected verification", async () => {
  const workflow = parse(await readRepositoryFile(".github/workflows/repository-quality.yml"));
  const aggregate = workflow.jobs["generated-jobs"];
  assert.equal(aggregate.steps.length, 1);
  const command = aggregate.steps[0].run;
  for (const scope of ["success", "failure", "cancelled", "skipped", "", "unknown"]) {
    for (const required of ["true", "false", "", "unknown"]) {
      for (const profiles of ["success", "failure", "cancelled", "skipped", "", "unknown"]) {
        const input = `${scope}:${required}:${profiles}`;
        const expectedSuccess = ["success:true:success", "success:false:skipped"].includes(input);
        let exitCode = 0;
        try {
          await execFileAsync("bash", ["-c", command], {
            cwd: repositoryRoot, timeout: 3000, maxBuffer: 16 * 1024,
            env: { PATH: process.env.PATH, SCOPE_RESULT: scope, GENERATED_REQUIRED: required, PROFILE_RESULT: profiles },
          });
        } catch (error) {
          assert.equal(error.killed, false, input);
          assert.equal(typeof error.code, "number", input);
          exitCode = error.code;
        }
        assert.equal(exitCode === 0, expectedSuccess, input);
      }
    }
  }
});


test("quality summaries refuse incomplete selected matrices", async () => {
  const workflow = parse(await readRepositoryFile(".github/workflows/repository-quality.yml"));
  for (const identifier of ["cli-lifecycle", "generated-projects", "generated-fixtures"]) {
    const job = workflow.jobs[identifier];
    assert.equal(job.steps.length, 1, identifier);
    const { run } = job.steps[0];
    for (const [scope, required, matrix, expected] of [
      ["success", "true", "success", 0],
      ["success", "false", "skipped", 0],
      ["success", "true", "skipped", 1],
      ["success", "true", "failure", 1],
      ["success", "true", "cancelled", 1],
      ["success", "true", "", 1],
      ["success", "false", "success", 1],
      ["success", "", "skipped", 1],
      ["failure", "false", "skipped", 1],
      ["cancelled", "true", "success", 1],
    ]) {
      const input = [identifier, scope, required, matrix].join(" / ");
      let status = 0;
      try {
        await execFileAsync("bash", ["-c", run], {
          cwd: repositoryRoot,
          timeout: 3000,
          maxBuffer: 16 * 1024,
          env: { PATH: process.env.PATH, SCOPE_RESULT: scope, GENERATED_REQUIRED: required, MATRIX_RESULT: matrix },
        });
      } catch (error) {
        assert.equal(error.killed, false, input);
        assert.equal(typeof error.code, "number", input);
        status = error.code;
      }
      assert.equal(status, expected, input);
    }
  }
});

test("repository quality scope classification executes fail-safe Git behavior", async (context) => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "egeria-quality-scope-"));
  context.after(async () => {
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  const git = async (...arguments_) =>
    execFileAsync("git", arguments_, {
      cwd: fixtureRoot,
      encoding: "utf8",
    });
  await git("init", "--quiet");
  await git("config", "user.name", "Repository quality contract");
  await git("config", "user.email", "quality-contract@example.invalid");
  await git("config", "commit.gpgsign", "false");

  const commitFile = async (relativePath, content, message) => {
    const absolutePath = resolve(fixtureRoot, relativePath);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content, "utf8");
    await git("add", "--", relativePath);
    await git("commit", "--quiet", "-m", message);
    return (await git("rev-parse", "HEAD")).stdout.trim();
  };

  const baseRevision = await commitFile("README.md", "base\n", "base");
  const documentationRevision = await commitFile(
    "docs/note.md",
    "unrelated\n",
    "documentation",
  );
  const generatedRevision = await commitFile(
    "apps/cli/scoped.txt",
    "generated\n",
    "generated",
  );
  const proofRevision = await commitFile(
    "proofs/nextjs-cloudflare/scoped.txt",
    "proof\n",
    "proof",
  );
  const manualWorkflowRevision = await commitFile(
    ".github/workflows/package-release.yml",
    "name: package release\n",
    "manual workflow",
  );
  const repositoryQualityWorkflowRevision = await commitFile(
    ".github/workflows/repository-quality.yml",
    "name: repository quality\n",
    "repository quality workflow",
  );

  const workflowSource = await readRepositoryFile(
    ".github/workflows/repository-quality.yml",
  );
  const workflow = parse(workflowSource);
  const scopeRun = workflow.jobs.scope.steps.find(
    ({ id }) => id === "classify",
  )?.run;
  assert.equal(typeof scopeRun, "string");

  const bothEnabled = {
    "generated-projects": "true",
    "compatibility-proof": "true",
  };
  const withoutGeneratedScope = { "generated-projects": "false", "compatibility-proof": "false" };
  const clarityScript = "scripts/clarity-staging.mjs";
  const coreTest = "packages/builder-core/tests/contracts.test.mjs";
  const movedCoreTest = "packages/builder-core/tests/verification.test.mjs";
  const cliTest = "apps/cli/tests/cli.test.mjs";
  const clarityScope = { "builder-core-required": "false", "cli-contracts-required": "false" };
  const coreOnlyScope = { "cli-contracts-required": "false" };
  const readyOverridesByPath = new Map([
    [clarityScript, clarityScope],
    ["docs/governance/shared-test-deployment.md", clarityScope],
    [coreTest, coreOnlyScope],
    [movedCoreTest, coreOnlyScope],
    [cliTest, { "builder-core-required": "false" }],
  ]);
  const scenarios = [
    {
      name: "unchanged revision",
      pushBaseSha: baseRevision,
      pushHeadSha: baseRevision,
      expected: {
        "generated-projects": "false",
        "compatibility-proof": "false",
      },
    },
    {
      name: "unrelated documentation",
      pushBaseSha: baseRevision,
      pushHeadSha: documentationRevision,
      expected: {
        "generated-projects": "false",
        "compatibility-proof": "false",
      },
    },
    {
      name: "generated-only change",
      pushBaseSha: documentationRevision,
      pushHeadSha: generatedRevision,
      expected: {
        "generated-projects": "true",
        "compatibility-proof": "false",
      },
    },
    {
      name: "proof-only change",
      pushBaseSha: generatedRevision,
      pushHeadSha: proofRevision,
      expected: {
        "generated-projects": "false",
        "compatibility-proof": "true",
      },
    },
    {
      name: "manual workflow change",
      pushBaseSha: proofRevision,
      pushHeadSha: manualWorkflowRevision,
      expected: {
        "generated-projects": "false",
        "compatibility-proof": "false",
      },
    },
    {
      name: "repository quality workflow change",
      pushBaseSha: manualWorkflowRevision,
      pushHeadSha: repositoryQualityWorkflowRevision,
      expected: bothEnabled,
    },
    {
      name: "malformed revision",
      pushBaseSha: "not-a-revision",
      pushHeadSha: baseRevision,
      expected: bothEnabled,
    },
    {
      name: "malformed head revision",
      pushBaseSha: baseRevision,
      pushHeadSha: "not-a-revision",
      expected: bothEnabled,
    },
    {
      name: "missing revision",
      pushBaseSha: "",
      pushHeadSha: baseRevision,
      expected: bothEnabled,
    },
    {
      name: "zero revision",
      pushBaseSha: "0".repeat(40),
      pushHeadSha: baseRevision,
      expected: bothEnabled,
    },
    {
      name: "unresolvable revision",
      pushBaseSha: "f".repeat(40),
      pushHeadSha: baseRevision,
      expected: bothEnabled,
    },
    {
      name: "unsupported event",
      eventName: "workflow_dispatch",
      pushBaseSha: baseRevision,
      pushHeadSha: documentationRevision,
      expected: bothEnabled,
    },
    {
      name: "Git diff error",
      pushBaseSha: baseRevision,
      pushHeadSha: documentationRevision,
      diffFault: "quiet",
      expected: bothEnabled,
    },
  ];


  const appGroups = allJobGroups.filter(group => group.startsWith("app-"));
  const emailGroups = ["site", "site-runtime", "app-environment-persistence-email"];
  const templates = "packages/builder-core/templates";
  const fileScenarios = [
    ["UNRELATED.md", "true", "false", "false"],
    ["docs/architecture/enforcement-map.md", "false", "false", "false"],
    ["docs/governance/shared-test-deployment.md", "false", "false", "false"],
    ["docs/implementation-evidence/receipt.md", "false", "false", "false"],
    [clarityScript, "false", "false", "false"],
    ["scripts/clarity-staging.mjs.bak", "false", "false", "false"],
    ["scripts/clarity-tag-destination-diagnostic.mjs/child", "false", "false", "false"],
    [coreTest, "false", "false", "false"],
    ["packages/builder-core/tests/contracts.test.mjs\n", "false", "true", "false"],
    ["packages/builder-core/tests/.hidden.test.mjs", "false", "false", "false"],
    [movedCoreTest, "false", "false", "false"],
    ["packages/builder-core/tests/verification.integration.mjs", "false", "true", "false"],
    ["packages/builder-core/tests/fixtures/runtime.test.mjs", "false", "true", "false"],
    [cliTest, "false", "true", "false", []],
    ["apps/cli/src/commands/example.mjs", "false", "true", "false", []],
    ["tests/helpers/installed-fixture-ancestor.mjs", "false", "true", "false", []],
    ["tests/helpers/synthetic-app-transition-admission.mjs", "false", "true", "false", []],
    ["tests/generated-fixtures/example.mjs", "false", "true", "false", []],
    ["fixtures/generated/portfolio/README.md", "false", "true", "false", []],
    ["pnpm-lock.yaml", "false", "true", "true"],
    ["scripts/select-generated-jobs.mjs", "false", "true", "false"],
    ["scripts/verify-app-transition-visuals.mjs", "false", "true", "false"],
    ["packages/builder-core/lockfiles/example.yaml", "false", "true", "false"],
    ...[
      ["portfolio/example.ts", ["portfolio"]],
      ["site/example.ts", ["site", "site-runtime", ...appGroups]],
      ["multilingual/nested/unusual\\nfile name.ts", ["site"]],
      ["transactional-email-resend/example.ts", emailGroups],
      ["application-persistence/example.ts", appGroups],
      ["analytics/example.ts", []],
      ["booking-calendly/example.ts", []],
      ["contact-form-web3forms/example.ts", []],
      ["common/example.ts", allJobGroups],
      ["app-foundation/example.ts", allJobGroups],
      ["background-job-delivery/example.ts", allJobGroups],
      ["new-family/example.ts", allJobGroups],
      ["analytics/application-environments/apps/web/src/integrations/analytics/analytics-content.ts", allJobGroups],
      ["multilingual/apps/web/src/i18n/locale.ts", allJobGroups],
    ].map(([source, groups]) => [`${templates}/${source}`, "false", "true", "false", groups]),
  ];
  let cliTestComparison;
  let previousRevision = repositoryQualityWorkflowRevision;
  for (const [path, documentationOnly, generatedProjects, compatibilityProof, expectedGroups] of fileScenarios) {
    const revision = await commitFile(path, "fixture\n", path);
    if (path === cliTest) cliTestComparison = [previousRevision, revision];
    scenarios.push({
      name: path,
      expectedGroups,
      readyOverrides: readyOverridesByPath.get(path),
      pushBaseSha: previousRevision,
      pushHeadSha: revision,
      expected: {
        "documentation-only": documentationOnly,
        "generated-projects": generatedProjects,
        "compatibility-proof": compatibilityProof,
      },
    });
    previousRevision = revision;
  }
  scenarios.push({
    name: "documentation mixed with a lockfile change",
    pushBaseSha: repositoryQualityWorkflowRevision,
    pushHeadSha: previousRevision,
    expected: bothEnabled,
  });
  scenarios.push({
    name: "resolved object is not a commit",
    pushBaseSha: (await git("rev-parse", "HEAD:README.md")).stdout.trim(),
    pushHeadSha: previousRevision,
    expected: bothEnabled,
  });

  const sourcePath = "packages/builder-core/src/verification.mjs";
  await mkdir(dirname(resolve(fixtureRoot, sourcePath)), { recursive: true });
  for (const [from, to] of [[movedCoreTest, sourcePath], [sourcePath, movedCoreTest]]) {
    await git("mv", from, to);
    await git("commit", "--quiet", "-m", "move verification file across the scope boundary");
    const revision = (await git("rev-parse", "HEAD")).stdout.trim();
    scenarios.push({
      name: `rename ${from} to ${to}`,
      pushBaseSha: previousRevision,
      pushHeadSha: revision,
      expected: { "generated-projects": "true", "compatibility-proof": "false" },
    });
    previousRevision = revision;
  }

  const clarityModified = await commitFile(clarityScript, "changed\n", "modify Clarity script");
  scenarios.push({
    name: "modified Clarity script", pushBaseSha: previousRevision, pushHeadSha: clarityModified,
    expected: withoutGeneratedScope, readyOverrides: clarityScope,
  });
  const mixedClarityHead = await commitFile("packages/builder-core/src/quality-case.mjs", "core\n", "mix Clarity and core");
  scenarios.push({
    name: "Clarity script and core source", pushBaseSha: previousRevision, pushHeadSha: mixedClarityHead,
    expected: { "generated-projects": "true", "compatibility-proof": "false" },
  });
  await git("rm", "--", clarityScript);
  await git("commit", "--quiet", "-m", "delete Clarity script");
  previousRevision = (await git("rev-parse", "HEAD")).stdout.trim();
  scenarios.push({
    name: "deleted Clarity script", pushBaseSha: mixedClarityHead, pushHeadSha: previousRevision,
    expected: withoutGeneratedScope, readyOverrides: clarityScope,
  });

  const portfolioFile = `${templates}/portfolio/moved.ts`;
  const emailFile = `${templates}/transactional-email-resend/moved.ts`;
  const mixedBase = previousRevision;
  const portfolioHead = await commitFile(portfolioFile, "move this file", "add portfolio template");
  const mixedHead = await commitFile(`${templates}/transactional-email-resend/second.ts`, "email", "add email template");
  const generatedOnly = { "generated-projects": "true", "compatibility-proof": "false" };
  scenarios.push({
    name: "union of portfolio and email changes", pushBaseSha: mixedBase, pushHeadSha: mixedHead,
    expectedGroups: ["portfolio", ...emailGroups], expected: generatedOnly,
  });
  await git("mv", portfolioFile, emailFile);
  await git("commit", "--quiet", "-m", "move template between jobs families");
  const moveHead = (await git("rev-parse", "HEAD")).stdout.trim();
  scenarios.push({
    name: "both sides of a template move", pushBaseSha: mixedHead, pushHeadSha: moveHead,
    expectedGroups: ["portfolio", ...emailGroups], expected: generatedOnly,
  });
  await git("rm", "--", emailFile);
  await git("commit", "--quiet", "-m", "delete email template");
  scenarios.push({
    name: "deleted template", pushBaseSha: moveHead, pushHeadSha: (await git("rev-parse", "HEAD")).stdout.trim(),
    expectedGroups: emailGroups, expected: generatedOnly,
  });

  // Install the actual classifier at execution time, outside the compared commits.
  const selector = "scripts/select-generated-jobs.mjs";
  for (const path of [selector, "packages/builder-core/tests/helpers/generated-jobs-cases.mjs",
    "packages/builder-core/scripts/content-validation-modules.mjs"]) {
    await mkdir(dirname(join(fixtureRoot, path)), { recursive: true });
    await copyFile(join(repositoryRoot, path), join(fixtureRoot, path));
  }
  const classify = (eventName, base, head, options = {}) => runRepositoryQualityScopeClassifier({
    scopeRun, repositoryRoot: fixtureRoot, eventName,
    pullRequestBaseSha: eventName === "pull_request" ? base : "not-used",
    pullRequestHeadSha: eventName === "pull_request" ? head : "not-used",
    pushBaseSha: eventName === "push" ? base : "not-used",
    pushHeadSha: eventName === "push" ? head : "not-used",
    ...options,
  });
  const expectedScope = (scope, readyOverrides = {}) => ({
    "documentation-only": "false",
    "builder-core-required": scope["documentation-only"] === "true" ? "false" : "true",
    "cli-contracts-required": scope["documentation-only"] === "true" ? "false" : "true",
    ...scope,
    ...readyOverrides,
  });
  for (const scenario of scenarios) {
    const events = scenario.eventName ? [scenario.eventName] : ["pull_request", "push"];
    for (const event of events) {
      const actual = await classify(event, scenario.pushBaseSha, scenario.pushHeadSha, {
        diffFault: scenario.diffFault,
        expectedGroups: event === "pull_request" ? scenario.expectedGroups : undefined,
      });
      const documentationOnly = ["unchanged revision", "unrelated documentation"].includes(scenario.name) ? "true" : "false";
      assert.deepEqual(actual, expectedScope({ "documentation-only": documentationOnly, ...scenario.expected },
        event === "pull_request" ? scenario.readyOverrides : undefined), `${event}: ${scenario.name}`);
    }
  }

  assert.deepEqual(await classify("pull_request", ...cliTestComparison, { draft: true, expectedGroups: [] }),
    expectedScope(generatedOnly), "draft CLI test diff retains the existing classification");
  for (const diffFault of ["listing", "empty", "truncated", "invalid-path", "empty-record", "invalid-utf8"]) {
    assert.deepEqual(await classify("pull_request", mixedBase, portfolioHead, { diffFault, expectedGroups: allJobGroups }),
      expectedScope(diffFault === "empty" ? generatedOnly : bothEnabled), diffFault);
  }
  await rename(join(fixtureRoot, selector), join(fixtureRoot, "disabled-selector.mjs"));
  assert.deepEqual(await classify("pull_request", mixedBase, portfolioHead, { draft: true, expectedGroups: [] }),
    expectedScope(generatedOnly), "draft retains app-transition scope without loading the jobs selector");
  assert.deepEqual(await classify("pull_request", baseRevision, documentationRevision, { expectedGroups: [] }),
    expectedScope({ "documentation-only": "true", ...withoutGeneratedScope }));
  await assert.rejects(classify("pull_request", mixedBase, portfolioHead),
    error => error.code === 1 && error.stderr.includes("select-generated-jobs.mjs"));
});

test("the workspace declares the approved proof root and install policy", async () => {
  const workspace = await readRepositoryFile("pnpm-workspace.yaml");

  assert.equal(
    workspace,
    "packages:\n  - \"apps/*\"\n  - \"packages/*\"\n  - \"proofs/*\"\n\npmOnFail: error\n\nminimumReleaseAge: 1440\n\noverrides:\n  \"semver@>=6.0.0 <6.3.2\": \"6.3.2\"\n  \"semver@>=7.0.0 <7.8.6\": \"7.8.6\"\n  \"eslint@9.39.5>cross-spawn\": \"7.1.1\"\n  \"eslint@10.8.0>cross-spawn\": \"7.1.1\"\n  \"eslint@10.9.0>cross-spawn\": \"7.1.1\"\n  \"@opennextjs/cloudflare@1.20.20>glob\": \"14.0.6\"\n  \"minimatch@>=7.0.0 <11.0.25\": \"11.0.25\"\n  \"miniflare@5.20261006.0-alpha>ws\": \"8.23.0\"\n  \"terser@>=5.0.0 <5.51.3\": \"5.51.3\"\n  \"vite@>=8.2.0 <8.2.6\": 8.2.6\n  \"launch-editor@2.14.1\": 2.14.2\n  \"vite@8.2.6>rolldown\": 1.2.19\n  \"vite@8.2.6>postcss\": 8.5.26\n  \"@next/eslint-plugin-next@16.5.2>fast-glob\": \"-\"\n  \"next@>=16.2.0 <16.5.2\": 16.5.2\n  \"brace-expansion@>=1.0.0 <1.1.21\": 1.1.21\n  \"brace-expansion@>=2.0.0 <2.1.7\": 2.1.7\n  \"brace-expansion@>=5.0.0 <5.0.12\": 5.0.12\n  \"js-yaml@>=4.0.0 <4.3.2\": 4.3.2\n  \"miniflare>undici\": 7.30.4\n  \"qs@\": 6.16.1\n  \"body-parser@\": 2.4.0\n  \"undici@\": 6.29.2\n  \"sharp@>=0.35.0 <0.35.5\": 0.35.5\n  \"source-map-js@>=1.0.0 <1.2.2\": 1.2.2\n  \"proxy-addr@>=2.0.0 <2.0.8\": 2.0.8\n\n  \"shell-quote@>=1.8.4 <1.11.0\": 1.11.0\n\nallowBuilds:\n  \"@parcel/watcher\": true\n  \"@swc/core\": true\n  esbuild: true\n  unrs-resolver: true\n  workerd: true\n\npatchedDependencies:\n  \"glob@14.0.6\": \"packages/builder-core/templates/common/dependency-security/patches/glob-unbundled-entries.patch\"\n  \"@next/eslint-plugin-next@16.5.2\": \"packages/builder-core/templates/common/literal-lint-roots/patches/next-eslint-plugin-next.patch\"\n",
  );
});

test("the compatibility proof has a private non-app workspace boundary", async () => {
  const [
    proofManifestSource,
    previewConfiguration,
    proofInstructions,
    nextConfiguration,
  ] = await Promise.all([
      readRepositoryFile("proofs/nextjs-cloudflare/package.json"),
      readRepositoryFile(
        "proofs/nextjs-cloudflare/playwright.preview.config.ts",
      ),
      readRepositoryFile("proofs/nextjs-cloudflare/AGENTS.md"),
      readRepositoryFile("proofs/nextjs-cloudflare/next.config.ts"),
    ]);
  const proofManifest = JSON.parse(proofManifestSource);

  assert.equal(
    proofManifest.name,
    "@egeria-systems/nextjs-cloudflare-proof",
  );
  assert.equal(proofManifest.private, true);
  assert.equal(
    proofManifest.scripts["build:cloudflare"],
    "opennextjs-cloudflare build",
  );
  assert.equal(
    proofManifest.scripts.preview,
    "opennextjs-cloudflare build && opennextjs-cloudflare preview -- --ip 127.0.0.1 --port 3101",
  );
  assert.equal(proofManifest.scripts.deploy, "opennextjs-cloudflare deploy");
  const verificationCommands = proofManifest.scripts.verify.split(" && ");
  const nextBuildIndex = verificationCommands.indexOf("pnpm run build");
  const openNextBuildIndex = verificationCommands.indexOf(
    "pnpm exec opennextjs-cloudflare build --skipNextBuild",
  );
  assert.ok(nextBuildIndex >= 0 && openNextBuildIndex === nextBuildIndex + 1);
  assert.equal(verificationCommands.includes("pnpm run build:cloudflare"), false);
  assert.match(
    previewConfiguration,
    /pnpm exec opennextjs-cloudflare preview -- --ip 127\.0\.0\.1 --port 3101/u,
  );
  assert.doesNotMatch(previewConfiguration, /pnpm run preview/u);
  assert.match(proofInstructions, /already prepared `.open-next` output/iu);
  assert.match(proofInstructions, /--skipNextBuild/u);
  assert.match(nextConfiguration, /output: "standalone"/u);
  assert.match(
    nextConfiguration,
    /outputFileTracingRoot: fileURLToPath\(new URL\("\.\.\/\.\.\/", import\.meta\.url\)\)/u,
  );
  await assert.rejects(readRepositoryFile("apps/web/package.json"));
  await assert.rejects(readRepositoryFile("apps/compatibility/package.json"));
  await assert.rejects(
    readRepositoryFile("packages/project-schema/package.json"),
  );
});

test("the compatibility record preserves its required evidence boundaries", async () => {
  const compatibility = await readRepositoryFile(
    "docs/compatibility/nextjs-cloudflare.md",
  );
  const compatibilityPhase = compactLabel("P", "0", ".", "2");

  for (const heading of [
    "Status and evidence date",
    "Accepted evidence snapshot",
    "What each check proves",
    "Runtime distinctions",
    "Known limitations",
    "Accessibility evidence and claim boundary",
    "Deployment boundary",
    "Revalidation triggers",
  ]) {
    assert.match(compatibility, new RegExp(`^## ${heading}$`, "m"));
  }

  assert.match(
    compatibility,
    new RegExp(
      `${escapeRegularExpression(compatibilityPhase)} combination is accepted after verified-final-diff approval`,
      "i",
    ),
  );
  assert.match(compatibility, /non-production Cloudflare Worker/i);
  assert.match(compatibility, /Node `22\.23\.2` revalidation is local-only/i);
  assert.match(
    compatibility,
    /deployed evidence remains on Node `22\.23\.0`/i,
  );
  assert.match(compatibility, /do(?:es)? not establish WCAG conformance/i);
});

test("exact semantic versions reject zero-padded numeric prereleases", () => {
  assert.doesNotMatch("1.2.3-01", exactSemanticVersionPattern);
  assert.match("1.2.3-alpha.1", exactSemanticVersionPattern);
  assert.match("1.2.3-01alpha", exactSemanticVersionPattern);
});

test("the compatibility proof manifests use exact semantic versions", async () => {
  const [rootSource, proofSource] = await Promise.all([
    readRepositoryFile("package.json"),
    readRepositoryFile("proofs/nextjs-cloudflare/package.json"),
  ]);
  const rootManifest = JSON.parse(rootSource);
  const proofManifest = JSON.parse(proofSource);

  assert.equal(
    proofManifest.dependencies.react,
    proofManifest.dependencies["react-dom"],
  );
  const executableVersions = [
    ["Node.js", rootManifest.engines.node],
    ["pnpm", rootManifest.engines.pnpm],
    ["Next.js", proofManifest.dependencies.next],
    ["React / React DOM", proofManifest.dependencies.react],
    [
      "OpenNext Cloudflare",
      proofManifest.dependencies["@opennextjs/cloudflare"],
    ],
    ["Wrangler", proofManifest.devDependencies.wrangler],
    ["TypeScript", proofManifest.devDependencies.typescript],
    ["ESLint", proofManifest.devDependencies.eslint],
    [
      "Next ESLint config",
      proofManifest.devDependencies["eslint-config-next"],
    ],
    [
      "typescript-eslint",
      proofManifest.devDependencies["typescript-eslint"],
    ],
    ["Vitest", proofManifest.devDependencies.vitest],
    ["Playwright", proofManifest.devDependencies["@playwright/test"]],
    [
      "axe Playwright adapter",
      proofManifest.devDependencies["@axe-core/playwright"],
    ],
  ];

  for (const [surface, version] of executableVersions) {
    assert.equal(typeof version, "string", surface);
    assert.match(version, exactSemanticVersionPattern, surface);
  }
});

test("the compatibility package matrix is bound to accepted evidence", async () => {
  const compatibility = await readRepositoryFile(
    "docs/compatibility/nextjs-cloudflare.md",
  );
  const matrixBody = compatibility
    .split("## Accepted evidence snapshot\n\n", 2)[1]
    ?.split("\n\n", 1)[0];
  assert.equal(typeof matrixBody, "string");
  const evidenceRows = matrixBody
    .split("\n")
    .slice(2)
    .map((row) => row.split("|").slice(1, -1).map((cell) => cell.trim()));
  const evidenceSnapshot = new Map(evidenceRows);
  assert.equal(
    evidenceSnapshot.size,
    evidenceRows.length,
    "accepted evidence surfaces must be unique",
  );
  const expectedEvidenceSnapshot = new Map([
    ["Evidence date", "`2026-08-13`"],
    ["Repository quality run", "`31742910235`"],
    [
      "Implementation commit",
      "`05fc743e5e24801d6e16e2ed89a8962397272238`",
    ],
    [
      "`pnpm-lock.yaml` SHA-256",
      "`71444e493ea0d4f2c2011fddcf2dd8b9b339335afafd56dd765e0c50878c126d`",
    ],
    ["Node.js", "`22.23.2`"],
    ["pnpm", "`11.20.0`"],
    ["Next.js", "`16.3.0`"],
    ["React / React DOM", "`19.2.8`"],
    ["OpenNext Cloudflare", "`1.20.2`"],
    ["Wrangler", "`4.120.1`"],
    ["TypeScript", "`6.0.3`"],
    ["ESLint", "`9.39.5`"],
    ["Next ESLint config", "`16.3.0`"],
    ["typescript-eslint", "`8.66.0`"],
    ["Vitest", "`4.1.10`"],
    ["Playwright", "`1.62.1`"],
    ["axe Playwright adapter", "`4.12.1`"],
    ["Cloudflare compatibility date", "`2026-08-04`"],
  ]);

  assert.deepEqual(evidenceSnapshot, expectedEvidenceSnapshot);
  for (const surface of [
    "Node.js",
    "pnpm",
    "Next.js",
    "React / React DOM",
    "OpenNext Cloudflare",
    "Wrangler",
    "TypeScript",
    "ESLint",
    "Next ESLint config",
    "typescript-eslint",
    "Vitest",
    "Playwright",
    "axe Playwright adapter",
  ]) {
    const cell = evidenceSnapshot.get(surface) ?? "";
    assert.match(cell, /^`[^`]+`$/u, surface);
    assert.match(cell.slice(1, -1), exactSemanticVersionPattern, surface);
  }
});

test("canonical documentation points to the non-product compatibility proof", async () => {
  const documents = await Promise.all([
    readRepositoryFile("README.md"),
    readRepositoryFile("AGENTS.md"),
    readRepositoryFile("docs/architecture/overview.md"),
    readRepositoryFile("docs/architecture/enforcement-map.md"),
    readRepositoryFile("docs/roadmaps/program-roadmap.md"),
  ]);

  assert.match(documents[0], /\(docs\/compatibility\/nextjs-cloudflare\.md\)/);
  assert.match(documents[0], /\(proofs\/nextjs-cloudflare\/\)/);
  assert.match(documents[1], /\(proofs\/nextjs-cloudflare\/AGENTS\.md\)/);
  assert.match(documents[2], /\.\.\/compatibility\/nextjs-cloudflare\.md/);
  assert.match(documents[3], /\.\.\/compatibility\/nextjs-cloudflare\.md/);
  assert.match(documents[4], /\.\.\/compatibility\/nextjs-cloudflare\.md/);
});

test("canonical Cloudflare boundaries permit provider-specific generated templates", async () => {
  const [enforcementMap, packageOwnership] = await Promise.all([
    readRepositoryFile("docs/architecture/enforcement-map.md"),
    readRepositoryFile("docs/architecture/package-ownership.md"),
  ]);

  assert.match(
    enforcementMap,
    /INV-CLOUDFLARE-ISOLATION[^\n]+Calendly integration templates contain no Cloudflare imports or types/i,
  );
  assert.doesNotMatch(
    enforcementMap,
    /provider-neutral Calendly integration source/i,
  );
  assert.match(
    packageOwnership,
    /Builder-core's core infrastructure and consuming-boundary ports remain provider-neutral[^\n]+generated application templates may be provider-specific/i,
  );
  assert.match(
    packageOwnership,
    /`booking-calendly`[^\n]+adds no public package, provider adapter[^\n]+API client/i,
  );
});

test("package ownership documentation records the approved release boundary", async () => {
  const builderFoundationPhase = compactLabel("P", "0", ".", "3");
  const builderKernelPhase = compactLabel("P", "1");
  const [
    rootInstructions,
    readme,
    contributing,
    packageOwnership,
    overview,
    enforcementMap,
    roadmap,
  ] = await Promise.all([
    readRepositoryFile("AGENTS.md"),
    readRepositoryFile("README.md"),
    readRepositoryFile("CONTRIBUTING.md"),
    readRepositoryFile("docs/architecture/package-ownership.md"),
    readRepositoryFile("docs/architecture/overview.md"),
    readRepositoryFile("docs/architecture/enforcement-map.md"),
    readRepositoryFile("docs/roadmaps/program-roadmap.md"),
  ]);

  for (const nestedInstructions of [
    "apps/cli/AGENTS.md",
    "packages/builder-core/AGENTS.md",
    "packages/observability/AGENTS.md",
    "packages/standards/AGENTS.md",
  ]) {
    assert.match(rootInstructions, new RegExp(`\\(${nestedInstructions}\\)`));
  }
  assert.match(
    rootInstructions,
    /\(docs\/architecture\/package-ownership\.md\)/,
  );

  assert.match(overview, /\(package-ownership\.md\)/);
  assert.match(
    overview,
    new RegExp(`${escapeRegularExpression(builderFoundationPhase)} is complete`, "i"),
  );
  assert.match(
    overview,
    new RegExp(
      `${escapeRegularExpression(builderKernelPhase)} is the first executable project/state schema stage`,
      "i",
    ),
  );

  assert.match(
    enforcementMap,
    new RegExp(
      `INV-PACKAGE-EXTRACTION[^\\n]+actual for ${escapeRegularExpression(builderFoundationPhase)}`,
      "i",
    ),
  );
  assert.match(
    enforcementMap,
    /INV-PACKAGE-PUBLICATION[^\n]+actual/i,
  );
  assert.match(
    enforcementMap,
    /@egeria-systems\/standards\/eslint\/cloudflare-isolation/,
  );
  assert.match(
    enforcementMap,
    /proofs\/nextjs-cloudflare\/eslint\.config\.mjs/,
  );
  assert.match(
    enforcementMap,
    /INV-ACCESSIBILITY-AUTOMATION[^\n]+all three current retained fixtures pass local development and workerd Playwright\/axe checks[^\n]+any conformance claim remain separate/i,
  );
  assert.match(
    enforcementMap,
    /deployed execution.*any conformance claim remain separate/i,
  );

  const completedBuilderFoundationSection = roadmap
    .split(`### ${builderFoundationPhase} — Lean builder monorepo`, 2)[1]
    .split(`## ${builderKernelPhase} — Builder kernel`, 1)[0];
  assert.match(
    completedBuilderFoundationSection,
    /\*\*Completed \(2026-08-05\):\*\*/,
  );
  assert.match(completedBuilderFoundationSection, /40604eb\.\.da74a5b/);
  assert.match(
    roadmap,
    new RegExp(
      `${escapeRegularExpression(builderKernelPhase)} is the first executable project/state schema stage`,
      "i",
    ),
  );

  for (const document of [readme, contributing]) {
    assert.match(document, /apps\/cli/);
    assert.match(document, /packages\/builder-core/);
    assert.match(document, /packages\/standards/);
    assert.match(document, /packages\/observability/);
    assert.match(document, /Changeset/i);
    assert.match(document, /publication[^\n]+explicit[^\n]+approval/i);
  }

  assert.match(readme, /pnpm run verify:compatibility-proof/);
  assert.match(readme, /pnpm run verify:builder-packages/);
  assert.match(
    readme,
    /strict.*codecs.*read-only.*inference.*state-last.*generation.*committed golden fixtures/i,
  );
  assert.match(
    readme,
    /builder kernel has received verified-final-diff approval.*client-ready portfolio stage is completed through an unnumbered closure amendment/iu,
  );
  assert.match(contributing, /pnpm run verify:builder-packages/);

  assert.match(readme, /packages\/standards/);
  assert.match(readme, /packages\/observability/);
  assert.match(readme, /\[Apache-2\.0\]\(LICENSE\)/);
  assert.match(readme, /manual.*package-release\.yml/i);

  assert.match(contributing, /must not publish.*local/i);
  assert.match(contributing, /public API.*approved Changeset/i);

  for (const document of [readme, packageOwnership]) {
    assert.match(document, /@egeria-systems\/standards/iu);
    assert.match(document, /@egeria-systems\/observability/iu);
    assert.match(document, /`0\.1\.0`[\s\S]+`0\.2\.0`/iu);
    assert.match(document, /registry signatures/i);
    assert.match(document, /bootstrap[\s\S]+exception/i);
    assert.match(document, /OIDC trusted publishing/i);
    assert.match(document, /explicit provenance/i);
  }
  assert.match(packageOwnership, /Changesets.*versioning and publication/i);
  assert.match(packageOwnership, /does not create.*release resolver/i);
  assert.match(packageOwnership, /`package-release\.yml`/);
  assert.match(packageOwnership, /`npm-release`/);
  assert.match(packageOwnership, /exact.*commit/i);
  assert.match(packageOwnership, /bootstrap token.*removed/i);
  assert.match(packageOwnership, /OIDC trusted publishing/i);
  assert.match(
    packageOwnership,
    /each public package[\s\S]+exact registry history[\s\S]+unchanged version[\s\S]+present[\s\S]+new target version[\s\S]+absent/i,
  );
  assert.match(
    packageOwnership,
    /local configuration.*green workflow.*authorize publication/i,
  );

  assert.match(
    enforcementMap,
    /INV-PACKAGE-PUBLICATION.*manifest.*API.*tarball.*release-context.*registry.*package-release\.yml/i,
  );

  assert.match(
    readme,
    /lean package and tooling boundaries.*verified-final-diff approval/i,
  );
});

function validateCompatibilityDeploymentCredentialBoundary(workflow) {
  const deployIndex = workflow.indexOf("- name: Deploy compatibility Worker");
  const deployedTestIndex = workflow.indexOf(
    "- name: Test deployed compatibility proof",
  );
  const deployBlock = workflow.slice(deployIndex, deployedTestIndex);
  const problems = [];

  if (
    !deployBlock.includes(
      "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run deploy -- --name test-deploy",
    )
  ) {
    problems.push(
      "credential-bearing step must invoke the deploy-only script for the shared Worker",
    );
  }

  if (/(?:pnpm|opennextjs-cloudflare)[^\n]*\bbuild\b/.test(deployBlock)) {
    problems.push("credential-bearing step must not build under Cloudflare credentials");
  }

  return problems.join("; ");
}

test("the compatibility deployment workflow is manual, bounded, and secret-minimal", async () => {
  const [workflow, proofManifestSource] = await Promise.all([
    readRepositoryFile(".github/workflows/compatibility-proof.yml"),
    readRepositoryFile("proofs/nextjs-cloudflare/package.json"),
  ]);
  const proofManifest = JSON.parse(proofManifestSource);
  const parsedWorkflow = parse(workflow);
  const stepsByName = Object.fromEntries(
    parsedWorkflow.jobs["verify-and-deploy"].steps.map((step) => [
      step.name,
      step,
    ]),
  );
  const job = parsedWorkflow.jobs["verify-and-deploy"];

  assert.match(workflow, /^on:\n  workflow_dispatch:\n/m);
  assert.deepEqual(parsedWorkflow.on, {
    workflow_dispatch: {
      inputs: {
        expected_revision: {
          description: "Exact main revision approved for deployment",
          required: true,
          type: "string",
        },
      },
    },
  });
  assert.doesNotMatch(workflow, /^  (?:push|pull_request|schedule):/m);
  assert.match(workflow, /^permissions:\n  contents: read\n/m);
  assert.match(
    workflow,
    /^  group: test-deploy\n  cancel-in-progress: false\n  queue: max$/m,
  );
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.equal(job["timeout-minutes"], 45);
  assert.match(workflow, /^      name: test-deploy$/m);
  assert.match(workflow, /^      url: \$\{\{ vars\.DEPLOY_URL \}\}$/m);
  assert.equal(
    isPinnedGitHubActionReference(
      stepsByName["Check out repository"].uses,
      "actions/checkout",
    ),
    true,
  );
  assert.deepEqual(stepsByName["Check out repository"].with, {
    "fetch-depth": 0,
    ref: "${{ github.sha }}",
    "persist-credentials": false,
  });
  assert.equal(
    isPinnedGitHubActionReference(
      stepsByName["Set up pnpm and Node.js"].uses,
      "pnpm/setup",
    ),
    true,
  );
  assert.doesNotMatch(workflow, /pnpm\/action-setup|actions\/setup-node/);
  assert.match(workflow, /^          version: 11\.28\.1$/m);
  assert.match(workflow, /^          runtime: node@22\.23\.2$/m);
  assert.match(workflow, /^          cache: false$/m);
  assert.match(workflow, /^          install: false$/m);
  assert.deepEqual(stepsByName["Verify approved revision"].env, {
    EXPECTED_REVISION: "${{ inputs.expected_revision }}",
  });
  assert.equal(
    stepsByName["Verify approved revision"].run,
    "node scripts/verify-approved-revision.mjs",
  );
  assert.match(workflow, /pnpm install --frozen-lockfile/);
  assert.match(workflow, /run: pnpm run verify:compatibility-proof/);
  assert.equal(proofManifest.scripts.deploy, "opennextjs-cloudflare deploy");
  assert.equal(validateCompatibilityDeploymentCredentialBoundary(workflow), "");
  assertWorkflowSecretBoundary(parsedWorkflow, [
    {
      path: 'jobs.verify-and-deploy.steps["Deploy compatibility Worker"].env.CLOUDFLARE_ACCOUNT_ID',
      reference: "secrets.CLOUDFLARE_ACCOUNT_ID",
    },
    {
      path: 'jobs.verify-and-deploy.steps["Deploy compatibility Worker"].env.CLOUDFLARE_API_TOKEN',
      reference: "secrets.CLOUDFLARE_API_TOKEN",
    },
  ]);

  const revisionIndex = job.steps.findIndex(
    ({ name }) => name === "Verify approved revision",
  );
  const installIndex = job.steps.findIndex(
    ({ name }) => name === "Install dependencies",
  );
  const verifyIndex = workflow.indexOf("- name: Verify compatibility proof");
  const deployIndex = workflow.indexOf("- name: Deploy compatibility Worker");
  const deployedTestIndex = workflow.indexOf(
    "- name: Test deployed compatibility proof",
  );

  assert.ok(revisionIndex > -1 && revisionIndex < installIndex);
  assert.ok(verifyIndex > -1 && verifyIndex < deployIndex);
  assert.ok(deployIndex < deployedTestIndex);

  const deployBlock = workflow.slice(deployIndex, deployedTestIndex);
  assert.match(deployBlock, /secrets\.CLOUDFLARE_ACCOUNT_ID/);
  assert.match(deployBlock, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(workflow.slice(0, deployIndex), /secrets\.CLOUDFLARE_/);
  assert.doesNotMatch(
    workflow.slice(deployedTestIndex),
    /secrets\.CLOUDFLARE_/,
  );
  assert.match(
    workflow.slice(deployedTestIndex),
    /COMPATIBILITY_URL: \$\{\{ vars\.DEPLOY_URL \}\}/,
  );
  assert.doesNotMatch(workflow, /production/i);
});

test("the deployment credential contract rejects build work in the secret-bearing block", async () => {
  const workflow = await readRepositoryFile(
    ".github/workflows/compatibility-proof.yml",
  );
  const insecureWorkflow = workflow.replace(
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof run deploy -- --name test-deploy",
    "pnpm --filter @egeria-systems/nextjs-cloudflare-proof build:cloudflare\n          pnpm --filter @egeria-systems/nextjs-cloudflare-proof run deploy -- --name test-deploy",
  );

  assert.match(
    validateCompatibilityDeploymentCredentialBoundary(insecureWorkflow),
    /must not build under Cloudflare credentials/,
  );
});

test("credential-bearing steps reject package build or test commands at the end of a line", () => {
  for (const command of ["pnpm run build", "pnpm test"]) {
    assert.match(command, credentialBoundPackageCommandPattern);
  }
});

test("synthetic protected staging admission refuses invalid origins and incomplete Access pairs", async () => {
  const workflow = parse(await readRepositoryFile(".github/workflows/synthetic-client-journey.yml"));
  const step = workflow.jobs["verify-and-deploy"].steps.find(({ name }) => name === "Verify protected staging inputs");
  assert.ok(step, "protected staging admission must precede deployment effects");
  const program = /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(step.run)?.[1];
  assert.equal(typeof program, "string");
  const environment = { PATH: process.env.PATH, DEPLOY_URL: "https://synthetic-client-staging.qa.example.com", CF_ACCESS_CLIENT_ID: "synthetic-client.access", CF_ACCESS_CLIENT_SECRET: "cfast_synthetic-secret" };
  const verify = async (overrides, expected) => {
    try {
      const result = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `globalThis.fetch = () => { throw new Error("UNEXPECTED_NETWORK_REQUEST"); };\n${program}`], {
        cwd: repositoryRoot, env: { ...environment, ...overrides }, encoding: "utf8", timeout: 5000, maxBuffer: 8192,
      });
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(expected, 0);
    } catch (error) {
      if (error.code === "ERR_ASSERTION") throw error;
      assert.equal(error.signal, null);
      assert.equal(error.stdout, "");
      assert.equal(error.stderr, "");
      assert.equal(error.code, expected, JSON.stringify(overrides));
    }
  };
  await verify({}, 0);
  for (const value of ["", "http://qa.example.com", "https://qa.example.com/", "https://qa.example.com/path", "https://qa.example.com?query=1", "https://qa.example.com#fragment", "https://user:password@qa.example.com", "https://qa.example.com:8443", "https://localhost", "https://qa.local", "https://127.0.0.1", "https://[::1]", "https://worker.account.workers.dev", " https://qa.example.com"]) await verify({ DEPLOY_URL: value }, 1);
  for (const name of ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"]) {
    await verify({ [name]: "" }, 1);
    await verify({ [name]: " " }, 1);
  }
});

test("the synthetic client journey workflow is manual, protected, and content-safe", async () => {
  const source = await readRepositoryFile(
    ".github/workflows/synthetic-client-journey.yml",
  );
  const workflow = parse(source);

  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs, {
    expected_revision: {
      description:
        "Exact accepted main revision approved for the synthetic journey",
      required: true,
      type: "string",
    },
    cloudflare_web_analytics_site_token: {
      description: "Operator-owned test Web Analytics site token",
      required: true,
      type: "string",
    },
  });
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.concurrency, {
    group: "synthetic-client-staging",
    "cancel-in-progress": false,
    queue: "max",
  });

  const job = workflow.jobs["verify-and-deploy"];
  assert.equal(job.if, "github.ref == 'refs/heads/main'");
  assert.equal(job["runs-on"], "ubuntu-24.04");
  assert.equal(job["timeout-minutes"], 60);
  assert.deepEqual(job.environment, {
    name: "synthetic-client-staging",
    url: "${{ vars.DEPLOY_URL }}",
  });
  const stepsByName = Object.fromEntries(
    job.steps.map((step) => [step.name, step]),
  );
  const stepNames = job.steps.map(({ name }) => name);
  assert.ok(
    stepNames.indexOf("Record pristine generated baseline") >
      stepNames.indexOf("Generate synthetic client project"),
  );
  assert.ok(
    stepNames.indexOf("Record pristine generated baseline") <
      stepNames.indexOf("Apply synthetic client packet"),
  );
  assert.equal(
    stepsByName["Record pristine generated baseline"].run,
    `${[
      "git init -b main \"$JOURNEY_ROOT\"",
      "git -C \"$JOURNEY_ROOT\" config user.name \"Synthetic Journey Workflow\"",
      "git -C \"$JOURNEY_ROOT\" config user.email \"synthetic-journey@example.com\"",
      "git -C \"$JOURNEY_ROOT\" add .",
      "git -C \"$JOURNEY_ROOT\" commit -m \"Record pristine synthetic scaffold\"",
    ].join("\n")}\n`,
  );
  assert.equal(
    isPinnedGitHubActionReference(
      stepsByName["Check out repository"].uses,
      "actions/checkout",
    ),
    true,
  );
  assert.deepEqual(stepsByName["Check out repository"].with, {
    "fetch-depth": 0,
    ref: "${{ github.sha }}",
    "persist-credentials": false,
  });
  assert.equal(
    isPinnedGitHubActionReference(
      stepsByName["Set up pnpm and Node.js"].uses,
      "pnpm/setup",
    ),
    true,
  );
  assert.deepEqual(stepsByName["Set up pnpm and Node.js"].with, {
    version: "11.28.1",
    runtime: "node@22.23.2",
    cache: false,
    install: false,
  });
  assert.deepEqual(stepsByName["Verify approved revision"].env, {
    EXPECTED_REVISION: "${{ inputs.expected_revision }}",
  });
  assert.equal(
    stepsByName["Verify approved revision"].run,
    "node scripts/verify-approved-revision.mjs",
  );
  assert.match(
    stepsByName["Validate and mask test site token"].run,
    /^echo "::add-mask::\$CLOUDFLARE_WEB_ANALYTICS_SITE_TOKEN"/u,
  );
  assert.match(
    stepsByName["Validate and mask test site token"].run,
    /\^\[0-9a-f\]\{32\}\$/u,
  );
  assert.match(
    stepsByName["Verify approved predecessor"].run,
    /git merge-base --is-ancestor af3e927e542d322edd1b8200507de43276d02375 "\$GITHUB_SHA"/u,
  );
  assert.equal(
    stepsByName["Install builder dependencies"].run,
    "pnpm install --frozen-lockfile",
  );
  assert.match(source, /pnpm run check:capability-certification/u);
  assert.match(
    source,
    /node scripts\/check-capability-certification\.mjs --closure all-certified/u,
  );
  assert.match(source, /pnpm run build:builder/u);
  const generationCommand = stepsByName["Generate synthetic client project"].run
    .split("\n")
    .map((line) => line.trim().replace(/ \\$/u, ""))
    .join(" ");
  assert.match(
    generationCommand,
    /node apps\/cli\/dist\/index\.js create --profile site --name harbour-light-studio --display-name "Harbour Light Studio" --directory "\$JOURNEY_ROOT" --multilingual --cloudflare-web-analytics/u,
  );
  assert.match(
    stepsByName["Apply synthetic client packet"].run,
    /node scripts\/apply-synthetic-client-packet\.mjs --project-root "\$JOURNEY_ROOT"/u,
  );
  assert.match(source, /apps\/cli\/dist\/index\.js infer/u);
  assert.match(source, /apps\/cli\/dist\/index\.js doctor/u);
  assert.match(source, /apps\/cli\/dist\/index\.js diff/u);
  for (const code of [
    "INFER_STATE_INVALID",
    "DOCTOR_HEALTH_INVALID",
    "DIFF_STATE_INVALID",
  ]) {
    assert.match(source, new RegExp(code, "u"));
  }
  for (const command of [
    "pnpm --dir \"$JOURNEY_ROOT\" install --frozen-lockfile",
    "pnpm --dir \"$JOURNEY_ROOT\" peers check",
    "pnpm --dir \"$JOURNEY_ROOT\" audit --audit-level moderate",
    "pnpm --dir \"$JOURNEY_ROOT\" audit signatures",
    "pnpm --dir \"$JOURNEY_ROOT\" run lint",
    "pnpm --dir \"$JOURNEY_ROOT/apps/web\" run cf-typegen",
    "pnpm --dir \"$JOURNEY_ROOT\" run typecheck",
    "pnpm --dir \"$JOURNEY_ROOT\" run test:unit",
    "pnpm --dir \"$JOURNEY_ROOT\" run test:component",
    "pnpm --dir \"$JOURNEY_ROOT\" run build",
    "pnpm --dir \"$JOURNEY_ROOT/apps/web\" exec opennextjs-cloudflare build --skipNextBuild",
    "pnpm --dir \"$JOURNEY_ROOT/apps/web\" run test:e2e:dev",
    "pnpm --dir \"$JOURNEY_ROOT/apps/web\" run test:e2e:preview",
  ]) {
    assert.match(source, new RegExp(command.replaceAll("$", "\\$"), "u"));
  }
  assert.match(
    stepsByName["Deploy synthetic client Worker"].run,
    /opennextjs-cloudflare deploy --env staging --name synthetic-client-staging -- --x-provision=false --x-auto-create=false/u,
  );
  assert.doesNotMatch(
    stepsByName["Deploy synthetic client Worker"].run,
    credentialBoundPackageCommandPattern,
  );
  assert.deepEqual(stepsByName["Deploy synthetic client Worker"].env, {
    APPLICATION_ENVIRONMENT: "staging",
    CLOUDFLARE_ENV: "staging",
    NEXT_PUBLIC_SITE_URL: "${{ vars.DEPLOY_URL }}",
    CLOUDFLARE_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
    CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}",
    JOURNEY_ROOT: "${{ runner.temp }}/synthetic-client-journey/project",
    NEXT_PUBLIC_ANALYTICS_ENABLED: "true",
    NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN: "${{ inputs.cloudflare_web_analytics_site_token }}",
  });
  assert.deepEqual(job.env, {
    APPLICATION_ENVIRONMENT: "development",
    NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    BUILD_SOURCE_REVISION: "${{ github.sha }}",
    EXPECTED_REVISION: "${{ inputs.expected_revision }}",
  });
  assert.ok(stepNames.indexOf("Verify protected staging inputs") < stepNames.indexOf("Install builder dependencies"));
  for (const name of ["Build and prepare generated project", "Run generated local browser checks", "Prepare protected staging artifact"]) {
    assert.equal(stepsByName[name].env.NEXT_PUBLIC_ANALYTICS_ENABLED, "true");
    assert.equal(stepsByName[name].env.NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN, "${{ inputs.cloudflare_web_analytics_site_token }}");
  }
  const local = stepsByName["Run generated local browser checks"].env;
  const staging = stepsByName["Prepare protected staging artifact"].env;
  for (const inputs of [local, staging]) {
    assert.equal(inputs.ANALYTICS_TEST_BUILD_FLAG, "true");
    assert.equal(inputs.ANALYTICS_TEST_EXPECTED_CLOUDFLARE_TOKEN, "${{ inputs.cloudflare_web_analytics_site_token }}");
    for (const key of ["ANALYTICS_TEST_EXPECTED_GA4_ID", "ANALYTICS_TEST_EXPECTED_CLARITY_ID", "ANALYTICS_TEST_EXPECTED_VERIFICATION"]) assert.equal(inputs[key], "");
  }
  assert.equal(local.ANALYTICS_TEST_TARGET, "development");
  assert.equal(local.ANALYTICS_TEST_EXPECTED_SITE_ORIGIN, "http://localhost:3000");
  assert.equal(staging.APPLICATION_ENVIRONMENT, "staging");
  assert.equal(staging.CLOUDFLARE_ENV, "staging");
  assert.equal(staging.NEXT_PUBLIC_SITE_URL, "${{ vars.DEPLOY_URL }}");
  assert.equal(staging.ANALYTICS_TEST_TARGET, "staging");
  assert.equal(staging.ANALYTICS_TEST_EXPECTED_SITE_ORIGIN, "${{ vars.DEPLOY_URL }}");
  const preparation = stepsByName["Prepare protected staging artifact"].run;
  assert.match(preparation, /run check:environment:deployment/u);
  const record = preparation.indexOf('run check:prepared-artifact record staging');
  const preview = preparation.indexOf('run test:e2e:preview');
  assert.ok(preparation.includes("run test:e2e:preview '/tests/e2e/(?!synthetic-client-deployed[.]spec[.]ts$)'"));
  assert.ok(record >= 0 && preview > record);
  assert.equal((preparation.match(/run check:prepared-artifact verify staging/gu) ?? []).length, 2);
  assert.match(preparation, /--builder-generated="\$SYNTHETIC_GENERATED_REVISION"/u);
  assert.ok(stepNames.indexOf("Record applied synthetic packet") < stepNames.indexOf("Build and prepare generated project"));
  assert.ok(stepNames.indexOf("Run generated local browser checks") < stepNames.indexOf("Add deployed-only journey specification"));
  assert.ok(stepNames.indexOf("Add deployed-only journey specification") < stepNames.indexOf("Prepare protected staging artifact"));
  assert.match(stepsByName["Add deployed-only journey specification"].run, /git[^\n]+status --porcelain=v1 --untracked-files=all/u);
  assert.match(stepsByName["Add deployed-only journey specification"].run, /SYNTHETIC_GENERATED_REVISION/u);
  const deployment = stepsByName["Deploy synthetic client Worker"].run.split("\n");
  const verificationIndex = deployment.indexOf(
    'pnpm --dir "$JOURNEY_ROOT/apps/web" run check:prepared-artifact verify staging "$EXPECTED_REVISION" --builder-generated="$SYNTHETIC_GENERATED_REVISION"',
  );
  const deployIndex = deployment.findIndex((line) =>
    line.startsWith('pnpm --dir "$JOURNEY_ROOT/apps/web" exec opennextjs-cloudflare deploy '),
  );
  assert.ok(
    verificationIndex >= 0 && deployIndex > verificationIndex,
    "verify the prepared staging artifact before deploying",
  );
  const browser = stepsByName["Test deployed synthetic client journey"].env;
  assert.equal(browser.APPLICATION_ENVIRONMENT, "staging");
  assert.equal(browser.NEXT_PUBLIC_SITE_URL, "${{ vars.DEPLOY_URL }}");
  assert.equal(browser.DEPLOY_URL, "${{ vars.DEPLOY_URL }}");
  assert.match(
    stepsByName["Test deployed synthetic client journey"].run,
    /synthetic-client-deployed\.spec\.ts/u,
  );
  assert.match(
    stepsByName["Test deployed synthetic client journey"].run,
    /run test:e2e:deployed tests\/e2e\/synthetic-client-deployed\.spec\.ts/u,
  );
  assert.equal(
    isPinnedGitHubActionReference(
      stepsByName["Upload content-safe journey receipts"].uses,
      "actions/upload-artifact",
    ),
    true,
  );
  assert.equal(
    stepsByName["Upload content-safe journey receipts"].with[
      "retention-days"
    ],
    7,
  );
  assert.match(source, /4096/u);
  assert.match(source, /wc -l/u);
  assert.match(
    stepsByName["Validate content-safe receipts"].run,
    /cloudflareScriptRequestObserved !== true/u,
  );
  assert.match(
    stepsByName["Validate content-safe receipts"].run,
    /noProviderRequestAfterWithdrawal !== true/u,
  );
  assert.match(
    stepsByName["Validate content-safe receipts"].run,
    /automatedAxeViolations !== 0/u,
  );

  assertWorkflowSecretBoundary(workflow, [
    {
      path: 'jobs.verify-and-deploy.steps["Verify protected staging inputs"].env.CF_ACCESS_CLIENT_ID',
      reference: "secrets.CF_ACCESS_CLIENT_ID",
    },
    {
      path: 'jobs.verify-and-deploy.steps["Verify protected staging inputs"].env.CF_ACCESS_CLIENT_SECRET',
      reference: "secrets.CF_ACCESS_CLIENT_SECRET",
    },
    {
      path: 'jobs.verify-and-deploy.steps["Deploy synthetic client Worker"].env.CLOUDFLARE_ACCOUNT_ID',
      reference: "secrets.CLOUDFLARE_ACCOUNT_ID",
    },
    {
      path: 'jobs.verify-and-deploy.steps["Deploy synthetic client Worker"].env.CLOUDFLARE_API_TOKEN',
      reference: "secrets.CLOUDFLARE_API_TOKEN",
    },
    {
      path: 'jobs.verify-and-deploy.steps["Test deployed synthetic client journey"].env.CF_ACCESS_CLIENT_ID',
      reference: "secrets.CF_ACCESS_CLIENT_ID",
    },
    {
      path: 'jobs.verify-and-deploy.steps["Test deployed synthetic client journey"].env.CF_ACCESS_CLIENT_SECRET',
      reference: "secrets.CF_ACCESS_CLIENT_SECRET",
    },
  ]);
  assert.deepEqual(
    [...new Set([...source.matchAll(/vars\.([A-Z0-9_]+)/gu)].map(([, name]) => name))],
    ["DEPLOY_URL"],
  );
  assert.doesNotMatch(source, /api\.cloudflare\.com/u);
  assert.doesNotMatch(source, /CLOUDFLARE_WEB_ANALYTICS_API_TOKEN/u);
  assert.doesNotMatch(source, /^  (?:pull_request|push|schedule):/mu);
});

test("the shared deployment lease is limited to eligible manual jobs", async () => {
  const [
    compatibilitySource,
    observabilitySource,
    syntheticClientSource,
    policy,
    compatibilityRecord,
  ] = await Promise.all([
    readRepositoryFile(".github/workflows/compatibility-proof.yml"),
    readRepositoryFile(
      ".github/workflows/observability-error-diagnostics-certification.yml",
    ),
    readRepositoryFile(".github/workflows/synthetic-client-journey.yml"),
    readRepositoryFile("docs/governance/shared-test-deployment.md"),
    readRepositoryFile("docs/compatibility/nextjs-cloudflare.md"),
  ]);

  const sharedLease = {
    group: "test-deploy",
    "cancel-in-progress": false,
    queue: "max",
  };
  const compatibility = parse(compatibilitySource);
  assert.deepEqual(compatibility.concurrency, sharedLease);
  assert.equal(compatibility.jobs["verify-and-deploy"].needs, undefined);

  assert.deepEqual(compatibility.jobs["verify-and-deploy"].environment, { name: "test-deploy", url: "${{ vars.DEPLOY_URL }}" });
  assert.doesNotMatch(compatibilitySource, /vars\.(?:COMPATIBILITY_URL|BOOKING_CALENDLY_CERTIFICATION_URL|OBSERVABILITY_DIAGNOSTICS_CERTIFICATION_URL)/u);
  assert.match(
    compatibilitySource,
    /run deploy -- --name test-deploy/u,
  );

  const observability = parse(observabilitySource);
  assert.deepEqual(observability.concurrency, { ...sharedLease, group: "integration-test-deploy" });
  assert.equal(observability.jobs["verify-and-deploy"].environment.name, "integration-test-deploy");
  assert.doesNotMatch(observabilitySource, /secrets\.CLOUDFLARE_API_TOKEN|--name test-deploy|group: test-deploy/u);
  assert.match(policy, /Protected Better Stack staging[\s\S]+BETTER_STACK_INGESTING_HOST[\s\S]+BETTER_STACK_SOURCE_TOKEN/u);

  assert.match(
    policy,
    /stateless[\s\S]+non-production[\s\S]+same Cloudflare account[\s\S]+same protection boundary/iu,
  );
  assert.match(
    policy,
    /not eligible[\s\S]+production[\s\S]+persistent data/iu,
  );
  assert.match(policy, /not eligible[\s\S]+different provider permissions/iu);
  assert.match(
    policy,
    /exclusive lease[\s\S]+preflight[\s\S]+cleanup/iu,
  );
  assert.match(
    policy,
    /ordinary code deployment preserves existing Worker secrets[\s\S]+provider-specific secrets[\s\S]+removed or explicitly retained/iu,
  );
  assert.match(
    policy,
    /clean compatibility baseline[\s\S]+certification-only route[\s\S]+unreachable/iu,
  );
  assert.match(
    policy,
    /synthetic client journey[\s\S]+pre-existing operator-owned[\s\S]+token/iu,
  );
  assert.match(
    policy,
    /bounded synthetic measurement traffic[\s\S]+provider-account retention/iu,
  );
  assert.match(policy, /no control-plane[\s\S]+mutation/iu);

  const synthetic = parse(syntheticClientSource);
  assert.deepEqual(synthetic.concurrency, { group: "synthetic-client-staging", "cancel-in-progress": false, queue: "max" });
  assert.equal(synthetic.jobs["verify-and-deploy"].environment.name, "synthetic-client-staging");
  assert.match(syntheticClientSource, /deploy --env staging --name synthetic-client-staging/u);
  assert.match(policy, /Dedicated synthetic staging[\s\S]+synthetic-client-staging/u);
  assert.match(policy, /protected staging[\s\S]+CF_ACCESS_CLIENT_ID[\s\S]+CF_ACCESS_CLIENT_SECRET/iu);
  assert.match(policy, /self-approval[\s\S]+distinct[\s\S]+reviewer/iu);
  assert.match(compatibilityRecord, /shared-test-deployment\.md/u);
});

test("the Web3Forms staging workflow admits one isolated native browser exercise and requires exact closure", async (context) => {
  const source = await readRepositoryFile(".github/workflows/web3forms-certification.yml");
  const workflow = parse(source);
  const policy = await readRepositoryFile("docs/governance/shared-test-deployment.md");
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const dispatchInputs = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(dispatchInputs), ["expected_revision", "scope_sha256", "predecessor_evidence", "predecessor_workflow", "allow_same_revision"]);
  assert.equal(dispatchInputs.expected_revision.required, true);
  assert.equal(dispatchInputs.allow_same_revision.default, undefined);
  for (const name of Object.keys(dispatchInputs).slice(1)) assert.equal(dispatchInputs[name].required, false);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(workflow.env, undefined);
  assert.deepEqual(workflow.concurrency, { group: "integration-test-deploy", "cancel-in-progress": false, queue: "max" });
  assert.deepEqual(Object.keys(workflow.jobs), ["verify-compiled-cli", "verify-and-deploy"]);

  const prerequisites = workflow.jobs["verify-compiled-cli"];
  const protectedJob = workflow.jobs["verify-and-deploy"];
  const firstAttempt = "github.repository == 'Egeria-Systems/egeria-scaffold' && github.ref == 'refs/heads/main' && github.run_attempt == '1'";
  assert.equal(prerequisites.if, firstAttempt);
  assert.equal(protectedJob.if, firstAttempt);
  assert.deepEqual(prerequisites.permissions, { contents: "read" });
  assert.equal(prerequisites.environment, undefined);
  assert.equal(prerequisites["timeout-minutes"], 45);
  assert.deepEqual(prerequisites.strategy.matrix, { group: ["contracts", "contact-composition-and-preservation", "contact-environment-profiles"] });
  const compiled = prerequisites.steps.find(step => step.name === "Test compiled CLI scope");
  assert.deepEqual(compiled.env, { EGERIA_CLI_TEST_SCOPE: "${{ matrix.group }}" });
  assert.equal(compiled.run, "pnpm --filter @egeria-systems/cli run test");
  const fixture = prerequisites.steps.find(step => step.name === "Check generated certification fixture");
  assert.equal(fixture.run, "node scripts/qualify-certification-fixture.mjs web3forms");
  assert.equal(fixture.if, "matrix.group == 'contracts'");
  assert.equal(fixture["continue-on-error"], undefined);
  assert.doesNotMatch(JSON.stringify(prerequisites), /secrets\./u);
  assert.deepEqual(protectedJob.needs, ["verify-compiled-cli"]);
  assert.deepEqual(protectedJob.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(protectedJob.environment, { name: "integration-test-deploy", url: "${{ vars.DEPLOY_URL }}" });
  assert.equal(protectedJob["timeout-minutes"], 60);
  assert.doesNotMatch(JSON.stringify(protectedJob.env), /\brunner\s*(?:\.|\[)/u, "job env cannot use the runner context");

  const order = [
    "Check out repository", "Set up pnpm and Node.js", "Verify approved revision", "Set runner work paths", "Validate protected inputs",
    "Verify closed staging predecessor", "Install builder dependencies", "Check capability admission", "Build builder",
    "Prepare exact generated site", "Verify deployment candidate dependencies", "Check generated site",
    "Pin generated site source", "Prepare staging artifact", "Install Chromium", "Test generated staging site in Workerd",
    "Deploy closed Worker", "Upload parked Worker identity",
    "Open protected Worker route", "Verify protected readiness", "Test protected staging site",
    "Record protected browser outcomes", "Close protected Worker route", "Verify closed anonymous access",
    "Upload staging closure evidence", "Upload protected staging receipt",
  ];
  const steps = Object.fromEntries(protectedJob.steps.map(step => [step.name, step]));
  assert.deepEqual(protectedJob.steps.map(step => step.name), order);
  const temporary = await mkdtemp(join(tmpdir(), "egeria-web3forms-runner-"));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  const runnerTemp = join(temporary, "runner temp");
  const environmentFile = join(temporary, "gh-env");
  await execFileAsync("/bin/bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", steps["Set runner work paths"].run], {
    cwd: temporary, env: { RUNNER_TEMP: runnerTemp, GITHUB_ENV: environmentFile }, timeout: 5000,
  });
  assert.equal(await readFile(environmentFile, "utf8"), [
    "CERTIFICATION_OWNER=" + runnerTemp + "/web3forms-certification",
    "CERTIFICATION_ROOT=" + runnerTemp + "/web3forms-certification/project",
    "EVIDENCE_DIRECTORY=" + runnerTemp + "/web3forms-staging",
    "",
  ].join("\n"));
  for (const step of protectedJob.steps) {
    assert.equal(step["continue-on-error"], undefined, step.name);
    if (!order.slice(-4).includes(step.name)) assert.equal(step.if, undefined, step.name);
  }

  const access = ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"];
  const deployment = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN"];
  const secretSteps = new Map([
    ["Validate protected inputs", access], ["Verify closed staging predecessor", deployment],
    ["Deploy closed Worker", deployment], ["Open protected Worker route", deployment],
    ["Verify protected readiness", access], ["Test protected staging site", access],
    ["Close protected Worker route", deployment],
  ]);
  for (const step of protectedJob.steps) {
    const references = [...JSON.stringify(step).matchAll(/secrets\.([A-Z_]+)/gu)].map(([, key]) => key);
    assert.deepEqual(references.sort(), [...(secretSteps.get(step.name) ?? [])].sort(), step.name);
    const token = JSON.stringify(step).includes("github.token");
    assert.equal(token, ["Verify closed staging predecessor", "Deploy closed Worker", "Open protected Worker route"].includes(step.name), step.name);
  }
  assert.equal(protectedJob.env.DEPLOY_URL, undefined);
  assert.doesNotMatch(JSON.stringify(protectedJob.env), /secrets\.|github\.token/u);
  assert.doesNotMatch(source, /secrets\.WEB3FORMS_ACCESS_KEY|--name test-deploy|environment:\s*production/u);
  assert.match(steps["Prepare exact generated site"].run, /prepare-web3forms-certification\.mjs --multilingual/u);
  assert.match(steps["Verify deployment candidate dependencies"].run, /--frozen-lockfile[\s\S]+audit --audit-level moderate[\s\S]+audit signatures/u);
  assert.match(steps["Prepare staging artifact"].run, /check:prepared-artifact record staging.*--builder-generated=/u);
  const fixtureUuid = "00000000-0000-4000-8000-000000000001";
  assert.equal(steps["Prepare staging artifact"].env.NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY, fixtureUuid);
  assert.equal(protectedJob.env.NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY, undefined);

  const generatedProject = join(temporary, "generated project");
  const commandTrace = join(temporary, "generated-checks");
  await writeFile(join(temporary, "pnpm"), [
    "#!/bin/bash",
    'printf \'%s\\t%s\\t%s\\t%s\\t%s\\n\' "$@" "${NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY-}" >> "$COMMAND_TRACE"',
    "",
  ].join("\n"), { mode: 0o700 });
  await execFileAsync("/bin/bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", steps["Check generated site"].run], {
    cwd: temporary,
    env: { PATH: temporary, CERTIFICATION_ROOT: generatedProject, COMMAND_TRACE: commandTrace },
    timeout: 5000,
  });
  assert.equal(await readFile(commandTrace, "utf8"), [
    [generatedProject, "lint", ""],
    [join(generatedProject, "apps/web"), "cf-typegen", ""],
    [generatedProject, "typecheck", fixtureUuid],
    [generatedProject, "test:unit", ""],
    [generatedProject, "test:component", ""],
  ].map(([directory, script, key]) => ["--dir", directory, "run", script, key].join("\t") + "\n").join(""));

  assert.equal(steps["Test generated staging site in Workerd"].env.DEPLOY_URL, undefined);
  for (const step of [steps["Test generated staging site in Workerd"], steps["Test protected staging site"]]) {
    assert.equal(step.env.CONTACT_TEST_EXPECTED_ACCESS_KEY, fixtureUuid);
    assert.match(step.run, /web3forms-contact\.spec\.ts site-quality\.spec\.ts site-routing\.spec\.ts multilingual-routing\.spec\.ts/u);
    assert.match(step.run, /--project=chromium --workers=1 --retries=0/u);
  }
  assert.match(steps["Deploy closed Worker"].run,
    /web3forms-staging\.mjs verify-closed[\s\S]+unset CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_DEPLOY_API_TOKEN GITHUB_TOKEN[\s\S]+check:prepared-artifact verify staging[\s\S]+git ls-remote --exit-code origin refs\/heads\/main[\s\S]+opennextjs-cloudflare deploy --env staging --name integration-test-deploy[\s\S]+--x-provision=false --x-auto-create=false[\s\S]+web3forms-staging\.mjs record/u);
  assert.equal(steps["Open protected Worker route"].id, "open");
  const close = steps["Close protected Worker route"];
  assert.equal(close.if, "always() && (steps.open.outcome == 'success' || steps.open.outcome == 'failure' || steps.open.outcome == 'cancelled')");
  assert.equal(close.env.WEB3FORMS_ROUTE_OPEN_OUTCOME, "${{ steps.open.outcome }}");
  assert.equal(close.run, "node scripts/web3forms-staging.mjs close");
  assert.equal(steps["Verify closed anonymous access"].if, "always() && steps.close.outcome == 'success'");
  assert.equal(steps["Upload staging closure evidence"].if, "always() && steps.closed_access.outcome == 'success'");
  assert.equal(steps["Upload staging closure evidence"].with["retention-days"], 90);
  assert.equal(steps["Upload protected staging receipt"].with["retention-days"], 7);
  assert.doesNotMatch(JSON.stringify(protectedJob.steps.filter(step => step.uses?.startsWith("actions/upload-artifact"))), /deploy\.log|browser-report\.json|test-results|playwright-report/u);
  assert.match(policy, /Protected Web3Forms staging[\s\S]+47917238124[\s\S]+16107973993[\s\S]+16107762964/u);
});

test("the Clarity workflow cannot deploy without its compiled checks, exact predecessor and protected browser boundary", async () => {
  const source = await readRepositoryFile(".github/workflows/clarity-certification.yml");
  const workflow = parse(source);
  const firstAttempt = "github.repository == 'Egeria-Systems/egeria-scaffold' && github.ref == 'refs/heads/main' && github.run_attempt == '1'";
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const { inputs } = workflow.on.workflow_dispatch;
  assert.deepEqual(Object.keys(inputs), ["expected_revision", "scope_sha256", "predecessor_evidence", "predecessor_workflow", "reconciliation_evidence", "allow_same_revision"]);
  assert.equal(inputs.predecessor_workflow.required, false);
  assert.equal(inputs.reconciliation_evidence.required, false);
  assert.equal(inputs.reconciliation_evidence.type, "string");
  for (const input of ["expected_revision", "scope_sha256", "predecessor_evidence"]) {
    assert.equal(inputs[input].required, true);
    assert.equal(inputs[input].type, "string");
  }
  assert.equal(inputs.allow_same_revision.type, "boolean");
  assert.equal(inputs.allow_same_revision.default, false);
  assert.equal(workflow["run-name"], "Clarity staging ${{ inputs.scope_sha256 }}");
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.concurrency, { group: "integration-test-deploy", "cancel-in-progress": false, queue: "max" });
  assert.deepEqual(Object.keys(workflow.jobs), ["verify-compiled-cli", "verify-and-deploy"]);
  const compiled = workflow.jobs["verify-compiled-cli"];
  const protectedJob = workflow.jobs["verify-and-deploy"];
  assert.equal(compiled.if, firstAttempt);
  assert.equal(compiled.environment, undefined);
  assert.deepEqual(compiled.permissions, { contents: "read" });
  assert.deepEqual(compiled.strategy.matrix, { group: ["contracts", "analytics-public-profiles", "analytics-app-and-install-order"] });
  assert.equal(compiled["continue-on-error"], undefined);
  const fixture = compiled.steps.find(step => step.name === "Check generated certification fixture");
  assert.equal(fixture.run, "node scripts/qualify-certification-fixture.mjs clarity");
  assert.equal(fixture.if, "matrix.group == 'contracts'");
  assert.equal(fixture["continue-on-error"], undefined);
  const compiledTest = compiled.steps.find(step => step.name === "Test compiled CLI scope");
  assert.equal(compiledTest.if, undefined);
  assert.equal(compiledTest["continue-on-error"], undefined);
  assert.equal(compiledTest.env.EGERIA_CLI_TEST_SCOPE, "${{ matrix.group }}");
  assert.equal(compiledTest.run, "pnpm --filter @egeria-systems/cli run test");
  assert.doesNotMatch(JSON.stringify(compiled), /secrets\.|github\.token/u);
  assert.equal(protectedJob.if, firstAttempt);
  assert.deepEqual(protectedJob.needs, ["verify-compiled-cli"]);
  assert.deepEqual(protectedJob.environment, { name: "integration-test-deploy", url: "${{ vars.DEPLOY_URL }}" });
  assert.deepEqual(protectedJob.permissions, { actions: "read", contents: "read" });
  assert.equal(protectedJob["timeout-minutes"], 60);
  assert.equal(protectedJob.env.RECONCILIATION_EVIDENCE, "${{ inputs.reconciliation_evidence }}");
  assert.doesNotMatch(JSON.stringify(protectedJob.env), /runner\.|secrets\.|github\.token/u);

  const access = ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"];
  const deployment = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN"];
  const secrets = new Map([
    ["Validate protected inputs", access], ["Verify closed staging predecessor", deployment],
    ["Deploy closed Worker", deployment], ["Open protected Worker route", deployment], ["Verify protected readiness", access],
    ["Test protected Clarity journey", access], ["Close protected Worker route", deployment],
  ]);
  const preparation = parse(await readRepositoryFile(".github/actions/prepare-clarity-certification/action.yml"));
  const call = protectedJob.steps.find(step => step.name === "Prepare controlled Clarity candidate");
  assert.deepEqual(call, {
    name: "Prepare controlled Clarity candidate", uses: "./.github/actions/prepare-clarity-certification",
    with: { "project-id": "${{ vars.MICROSOFT_CLARITY_PROJECT_ID }}", authority: "manual" },
  });
  assert.doesNotMatch(JSON.stringify(preparation), /secrets\.|github\.token/u);
  const effectiveSteps = protectedJob.steps.flatMap(step => step === call ? preparation.runs.steps : [step]);
  const steps = Object.fromEntries(effectiveSteps.map(step => [step.name, step]));
  const order = [
    "Verify approved revision", "Set runner work paths", "Validate protected inputs", "Verify closed staging predecessor",
    "Prepare exact generated app", "Install generated dependencies", "Verify generated peer dependencies",
    "Audit generated dependencies", "Verify generated registry signatures", "Prepare staging artifact", "Test controlled preview",
    "Upload controlled Clarity preparation proof", "Deploy closed Worker",
    "Upload parked Worker identity", "Open protected Worker route", "Verify protected readiness", "Test protected Clarity journey",
    "Record protected browser outcomes", "Close protected Worker route", "Verify closed anonymous access", "Upload staging closure evidence",
    "Upload protected staging receipt", "Report protected traffic checkpoint",
  ];
  assert.deepEqual(effectiveSteps.map(step => step.name).filter(name => order.includes(name)), order);
  for (const step of effectiveSteps) {
    const serialized = JSON.stringify(step);
    const bindings = [...serialized.matchAll(/secrets\.([A-Z_]+)/gu)].map(([, key]) => key).sort();
    assert.deepEqual(bindings, [...(secrets.get(step.name) ?? [])].sort(), step.name);
    assert.equal(serialized.includes("github.token"),
      ["Verify closed staging predecessor", "Deploy closed Worker", "Open protected Worker route"].includes(step.name), step.name);
    assert.equal(step["continue-on-error"], undefined, step.name);
    if (secrets.has(step.name) && step.name !== "Close protected Worker route") assert.equal(step.if, undefined, step.name);
  }
  assert.equal(steps["Audit generated dependencies"].id, "generated-audit");
  assert.equal(steps["Audit generated dependencies"].run, 'pnpm --dir "$CERTIFICATION_ROOT" audit --audit-level moderate');
  assert.equal(steps["Prepare staging artifact"].env.CLARITY_GENERATED_AUDIT, "${{ steps.generated-audit.outcome }}");
  assert.equal(steps["Test controlled preview"].if, undefined);
  assert.equal(steps["Test controlled preview"].env.CLARITY_STAGING_MODE, "controlled");
  assert.equal(steps["Test controlled preview"].env.DEPLOY_URL, undefined);
  assert.equal(steps["Test protected Clarity journey"].env.CLARITY_STAGING_MODE, "live");
  assert.equal(steps["Test protected Clarity journey"].env.FORCE_COLOR, "0");
  for (const step of [steps["Test controlled preview"], steps["Test protected Clarity journey"]]) {
    assert.match(step.run, /clarity-provider\.spec\.ts --project=chromium --workers=1 --retries=0/u);
  }
  const deploy = steps["Deploy closed Worker"].run;
  assert.equal(protectedJob.defaults.run.shell, "bash");
  assert.match(deploy,
    /(?:^|\n)node scripts\/clarity-staging\.mjs verify-closed\n\(\s+unset CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_DEPLOY_API_TOKEN GITHUB_TOKEN[\s\S]+check:prepared-artifact verify staging[\s\S]+remote_main="\$\(git ls-remote --exit-code origin refs\/heads\/main\)"\s+test "\$remote_main" = "\$EXPECTED_REVISION"\$'\\t'refs\/heads\/main[\s\S]+opennextjs-cloudflare deploy --env staging --name integration-test-deploy[\s\S]+--x-provision=false --x-auto-create=false[\s\S]+clarity-staging\.mjs record/u);
  assert.match(deploy,
    /WRANGLER_DEPLOY_OUTPUT="\$EVIDENCE_DIRECTORY\/wrangler-deploy\.jsonl"\s+trap 'rm -f "\$DEPLOY_LOG" "\$WRANGLER_DEPLOY_LOG" "\$WRANGLER_DEPLOY_OUTPUT"' EXIT\s+unset GITHUB_TOKEN\s+if ! WRANGLER_LOG_PATH="\$WRANGLER_DEPLOY_LOG"[\s\\]+WRANGLER_OUTPUT_FILE_PATH="\$WRANGLER_DEPLOY_OUTPUT"/u);
  const failedRead = [
    "node() {",
    '  [[ "$*" == "scripts/clarity-staging.mjs verify-closed" ]] || return 98',
    '  printf "%s\\n" "worker-read"',
    "  return 19",
    "}",
    "git() { return 97; }",
    "pnpm() { return 96; }",
    deploy,
  ].join("\n");
  await assert.rejects(execFileAsync("/bin/bash", ["-e", "-o", "pipefail", "-c", failedRead], {
    env: { PATH: "/usr/bin:/bin" }, timeout: 5000,
  }), error => {
    assert.equal(error.code, 19);
    assert.equal(error.stdout, "worker-read\n");
    assert.equal(error.stderr, "");
    return true;
  });
  assert.equal(steps["Close protected Worker route"].if,
    "always() && (steps.open.outcome == 'success' || steps.open.outcome == 'failure' || steps.open.outcome == 'cancelled')");
  assert.equal(steps["Close protected Worker route"].env.CLARITY_ROUTE_OPEN_OUTCOME, "${{ steps.open.outcome }}");
  assert.equal(steps["Verify closed anonymous access"].if, "always() && steps.close.outcome == 'success'");
  assert.equal(steps["Upload staging closure evidence"].if, "always() && steps.closed_access.outcome == 'success'");
  assert.equal(steps["Upload protected staging receipt"].if, "success() && steps.browser_receipt.outcome == 'success' && steps.closed_access.outcome == 'success'");
  assert.equal(steps["Upload protected staging receipt"].id, "protected_receipt");
  const checkpoint = steps["Report protected traffic checkpoint"];
  assert.equal(checkpoint.if, "always() && (steps.protected_browser.outcome == 'success' || steps.protected_browser.outcome == 'failure' || steps.protected_browser.outcome == 'cancelled')");
  assert.equal(checkpoint.env.CLARITY_PROTECTED_RECEIPT_OUTCOME, "${{ steps.protected_receipt.outcome }}");
  assert.doesNotMatch(JSON.stringify(protectedJob.steps.filter(step => step.uses?.startsWith("actions/upload-artifact"))),
    /deploy\.log|browser\.log|browser-result\.json|test-results|playwright-report/u);
});

test("Clarity preflight rejects conflicting modes before the revision check", async () => {
  const workflow = parse(await readRepositoryFile(".github/workflows/clarity-staging-preflight-diagnostic.yml"));
  const check = workflow.jobs["inspect-preflight"].steps.find(step =>
    step.name === "Verify the approved revision and current main");
  const script = [
    "node() {",
    '  [[ "$*" == "scripts/verify-approved-revision.mjs" ]] || return 98',
    '  printf "%s\n" "checked revision"',
    "}",
    "git() {",
    '  [[ "$*" == "ls-remote --exit-code origin refs/heads/main" ]] || return 97',
    '  printf "%s\n" "checked main" >&2',
    '  printf "%s\trefs/heads/main\n" "$EXPECTED_REVISION"',
    "}",
    check.run,
  ].join("\n");
  const run = (tag, documents, trace = "false") => execFileAsync("/bin/bash", ["-e", "-o", "pipefail", "-c", script], {
    cwd: repositoryRoot, timeout: 5000,
    env: { PATH: "/usr/bin:/bin", EXPECTED_REVISION: "b".repeat(40),
      INSPECT_PROVIDER_TAG: tag, INSPECT_APPLICATION_DOCUMENTS: documents, INSPECT_WORKER_TRACE: trace },
  });

  await assert.rejects(run("true", "true"), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.equal(error.stderr, "Clarity diagnostic modes are mutually exclusive.\n");
    return true;
  });
  for (const tag of ["false", "true"]) {
    await assert.rejects(run(tag, "false", "true"), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.equal(error.stderr, "Clarity Worker trace requires document inspection without tag inspection.\n");
      return true;
    });
  }
  await assert.rejects(run("true", "true", "true"), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    return true;
  });
  for (const [tag, documents, trace] of [
    ["false", "false", "false"], ["true", "false", "false"], ["false", "true", "false"], ["false", "true", "true"],
  ]) {
    assert.deepEqual(await run(tag, documents, trace), { stdout: "checked revision\n", stderr: "checked main\n" });
  }
  assert.deepEqual(check.env, {
    INSPECT_PROVIDER_TAG: "${{ inputs.inspect_provider_tag }}",
    INSPECT_APPLICATION_DOCUMENTS: "${{ inputs.inspect_application_documents }}",
    INSPECT_WORKER_TRACE: "${{ inputs.inspect_worker_trace }}",
  });
  const job = workflow.jobs["inspect-preflight"];
  const traced = job.steps.find(step => step.id === "trace-documents");
  const reconcile = job.steps.find(step => step.run?.endsWith(" close-trace"));
  assert.ok(job.steps.indexOf(reconcile) > job.steps.indexOf(traced));
  assert.equal(reconcile["timeout-minutes"], 4);
  assert.equal(reconcile.if,
    "${{ always() && inputs.inspect_application_documents && !inputs.inspect_provider_tag && inputs.inspect_worker_trace && (steps.trace-documents.outcome == 'success' || steps.trace-documents.outcome == 'failure' || steps.trace-documents.outcome == 'cancelled') }}");
  assert.equal(reconcile.env.GITHUB_TOKEN, undefined);
  assert.equal(reconcile.env.CF_ACCESS_CLIENT_ID, undefined);
  assert.equal(reconcile.env.CF_ACCESS_CLIENT_SECRET, undefined);
});

test("Clarity keeps sanitized provider evidence through protected receipt publication", async (context) => {
  const workflow = parse(await readRepositoryFile(".github/workflows/clarity-certification.yml"));
  const steps = Object.fromEntries(workflow.jobs["verify-and-deploy"].steps.map(step => [step.name, step]));
  const denial = { preference: "denied", attempts: 0, cookieCount: 0 };
  const browser = {
    mode: "live", freshDenial: { ...denial, preference: "absent" }, persistedDenial: denial,
    grant: {
      preference: "granted", adStorageDenied: true, tagStatus: 200, sdkStatus: 200, collectionStatus: 204,
      cookies: [{ name: "_clck", scope: "exact-host", path: "/" }],
    },
    withdrawal: { ...denial, blockedBeforeReload: 0 },
  };
  const checkpoint = {
    mode: "live", lanes: { tag: 200, sdk: 200, collection: 204 },
    refusals: { applicationMethod: 0, applicationDiagnostic: 0, unsupportedRoute: 0, consentOrWindow: 0, budget: 0, providerTransport: 0 },
  };
  const revision = "5".repeat(40);
  for (const outcome of ["skipped", "failure", "success", "cancelled"]) {
    const runner = await mkdtemp(join(tmpdir(), "egeria-clarity-checkpoint-"));
    context.after(() => rm(runner, { recursive: true, force: true }));
    const directory = join(runner, "clarity-staging");
    await mkdir(directory);
    const browserResult = join(directory, "browser-result.json");
    const checkpointFile = browserResult + ".checkpoint";
    await writeFile(browserResult, JSON.stringify(browser));
    await writeFile(checkpointFile, JSON.stringify(checkpoint));
    const pendingFile = checkpointFile + ".pending";
    if (outcome === "cancelled") await writeFile(pendingFile, "incomplete diagnostic data");
    const env = {
      PATH: dirname(process.execPath) + ":/usr/bin:/bin",
      DEPLOY_URL: "https://integration-test-deploy.sample-stage.workers.dev",
      GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold",
      GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SHA: revision, EXPECTED_REVISION: revision, RUNNER_TEMP: runner, EVIDENCE_DIRECTORY: directory,
      GITHUB_RUN_ID: "991", SCOPE_SHA256: "d".repeat(64), ALLOW_SAME_REVISION: "false",
      PREDECESSOR_EVIDENCE: JSON.stringify({ runId: 990, headSha: "1".repeat(40), jobId: 989,
        parkedArtifact: { id: 988, sha256: "2".repeat(64) }, closureArtifact: { id: 987, sha256: "3".repeat(64) } }),
      CLARITY_PROTECTED_RECEIPT_OUTCOME: outcome,
    };
    const runStep = name => execFileAsync("/bin/bash", ["-e", "-c", steps[name].run], { cwd: repositoryRoot, env, timeout: 5000 });
    await runStep("Record protected browser outcomes");
    assert.deepEqual(JSON.parse(await readFile(join(directory, "browser-journey.json"), "utf8")), browser);
    await assert.rejects(access(browserResult), { code: "ENOENT" });
    assert.deepEqual(JSON.parse(await readFile(checkpointFile, "utf8")), checkpoint, outcome);
    if (outcome === "cancelled") {
      await assert.rejects(runStep("Report protected traffic checkpoint"), error => error.code === 1 &&
        error.stdout === "Clarity incomplete traffic checkpoint " + JSON.stringify(checkpoint) + "\n");
    } else {
      const { stdout } = await runStep("Report protected traffic checkpoint");
      assert.equal(stdout, outcome === "success" ? "" : "Clarity traffic checkpoint " + JSON.stringify(checkpoint) + "\n", outcome);
    }
    await assert.rejects(access(checkpointFile), { code: "ENOENT" });
    await assert.rejects(access(pendingFile), { code: "ENOENT" });
  }
});

test("Clarity streams only the exact pending markers and propagates browser failure", async (context) => {
  const workflow = parse(await readRepositoryFile(".github/workflows/clarity-certification.yml"));
  const browser = workflow.jobs["verify-and-deploy"].steps.find(step => step.name === "Test protected Clarity journey");
  const directory = await mkdtemp(join(tmpdir(), "egeria-clarity-browser-log-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const pnpm = join(directory, "pnpm");
  const resultPath = join(directory, "browser-result.json");
  const privateLog = join(directory, "browser.log");
  const markers = [
    "Clarity provider tag request unconfirmed",
    "Clarity provider sdk request unconfirmed",
    "Clarity provider collection request unconfirmed",
  ];
  const expectedOutput = markers.join("\n") + "\n";
  await writeFile(pnpm, String.raw`#!/bin/bash
    printf '%s\n' 'private-runner-value' 'Clarity provider tag request unconfirmed' \
      'Clarity provider tag request unconfirmed private-runner-value' 'Clarity provider sdk request unconfirmed' \
      'Clarity provider sdk request unconfirmed private-runner-value' 'Clarity provider collection request unconfirmed'
    printf '%s\n' 'private-browser-stderr' >&2
    exit "$BROWSER_TEST_EXIT"
  `, { mode: 0o700 });
  const runBrowser = exit => execFileAsync("/bin/bash", ["-e", "-o", "pipefail", "-c", browser.run], {
    env: {
      PATH: directory + ":/usr/bin:/bin", CERTIFICATION_ROOT: directory, EVIDENCE_DIRECTORY: directory,
      CLARITY_BROWSER_RESULT_PATH: resultPath, BROWSER_TEST_EXIT: String(exit),
    },
    timeout: 5000,
  });
  const { stdout, stderr } = await runBrowser(0);
  assert.equal(stdout, expectedOutput);
  assert.equal(stderr, "");
  await assert.rejects(access(privateLog), { code: "ENOENT" });

  await writeFile(resultPath, "synthetic stale receipt");
  await assert.rejects(runBrowser(17), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, expectedOutput);
    assert.equal(error.stderr, "Clarity protected browser verification failed.\n");
    return true;
  });
  await assert.rejects(access(privateLog), { code: "ENOENT" });
  await assert.rejects(access(resultPath), { code: "ENOENT" });
});

test("the Web3Forms deploy shell stops on tampered artifacts or stale main before any Worker write", async (context) => {
  const workflow = parse(await readRepositoryFile(".github/workflows/web3forms-certification.yml"));
  const deploy = workflow.jobs["verify-and-deploy"].steps.find(step => step.name === "Deploy closed Worker");
  const directory = await mkdtemp(join(tmpdir(), "egeria-web3forms-deploy-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const trace = join(directory, "trace");
  const artifact = join(directory, "artifact");
  const shellCommands = {
    node: String.raw`#!/bin/bash
      set -eu
      [[ "$1" == scripts/web3forms-staging.mjs ]]
      [[ "$CLOUDFLARE_DEPLOY_API_TOKEN" == synthetic ]]
      case "$2" in
        verify-closed) printf 'worker-read\n' >> "$WEB3FORMS_TEST_TRACE" ;;
        record) printf 'record\n' >> "$WEB3FORMS_TEST_TRACE" ;;
        *) exit 98 ;;
      esac
    `,
    git: String.raw`#!/bin/bash
      set -eu
      [[ "$*" == "ls-remote --exit-code origin refs/heads/main" ]]
      if printenv CLOUDFLARE_ACCOUNT_ID >/dev/null || printenv CLOUDFLARE_DEPLOY_API_TOKEN >/dev/null; then exit 97; fi
      printf 'main-read\n' >> "$WEB3FORMS_TEST_TRACE"
      printf '%s\trefs/heads/main\n' "$WEB3FORMS_TEST_REMOTE"
    `,
    pnpm: String.raw`#!/bin/bash
      set -eu
      [[ "$1" == --dir && "$2" == "$CERTIFICATION_ROOT/apps/web" ]]
      shift 2
      case "$*" in
        "run check:prepared-artifact verify staging $EXPECTED_REVISION --builder-generated=$GENERATED_REVISION")
          if printenv CLOUDFLARE_ACCOUNT_ID >/dev/null || printenv CLOUDFLARE_DEPLOY_API_TOKEN >/dev/null; then exit 97; fi
          printf 'artifact-check\n' >> "$WEB3FORMS_TEST_TRACE"
          read -r material < "$WEB3FORMS_TEST_ARTIFACT"
          if [[ "$material" != "verified bytes" ]]; then exit 23; fi
          ;;
        "exec opennextjs-cloudflare deploy --env staging --name integration-test-deploy -- --x-provision=false --x-auto-create=false")
          [[ "$CLOUDFLARE_API_TOKEN" == synthetic ]]
          printf 'deploy\n' >> "$WEB3FORMS_TEST_TRACE"
          ;;
        *) exit 98 ;;
      esac
    `,
  };
  for (const [command, script] of Object.entries(shellCommands)) {
    await writeFile(join(directory, command), script, { mode: 0o700 });
  }
  const revision = "a".repeat(40);
  const baseEnvironment = {
    PATH: directory + ":/usr/bin:/bin",
    EVIDENCE_DIRECTORY: directory,
    CERTIFICATION_ROOT: join(directory, "generated"),
    EXPECTED_REVISION: revision,
    GENERATED_REVISION: "c".repeat(40),
    CLOUDFLARE_ACCOUNT_ID: "synthetic",
    CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic",
    WEB3FORMS_TEST_TRACE: trace,
    WEB3FORMS_TEST_ARTIFACT: artifact,
  };
  for (const [contents, remote, status, expected] of [
    ["tampered bytes\n", revision, 23, ["worker-read", "artifact-check"]],
    ["verified bytes\n", "b".repeat(40), 1, ["worker-read", "artifact-check", "main-read"]],
    ["verified bytes\n", revision, 0, ["worker-read", "artifact-check", "main-read", "deploy", "record"]],
  ]) {
    await writeFile(trace, "");
    await writeFile(artifact, contents);
    const invocation = execFileAsync("/bin/bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", deploy.run], {
      cwd: directory, env: { ...baseEnvironment, WEB3FORMS_TEST_REMOTE: remote }, timeout: 5000,
    });
    if (status === 0) await invocation;
    else await assert.rejects(invocation, { code: status });
    assert.deepEqual((await readFile(trace, "utf8")).trimEnd().split("\n"), expected);
  }
});

test("Calendly uses one exact protected manual deployment through verified closure", async () => {
  const source = await readRepositoryFile(".github/workflows/booking-calendly-certification.yml");
  const policy = await readRepositoryFile("docs/governance/shared-test-deployment.md");
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs).sort(), ["analytics_cleanup_run_id", "analytics_exercise_run_id", "calendly_closed_run_id", "expected_revision"]);
  for (const [name, { type, required }] of Object.entries(inputs)) {
    assert.equal(type, "string");
    assert.equal(required, name === "expected_revision");
  }
  assert.deepEqual(workflow.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(workflow.concurrency, { group: "integration-test-deploy", "cancel-in-progress": false, queue: "max" });
  assert.deepEqual(Object.keys(workflow.jobs), ["verify-compiled-cli", "verify-and-deploy"]);
  const cliVerification = workflow.jobs["verify-compiled-cli"];
  const job = workflow.jobs["verify-and-deploy"];
  assert.equal(job.if, "github.repository == 'Egeria-Systems/egeria-scaffold' && github.ref == 'refs/heads/main' && github.run_attempt == '1'");
  assert.deepEqual(job.needs, ["verify-compiled-cli"]);
  assert.equal(job["timeout-minutes"], 60);
  assert.deepEqual(job.environment, { name: "integration-test-deploy", url: "${{ vars.DEPLOY_URL }}" });
  assert.equal(job.env.APPLICATION_ENVIRONMENT, "staging");
  assert.equal(job.env.DEPLOY_URL, job.env.NEXT_PUBLIC_SITE_URL);
  assert.doesNotMatch(JSON.stringify(job.env), /\$\{\{\s*runner\./u);

  const steps = Object.fromEntries(job.steps.map(step => [step.name, step]));
  const checkout = steps["Check out repository"];
  assert.equal(isPinnedGitHubActionReference(checkout.uses, "actions/checkout"), true);
  assert.deepEqual(checkout.with, { "fetch-depth": 0, ref: "${{ github.sha }}", "persist-credentials": false });
  assert.equal(isPinnedGitHubActionReference(steps["Set up pnpm and Node.js"].uses, "pnpm/setup"), true);
  assert.equal(steps["Verify approved revision"].run, "node scripts/verify-approved-revision.mjs");
  const compiledCliTest = "pnpm --filter @egeria-systems/cli run test";
  assert.equal(cliVerification.if, job.if);
  assert.equal(cliVerification["runs-on"], "ubuntu-24.04");
  assert.equal(cliVerification["timeout-minutes"], 45);
  assert.equal(cliVerification.environment, undefined);
  assert.equal(cliVerification.env, undefined);
  assert.equal(cliVerification["continue-on-error"], undefined);
  assert.deepEqual(cliVerification.permissions, { contents: "read" });
  assert.deepEqual(cliVerification.strategy, {
    "fail-fast": false,
    "max-parallel": 4,
    matrix: { group: ["contracts", "analytics", "contact", "booking-and-multilingual", "app-transitions", "foundation-optionals"] },
  });
  assert.deepEqual(cliVerification.steps, [
    checkout,
    steps["Set up pnpm and Node.js"],
    {
      name: "Verify approved revision",
      env: { EXPECTED_REVISION: "${{ inputs.expected_revision }}" },
      run: "node scripts/verify-approved-revision.mjs",
    },
    { name: "Install builder dependencies", run: "pnpm install --frozen-lockfile" },
    { name: "Build builder", run: "pnpm run build:builder" },
    {
      name: "Test compiled CLI scope",
      env: { EGERIA_CLI_TEST_SCOPE: "${{ matrix.group }}" },
      run: compiledCliTest,
    },
  ]);
  assert.ok(job.steps.every(step => step.run !== compiledCliTest));
  const predecessorInputs = {
    ANALYTICS_EXERCISE_RUN_ID: "${{ inputs.analytics_exercise_run_id }}",
    ANALYTICS_CLEANUP_RUN_ID: "${{ inputs.analytics_cleanup_run_id }}",
    CALENDLY_CLOSED_RUN_ID: "${{ inputs.calendly_closed_run_id }}",
  };
  for (const step of job.steps) {
    const boundInputs = Object.fromEntries(Object.entries(step.env ?? {}).filter(([key]) => Object.hasOwn(predecessorInputs, key)));
    assert.deepEqual(boundInputs, ["Validate protected inputs", "Verify closed staging predecessor"].includes(step.name) ? predecessorInputs : {});
  }
  assert.equal(steps["Verify closed staging predecessor"].run, "node scripts/booking-calendly-staging.mjs preflight");

  const ordered = [
    "Verify approved revision", "Validate protected inputs", "Verify closed staging predecessor",
    "Build builder", "Create fresh-added deployment candidate",
    "Test deployment candidate unit behavior", "Test deployment candidate component behavior",
    "Prepare staging artifact", "Verify prepared artifact before deployment", "Deploy closed Worker", "Upload parked Worker identity",
    "Open protected Worker route", "Verify protected readiness", "Test deployed Calendly behavior",
    "Close protected Worker route", "Verify closed anonymous access",
  ].map(name => job.steps.findIndex(step => step.name === name));
  assert.ok(ordered.every((position, index) => position >= 0 && (index === 0 || position > ordered[index - 1])));
  assert.match(steps["Create fresh-added deployment candidate"].run, /node scripts\/certify-booking-calendly\.mjs --output-root/u);
  assert.match(steps["Prepare staging artifact"].run, /check:prepared-artifact record staging/u);
  const verifyArtifact = steps["Verify prepared artifact before deployment"];
  assert.equal(verifyArtifact.env, undefined);
  assert.match(verifyArtifact.run, /check:prepared-artifact verify staging/u);
  const deploy = steps["Deploy closed Worker"].run;
  assert.match(deploy, /booking-calendly-staging\.mjs verify-closed\s+\(\s+unset CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_DEPLOY_API_TOKEN\s+remote_main="\$\(git ls-remote --exit-code origin refs\/heads\/main\)"/u);
  assert.match(deploy, /test "\$remote_main" = "\$EXPECTED_REVISION"\$'\\t'refs\/heads\/main\s+\)[\s\S]+deploy --env staging --name integration-test-deploy[\s\S]+--x-provision=false --x-auto-create=false/u);
  assert.doesNotMatch(deploy, /check:prepared-artifact/u);
  assert.doesNotMatch(deploy, credentialBoundPackageCommandPattern);
  const browser = steps["Test deployed Calendly behavior"].run;
  assert.match(browser, /test:e2e:deployed booking-calendly-provider\.spec\.ts[\s\S]+> "\$[A-Z_]+" 2>&1/u);
  assert.match(browser, /"fallbackApprovedUrlReturnedHtml":true/u);
  assert.doesNotMatch(browser, /cat |tee |continue-on-error/u);
  assert.equal(steps["Open protected Worker route"].id, "open");
  const close = steps["Close protected Worker route"];
  assert.match(close.if, /always\(\).*steps\.open\.outcome == 'success'.*steps\.open\.outcome == 'failure'.*steps\.open\.outcome == 'cancelled'/u);
  assert.equal(close.env.CALENDLY_ROUTE_OPEN_OUTCOME, "${{ steps.open.outcome }}");
  assert.equal(steps["Verify closed anonymous access"].if, "always() && steps.close.outcome == 'success'");
  assert.equal(steps["Verify closed anonymous access"].env, undefined);

  const boundary = (step, key, reference = key) => ({
    path: `jobs.verify-and-deploy.steps["${step}"].env.${key}`, reference: `secrets.${reference}`,
  });
  const controlPlane = step => ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN"].map(key => boundary(step, key));
  const access = step => ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"].map(key => boundary(step, key));
  assertWorkflowSecretBoundary(workflow, [
    boundary("Validate protected inputs", "CALENDLY_TEST_URL"),
    ...access("Validate protected inputs"),
    ...controlPlane("Verify closed staging predecessor"),
    boundary("Prepare staging artifact", "NEXT_PUBLIC_CALENDLY_URL", "CALENDLY_TEST_URL"),
    ...controlPlane("Deploy closed Worker"),
    ...controlPlane("Open protected Worker route"),
    ...access("Verify protected readiness"),
    boundary("Test deployed Calendly behavior", "CALENDLY_TEST_URL"),
    ...access("Test deployed Calendly behavior"),
    ...controlPlane("Close protected Worker route"),
  ]);

  const uploads = job.steps.filter(step => /actions\/upload-artifact@/u.test(step.uses ?? ""));
  assert.deepEqual(uploads.map(step => step.with.name), [
    "booking-calendly-parked-worker-identity",
    "booking-calendly-staging-closure",
    "booking-calendly-staging-receipt",
  ]);
  for (const step of uploads) {
    assert.equal(isPinnedGitHubActionReference(step.uses, "actions/upload-artifact"), true);
    assert.equal(step.with["if-no-files-found"], "error");
    assert.doesNotMatch(step.with.path, /test-results|playwright-report|\.log|\.open-next|\*/u);
  }
  assert.doesNotMatch(source, /check-hosted-eligibility|--calendly-url|--name test-deploy|provider token|wrangler delete|PLAYWRIGHT_DEPLOYED_URL/u);
  assert.match(policy, /\[Calendly exercise\]\(#protected-calendly-staging\)/u);
});

test("repository documentation has no broken local Markdown links", async () => {
  const repositoryPaths = await listRepositoryPaths({ root: repositoryRoot });
  const markdownFiles = listRepositoryMarkdownFiles(repositoryPaths);
  const brokenLinks = [];
  const persistenceGuide = "docs/application-persistence.md";
  const persistenceGuideTemplate = `packages/builder-core/templates/application-persistence/application-environments/target-validation/${persistenceGuide}`;

  async function checkLinks(markdownFile, root, sourcePaths, repositoryMarkdownPath) {
    const document = await readFile(markdownFile, "utf8");
    const links = document.matchAll(/\[[^\]]+\]\(([^)]+)\)/g);
    const isApplicationEnvironmentGuide =
      repositoryMarkdownPath === persistenceGuideTemplate ||
      /^packages\/builder-core\/templates\/[^/]+\/application-environments\/docs\/[^/]+\.md$/u.test(
        repositoryMarkdownPath,
      );

    for (const [, destination] of links) {
      if (
        destination.startsWith("#") ||
        destination.startsWith("https://") ||
        destination.startsWith("http://") ||
        destination.startsWith("mailto:")
      ) {
        continue;
      }

      const [path] = destination.split("#", 1);
      const decodedPath = decodeURI(path);
      // Candidate guides share docs/environments.md after template composition.
      const target =
        isApplicationEnvironmentGuide && decodedPath === "environments.md"
          ? resolve(
              repositoryRoot,
              "packages/builder-core/templates/common/docs/environments.md",
            )
          : resolve(dirname(markdownFile), decodedPath);

      if (!isInsideRepository(target, root)) {
        brokenLinks.push(
          `${repositoryMarkdownPath} -> ${destination} (outside repository)`,
        );
        continue;
      }

      const relativeTarget = relative(root, target).split(sep).join("/");
      const targetIsListed = sourcePaths.some(
        (sourcePath) =>
          sourcePath === relativeTarget ||
          sourcePath.startsWith(`${relativeTarget}/`),
      );
      if (!targetIsListed) {
        brokenLinks.push(
          `${repositoryMarkdownPath} -> ${destination} (not tracked)`,
        );
        continue;
      }

      try {
        await access(target);
      } catch {
        brokenLinks.push(
          `${repositoryMarkdownPath} -> ${destination}`,
        );
      }
    }
  }

  for (const markdownFile of markdownFiles) {
    const repositoryMarkdownPath = relative(repositoryRoot, markdownFile)
      .split(sep)
      .join("/");
    const fixture = generatedFixtureContracts.find(({ relativeRoot }) => repositoryMarkdownPath.startsWith(relativeRoot + "/"));
    if (fixture) {
      await checkLinks(markdownFile, resolve(repositoryRoot, fixture.relativeRoot), fixture.expectedFiles, repositoryMarkdownPath);
    } else {
      await checkLinks(markdownFile, repositoryRoot, repositoryPaths, repositoryMarkdownPath);
    }
  }

  assert.deepEqual(brokenLinks, []);
});

test("accepted app architecture keeps the public recipe convergent and Effect selective", async () => {
  const [
    convergentProfileAdr,
    effectRuntimeAdr,
    adrIndex,
    rootInstructions,
    builderInstructions,
    cliInstructions,
    architectureOverview,
    capabilityModel,
    enforcementMap,
    packageOwnership,
    sourcePlan,
    programRoadmap,
  ] = await Promise.all([
    readRepositoryFile("docs/adr/0013-convergent-app-profile.md"),
    readRepositoryFile(
      "docs/adr/0014-selective-effect-application-runtime.md",
    ),
    readRepositoryFile("docs/adr/README.md"),
    readRepositoryFile("AGENTS.md"),
    readRepositoryFile("packages/builder-core/AGENTS.md"),
    readRepositoryFile("apps/cli/AGENTS.md"),
    readRepositoryFile("docs/architecture/overview.md"),
    readRepositoryFile("docs/architecture/capability-model.md"),
    readRepositoryFile("docs/architecture/enforcement-map.md"),
    readRepositoryFile("docs/architecture/package-ownership.md"),
    readRepositoryFile(
      "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
    ),
    readRepositoryFile("docs/roadmaps/program-roadmap.md"),
  ]);

  for (const [document, identifier, fileName, decision] of [
    [
      convergentProfileAdr,
      "ADR-0013",
      "0013-convergent-app-profile.md",
      "Convergent app profile",
    ],
    [
      effectRuntimeAdr,
      "ADR-0014",
      "0014-selective-effect-application-runtime.md",
      "Selective Effect application runtime",
    ],
  ]) {
    assert.match(document, new RegExp(`^# ${identifier}: ${decision}$`, "m"));
    assert.match(document, /^\*\*Status:\*\* Accepted$/m);
    assert.match(document, /^\*\*Date:\*\* 2026-09-05$/m);
    assert.match(
      adrIndex,
      new RegExp(
        `^\\| \\[${identifier}\\]\\(${fileName}\\) \\| ${decision} \\| Accepted \\| 2026-09-05 \\|$`,
        "m",
      ),
    );
  }

  assert.match(
    convergentProfileAdr,
    /app@0\.1\.0 = app-foundation@0\.1\.0 \+ site-routing@0\.4\.0/u,
  );
  assert.match(
    convergentProfileAdr,
    /complete production-site experience[\s\S]+content[\s\S]+navigation[\s\S]+contact[\s\S]+accessibility[\s\S]+visual/iu,
  );
  for (const optionalSubset of [
    "none",
    "booking-calendly",
    "multilingual",
    "analytics",
    "booking-calendly + multilingual",
    "booking-calendly + analytics",
    "multilingual + analytics",
    "booking-calendly + multilingual + analytics",
  ]) {
    assert.match(
      convergentProfileAdr,
      new RegExp(`^${escapeRegularExpression(optionalSubset)}$`, "m"),
    );
  }
  assert.match(
    convergentProfileAdr,
    /portfolio@0\.10\.0 -> app@0\.1\.0/iu,
  );
  assert.match(convergentProfileAdr, /site@0\.11\.0 -> app@0\.1\.0/iu);
  assert.match(
    convergentProfileAdr,
    /preserve[\s\S]+create[\s\S]+replace[\s\S]+migrate structurally[\s\S]+refuse/iu,
  );
  assert.match(
    convergentProfileAdr,
    /no transition action deletes a UI or content file/iu,
  );
  assert.match(
    convergentProfileAdr,
    /supersedes only[\s\S]+ADR-0001[\s\S]+future default-app recipe sentence/iu,
  );
  assert.doesNotMatch(
    convergentProfileAdr,
    /supersedes ADR-0001(?:\s|\.)/iu,
  );

  assert.match(effectRuntimeAdr, /effect@4\.0\.0-rc\.112/u);
  assert.match(
    effectRuntimeAdr,
    /direct[\s\S]+exactly pinned[\s\S]+ordinary generated-app dependency/iu,
  );
  assert.match(
    effectRuntimeAdr,
    /application[\s\S]+infrastructure[\s\S]+composition[\s\S]+delivery[\s\S]+server/iu,
  );
  assert.match(
    effectRuntimeAdr,
    /builder-core[\s\S]+CLI[\s\S]+domain[\s\S]+presentation[\s\S]+client[\s\S]+content[\s\S]+Effect-free/iu,
  );
  assert.match(
    effectRuntimeAdr,
    /no[\s\S]+wrapper[\s\S]+new package[\s\S]+effect\/unstable\//iu,
  );
  assert.match(
    effectRuntimeAdr,
    /RequestContext[\s\S]+plain readonly value[\s\S]+explicitly[\s\S]+not[\s\S]+FiberRef[\s\S]+AsyncLocalStorage/iu,
  );
  assert.match(
    effectRuntimeAdr,
    /BuildInformationReader[\s\S]+application-owned[^\n]+Context\.Service[\s\S]+Cloudflare[\s\S]+in-memory[\s\S]+Layers/iu,
  );
  assert.match(effectRuntimeAdr, /Effect\.runPromiseExit[\s\S]+exactly once/iu);
  assert.match(
    effectRuntimeAdr,
    /defect[\s\S]+interruption[\s\S]+BuildInformationUnavailable[\s\S]+unrecognized or mixed/iu,
  );
  assert.match(
    effectRuntimeAdr,
    /native[^\n]+DOMException[\s\S]+AbortError[\s\S]+no custom abort/iu,
  );
  assert.match(
    effectRuntimeAdr,
    /deployment-cloudflare[\s\S]+sole owner[\s\S]+enable_request_signal/iu,
  );
  assert.match(
    effectRuntimeAdr,
    /fiber and response path[\s\S]+not cancellation of already-started provider work/iu,
  );
  assert.match(effectRuntimeAdr, /no retry/iu);

  const canonicalArchitecture = [
    architectureOverview,
    capabilityModel,
    enforcementMap,
    packageOwnership,
    sourcePlan,
    programRoadmap,
  ].join("\n");
  assert.match(
    canonicalArchitecture,
    /builder-kernel[\s\S]+pnpm-lock\.yaml[\s\S]+\.egeria\/project\.yaml[\s\S]+\.egeria\/state\.json[\s\S]+\.egeria\/migrations\.jsonl/iu,
  );
  assert.match(
    capabilityModel,
    /retained app-foundation certification subject set[\s\S]+parallel implementation exception/iu,
  );
  assert.match(
    capabilityModel,
    /^\| `app-foundation` \| `hybrid` \| `repository-stateful` \| `reviewed` \| default: app, authenticated-app; dependency-only: portfolio, site \|/mu,
  );
  assert.match(
    architectureOverview,
    /app-foundation@0\.1\.0[\s\S]+shared project\/state parsing[\s\S]+generated server runtime[\s\S]+state-last new-directory generation/iu,
  );
  assert.match(
    capabilityModel,
    /Runtime status:[^\n]+schema-2 source candidate[^\n]+fourteen admission descriptors[^\n]+current environment generation[^\n]+pending acceptance/iu,
  );
  const completedRemovalGuardStage = ["P", "3", "C"].join("");
  const appFoundationStage = ["P", "4"].join("");
  assert.match(
    architectureOverview,
    new RegExp(
      `At that historical boundary, ${completedRemovalGuardStage} became the next eligible phase[\\s\\S]+${completedRemovalGuardStage} is now complete, and ${appFoundationStage} is the next eligible phase`,
      "iu",
    ),
  );
  assert.match(
    architectureOverview,
    /no database[^.]+queue[^.]+identity[^.]+payments[^.]+invented (?:business )?CRUD/iu,
  );
  assert.match(
    enforcementMap,
    /exact app recipe[\s\S]+Effect boundary[\s\S]+Cause[\s\S]+cancellation[\s\S]+enable_request_signal[\s\S]+lockfile[\s\S]+optional[\s\S]+transition[\s\S]+visual[\s\S]+claim/iu,
  );
  assert.match(
    enforcementMap,
    /INV-APP-ARCHITECTURE[^\n]+implemented[^\n]+shared app project\/state parsing[^\n]+runtime\/test templates[^\n]+conditional whole-Worker verification[^\n]+app optional-capability addition\/removal with exact Worker receipts[^\n]+incoming app transition planning and state-last execution across eight optional subsets per current edge[^\n]+thin CLI app creation and incoming-transition exposure[^\n]+immutable app fixtures[^\n]+certification execution remains a later gate/iu,
  );
  assert.match(
    packageOwnership,
    /effect@4\.0\.0-rc\.112[\s\S]+ordinary generated-app dependency[\s\S]+builder-core[\s\S]+CLI[\s\S]+Effect-free[\s\S]+no new public package/iu,
  );
  assert.match(
    packageOwnership,
    /fourteen admission capability descriptors[^\n]+three generation recipes[^\n]+app@0\.2\.7[^\n]+require separate certification/iu,
  );
  assert.match(
    programRoadmap,
    /Accepted predecessor:[^\n]+activates exact app addition\/removal for Calendly, multilingual, and analytics through the existing planners and state-last executors[^\n]+preserves the accepted Effect runtime[^\n]+whole-Worker verification receipt/iu,
  );
  assert.match(
    programRoadmap,
    /\*\*Stop gate:\*\* Complete every subject's required evidence and review[^\n]+all-certified machine closure check[^\n]+explicit phase acceptance[^\n]+Local execution[^\n]+implementation closeout[^\n]+historical certification[^\n]+passing image comparisons alone cannot satisfy the closure gate[^\n]+separate exact-manifest human approval/iu,
  );
  assert.match(
    convergentProfileAdr,
    /This ADR owns the exact app recipe and transition decisions\.[\s\S]+ADR-0001 continues to own materialization and installed-manifest authority\.[\s\S]+enforcement map owns the actual and planned gate mapping/iu,
  );
  assert.match(
    effectRuntimeAdr,
    /This ADR owns the exact runtime decision\.[\s\S]+enforcement map owns the actual and planned gate mapping/iu,
  );
  assert.match(
    rootInstructions,
    /Builder-core supports `app@0\.3\.0` project\/state parsing, rendering, and state-last new-directory generation[\s\S]+exact optional-capability addition\/removal[\s\S]+CLI, transition, immutable-fixture, and remaining certification boundaries/iu,
  );
  for (const instructions of [builderInstructions, cliInstructions]) {
    assert.match(
      instructions,
      /(?:shared profile\/project\/state contracts|shared profile\/state contracts)[\s\S]+app[\s\S]+Keep Effect out/iu,
    );
  }
  assert.match(
    rootInstructions,
    /Direct adoption or use of `fast-check`[\s\S]+Audited transitive dependencies of a separately approved package do not authorize direct imports or property testing/iu,
  );
  assert.doesNotMatch(
    canonicalArchitecture,
    /(?:app runtime|app profile|Effect runtime) (?:is|is now) (?:complete|implemented|executable)/iu,
  );
});

const acceptedAdrs = [
  ["0001-materialized-profile-recipes.md", "ADR-0001"],
  ["0002-capability-delivery-and-state.md", "ADR-0002"],
  ["0003-hybrid-ownership.md", "ADR-0003"],
  ["0004-cloudflare-isolation.md", "ADR-0004"],
  ["0005-evidence-driven-package-extraction.md", "ADR-0005"],
  ["0006-egeria-state-files.md", "ADR-0006"],
  ["0007-transactional-repository-migrations.md", "ADR-0007"],
  ["0008-copy-externalization.md", "ADR-0008"],
  ["0009-accessibility-evidence-and-claims.md", "ADR-0009"],
  ["0010-analytics-and-observability.md", "ADR-0010"],
  ["0011-github-actions-deployment-authority.md", "ADR-0011"],
  ["0012-purpose-based-analytics-consent.md", "ADR-0012"],
  ["0013-convergent-app-profile.md", "ADR-0013", "2026-09-05"],
  [
    "0014-selective-effect-application-runtime.md",
    "ADR-0014",
    "2026-09-05",
  ],
  ["0015-vitest-five-generation.md", "ADR-0015", "2026-09-12"],
];

function escapeRegularExpression(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function validateAcceptedAdr({
  document,
  fileName,
  identifier,
  index,
  acceptedDate = "2026-08-04",
}) {
  const problems = [];

  if (!document.startsWith(`# ${identifier}: `)) {
    problems.push("document identifier does not match its file contract");
  }

  const statusLines = [...document.matchAll(/^\*\*Status:\*\* (.+)$/gm)];
  const dateLines = [...document.matchAll(/^\*\*Date:\*\* (.+)$/gm)];

  if (statusLines.length !== 1 || statusLines[0][1] !== "Accepted") {
    problems.push("document must declare Accepted exactly once");
  }

  if (dateLines.length !== 1 || dateLines[0][1] !== acceptedDate) {
    problems.push("document must declare the accepted date exactly once");
  }

  const headings = ["Context", "Decision", "Consequences", "Enforcement"];
  const headingPositions = [];

  for (const heading of headings) {
    const marker = `\n## ${heading}\n`;
    const position = document.indexOf(marker);

    if (position === -1 || position !== document.lastIndexOf(marker)) {
      problems.push(`${heading} must appear exactly once`);
      continue;
    }

    headingPositions.push(position);

    const bodyStart = position + marker.length;
    const nextHeading = document.indexOf("\n## ", bodyStart);
    const body = document.slice(
      bodyStart,
      nextHeading === -1 ? document.length : nextHeading,
    );

    if (body.trim().length === 0) {
      problems.push(`${heading} must not be empty`);
    }
  }

  if (
    headingPositions.length === headings.length &&
    headingPositions.some(
      (position, index) => index > 0 && position < headingPositions[index - 1],
    )
  ) {
    problems.push("decision sections are out of order");
  }

  const escapedIdentifier = escapeRegularExpression(identifier);
  const escapedFileName = escapeRegularExpression(fileName);
  const identifierLinks = index.match(
    new RegExp(`\\[${escapedIdentifier}\\]\\(`, "g"),
  );
  const acceptedRow = new RegExp(
    `^\\| \\[${escapedIdentifier}\\]\\(${escapedFileName}\\) \\| [^|\\n]+ \\| Accepted \\| ${escapeRegularExpression(acceptedDate)} \\|$`,
    "m",
  );

  if ((identifierLinks?.length ?? 0) !== 1 || !acceptedRow.test(index)) {
    problems.push("index must contain one matching Accepted row");
  }

  return problems;
}

test("the ADR validator rejects non-authoritative decision records", () => {
  const problems = validateAcceptedAdr({
    document: `# ADR-9999: Invalid example

**Status:** Accepted

**Date:** 2026-08-04

## Decision

Decision appears before an empty context.

## Context

## Consequences

Consequences exist.

## Enforcement

Enforcement exists.
`,
    fileName: "9999-invalid-example.md",
    identifier: "ADR-9999",
    index: "| [ADR-9999](9999-invalid-example.md) | Invalid | Proposed | 2026-08-04 |",
  });

  assert.ok(problems.length >= 3);
});

const capabilityIdentifiers = [
  "standards",
  "content-files",
  "section-composition",
  "deployment-cloudflare",
  "observability",
  "booking-calendly",
  "site-routing",
  "app-foundation",
  "application-persistence",
  "contact-form-web3forms",
  "transactional-email-resend",
  "background-job-delivery",
  "durable-contact-submissions",
  "multilingual",
  "analytics",
  "cms-payload",
  "identity-core",
  "identity-google",
  "protected-area",
  "account-profile",
  "support-console",
  "identity-2fa",
  "identity-passkeys",
  "payments-stripe",
  "booking-webhooks",
];

test("the documented capability catalog uses the normalized contract", async () => {
  const [document, builderInstructions] = await Promise.all([
    readRepositoryFile("docs/architecture/capability-model.md"),
    readRepositoryFile("packages/builder-core/AGENTS.md"),
  ]);
  const descriptorMatch = document.match(
    /interface CapabilityDescriptor \{([\s\S]*?)\n\}/,
  );
  assert.ok(descriptorMatch, "capability descriptor contract is missing");
  assert.match(descriptorMatch[1], /^  version: string;$/m);
  assert.doesNotMatch(descriptorMatch[1], /^  schemaVersion: string;$/m);

  const catalog = document
    .split("## Initial catalog\n", 2)[1]
    .split("## Independent and conditional behavior", 1)[0];
  const capabilityRows = catalog
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );

  assert.deepEqual(
    capabilityRows.map(([identifier]) => identifier.slice(1, -1)),
    capabilityIdentifiers,
  );

  const observabilityRow = capabilityRows.find(
    ([identifier]) => identifier === "`observability`",
  );
  assert.notEqual(observabilityRow, undefined);
  assert.equal(
    observabilityRow[5],
    "`content-files`, `deployment-cloudflare`, `section-composition`",
  );

  const allowedProfiles = new Set([
    "portfolio",
    "site",
    "app",
    "authenticated-app",
  ]);
  const allowedDeliveryModes = new Set([
    "package-backed",
    "source-generated",
    "hybrid",
  ]);
  const allowedStateClassifications = new Set([
    "stateless",
    "repository-stateful",
    "external-stateful",
    "persistent-data",
  ]);
  const allowedRemovalPolicies = new Set([
    "automatic",
    "reviewed",
    "export-and-remove",
    "eject-only",
    "unsupported",
  ]);

  for (const row of capabilityRows) {
    assert.equal(row.length, 6, `${row[0]} has an incomplete catalog row`);

    const [
      identifier,
      deliveryMode,
      stateClassifications,
      removalPolicy,
      profileInclusion,
      dependencies,
    ] = row;
    const states = [...stateClassifications.matchAll(/`([^`]+)`/g)].map(
      ([, state]) => state,
    );

    assert.ok(
      allowedDeliveryModes.has(deliveryMode.slice(1, -1)),
      `${identifier} has an invalid delivery mode: ${deliveryMode}`,
    );
    assert.ok(states.length > 0, `${identifier} has no state classification`);
    assert.equal(
      new Set(states).size,
      states.length,
      `${identifier} repeats a state classification`,
    );
    assert.ok(
      states.every((state) => allowedStateClassifications.has(state)),
      `${identifier} has an invalid state classification`,
    );
    assert.ok(
      !states.includes("stateless") || states.length === 1,
      `${identifier} combines stateless with another classification`,
    );
    assert.ok(
      allowedRemovalPolicies.has(removalPolicy.slice(1, -1)),
      `${identifier} has an invalid removal policy: ${removalPolicy}`,
    );
    assert.ok(dependencies.length > 0, `${identifier} has no dependency entry`);

    const inclusions = profileInclusion.split("; ");
    const includedProfiles = [];

    assert.ok(inclusions.length > 0, `${identifier} has no profile inclusion`);

    for (const inclusion of inclusions) {
      const match = /^(default|optional|dependency-only): (.+)$/.exec(inclusion);

      assert.ok(
        match,
        `${identifier} has invalid profile inclusion: ${inclusion}`,
      );

      for (const profile of match[2].split(", ")) {
        assert.ok(
          allowedProfiles.has(profile),
          `${identifier} names an unknown profile: ${profile}`,
        );
        includedProfiles.push(profile);
      }
    }

    assert.equal(
      new Set(includedProfiles).size,
      includedProfiles.length,
      `${identifier} repeats a profile inclusion`,
    );
  }
  assert.match(
    builderInstructions,
    /schema-2 contracts[^\n]+fourteen-capability admission catalog[^\n]+actual installed tuples[\s\S]+Shared profile\/project\/state contracts[\s\S]+optional-capability addition\/removal[\s\S]+Incoming app planning and execution follow only the exact edges/iu,
  );
});

test("capability delivery requires a separately planned certification task", async () => {
  const [
    sourcePlan,
    programRoadmap,
    reviewProtocol,
    enforcementMap,
    architectureOverview,
  ] =
    await Promise.all([
      readRepositoryFile(
        "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
      ),
      readRepositoryFile("docs/roadmaps/program-roadmap.md"),
      readRepositoryFile("docs/governance/review-and-contribution.md"),
      readRepositoryFile("docs/architecture/enforcement-map.md"),
      readRepositoryFile("docs/architecture/overview.md"),
    ]);
  const clientReadyPhase = compactLabel("P", "2");
  const lifecyclePhase = compactLabel("P", "3");
  const appFoundationPhase = compactLabel("P", "4");
  const initialCertificationTask = namedLabel("Task", "5B");
  const historicalCertificationTask = namedLabel("Task", "6B");
  const preparationGate = namedLabel("Gate", "1");

  assert.match(
    sourcePlan,
    /^### Capability implementation and certification task pair$/m,
  );
  const sourceTaskPair = sourcePlan
    .split("### Capability implementation and certification task pair\n", 2)[1]
    .split("Certification is introduced in stages:", 1)[0];
  assert.ok(sourceTaskPair, "source-plan task-pair contract is missing");
  assert.match(
    sourceTaskPair,
    /every new or materially changed executable capability[\s\S]+separate capability-certification task/i,
  );
  assert.match(
    sourceTaskPair,
    /implementation approval does not imply certification[\s\S]+cannot close[\s\S]+advertised as certified/i,
  );
  assert.match(
    sourceTaskPair,
    /repository-owned certification coverage registry[\s\S]+executable capability identifier[\s\S]+planned/i,
  );
  assert.match(
    sourceTaskPair,
    /descriptor-admission gate[\s\S]+pending certification record[\s\S]+linked to[\s\S]+separate certification task/i,
  );
  assert.match(
    sourceTaskPair,
    /certification subject[\s\S]+descriptor version[\s\S]+behavior-contract digest/i,
  );
  assert.match(
    sourceTaskPair,
    /material change[\s\S]+replaces[\s\S]+certified record[\s\S]+new task-linked pending record/i,
  );
  assert.match(
    sourceTaskPair,
    /phase and release closure gate[\s\S]+rejects[\s\S]+not certified/i,
  );
  assert.match(
    sourceTaskPair,
    new RegExp(
      `backfill-pending[^.]+${escapeRegularExpression(lifecyclePhase)}`,
      "i",
    ),
  );
  assert.match(
    sourceTaskPair,
    new RegExp(
      `backfill-pending[\\s\\S]+exempt from ${escapeRegularExpression(clientReadyPhase)} closure[\\s\\S]+${escapeRegularExpression(lifecyclePhase)} closure[\\s\\S]+rejects`,
      "i",
    ),
  );

  const clientReadySection = programRoadmap
    .split(`## ${clientReadyPhase} — Client-ready portfolio\n`, 2)[1]
    .split(`## ${lifecyclePhase} — Transactional lifecycle`, 1)[0];
  assert.ok(clientReadySection, "client-ready roadmap section is missing");
  assert.match(
    clientReadySection,
    new RegExp(
      `${escapeRegularExpression(initialCertificationTask)}[^#]+booking-calendly`,
      "i",
    ),
  );
  assert.match(
    clientReadySection,
    new RegExp(
      `${escapeRegularExpression(historicalCertificationTask)}[^#]+observability@0\\.2\\.0`,
      "i",
    ),
  );
  assert.match(
    clientReadySection,
    /observability@0\.2\.0[^#]+certified[^#]+cleanup-recovery[^#]+not claimed[^#]+retained-resource disposition/iu,
  );
  assert.match(
    clientReadySection,
    /393225988aaed173e21dc547e69ff5b03305cf93[^#]+integrated[^#]+d543de78d8e1c238a499aeba5e315f4db724dd1b/iu,
  );
  assert.match(
    clientReadySection,
    /observability@0\.3\.0[^#]+certified[^#]+fresh-scaffold[^#]+deployed-application[^#]+cleanup-recovery[^#]+bdcc55f1bfa6eca392ce3e36bdc35adb6f085bad[^#]+31925083913[^#]+31925927776/iu,
  );
  assert.match(
    architectureOverview,
    /observability@0\.3\.0[^.]+certified[^.]+fresh-scaffold[^.]+deployed-application[^.]+cleanup-recovery[^.]+bdcc55f1bfa6eca392ce3e36bdc35adb6f085bad/iu,
  );
  const lifecycleSection = programRoadmap
    .split(`## ${lifecyclePhase} — Transactional lifecycle\n`, 2)[1]
    .split("## Capability delivery task pair", 1)[0];
  assert.ok(lifecycleSection, "lifecycle roadmap section is missing");
  assert.match(
    lifecycleSection,
    /coverage backfill[^#]+existing executable capabilities/i,
  );
  assert.match(
    lifecycleSection,
    /unchanged valid evidence[\s\S]+without repeating expensive checks/i,
  );
  assert.match(
    lifecycleSection,
    /closure rejects[\s\S]+backfill-pending/i,
  );
  const programTaskPair = programRoadmap
    .split("## Capability delivery task pair\n", 2)[1]
    .split(`## ${appFoundationPhase} — App foundation`, 1)[0];
  assert.ok(programTaskPair, "program task-pair contract is missing");
  assert.match(
    programTaskPair,
    /every new or materially changed executable capability[\s\S]+implementation task[\s\S]+certification task/i,
  );
  assert.match(
    programTaskPair,
    /local runtime evidence remains separate from protected-staging and provider outcomes[\s\S]+external action requires separate authorization/i,
  );
  assert.match(
    programTaskPair,
    /descriptor version or behavior-contract digest[\s\S]+material change[\s\S]+new task-linked pending record/i,
  );

  assert.match(reviewProtocol, /^## Capability-certification planning$/m);
  const planningSection = reviewProtocol
    .split("## Capability-certification planning\n", 2)[1]
    .split("## Builder-repository development boundary", 1)[0];
  assert.ok(planningSection, "certification-planning protocol is missing");
  assert.match(
    planningSection,
    new RegExp(
      `${escapeRegularExpression(preparationGate)}[^\n]+step-by-step human-prerequisite runbook`,
      "i",
    ),
  );
  assert.match(
    planningSection,
    /account owner[\s\S]+account type[\s\S]+subscription tier[\s\S]+sandbox or test environment/i,
  );
  assert.match(
    planningSection,
    /resource[\s\S]+least-privilege permissions or roles/i,
  );
  assert.match(
    planningSection,
    /credential names[\s\S]+scopes[\s\S]+lifetime[\s\S]+rotation[\s\S]+storage location[\s\S]+without recording values/i,
  );
  assert.match(
    planningSection,
    /callback[\s\S]+webhook[\s\S]+redirect[\s\S]+domain[\s\S]+allowlist/i,
  );
  assert.match(
    planningSection,
    /synthetic identities and data[\s\S]+readiness preflight[\s\S]+bounded polling[\s\S]+rate limits[\s\S]+quotas[\s\S]+possible spend[\s\S]+retention/i,
  );
  assert.match(
    planningSection,
    /step-by-step cleanup[\s\S]+resource deletion[\s\S]+credential revocation or rotation[\s\S]+rollback[\s\S]+recovery/i,
  );
  assert.match(
    planningSection,
    /owner of every action[\s\S]+automation boundary[\s\S]+explicit approval checkpoint/i,
  );
  assert.match(
    planningSection,
    /local controlled-dependency tests[\s\S]+protected-staging or provider journey/i,
  );
  assert.match(
    planningSection,
    /no human setup is required[\s\S]+external action remains separately authorized/i,
  );

  assert.match(
    enforcementMap,
    /INV-CAPABILITY-CERTIFICATION[^\n]+actual tracked registry coverage[^\n]+exact current subjects[^\n]+registry records current status and accepted evidence[^\n]+historical receipts[^\n]+prior descriptor digests/i,
  );
  assert.match(
    enforcementMap,
    /INV-CAPABILITY-CERTIFICATION[^\n]+check:private-capability-certification[^\n]+private-workflow-artifacts\.test\.mjs/i,
  );
  assert.match(
    enforcementMap,
    /INV-APP-ARCHITECTURE[^\n]+runtime[^\n]+certification execution remains a later gate/i,
  );
  assert.doesNotMatch(enforcementMap, /legacy-backfill-exempt/iu);
});

test("client-required public-site work is relocated after lifecycle without requirement loss", async () => {
  const [sourcePlan, programRoadmap, overview, capabilityModel, enforcementMap, analyticsAdr] =
    await Promise.all([
      readRepositoryFile(
        "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
      ),
      readRepositoryFile("docs/roadmaps/program-roadmap.md"),
      readRepositoryFile("docs/architecture/overview.md"),
      readRepositoryFile("docs/architecture/capability-model.md"),
      readRepositoryFile("docs/architecture/enforcement-map.md"),
      readRepositoryFile("docs/adr/0010-analytics-and-observability.md"),
    ]);
  const lifecyclePhase = compactLabel("P", "3");
  const clientExpansionPhase = compactLabel("P", "3", "B");
  const referenceHardeningPhase = compactLabel("P", "3", "C");
  const appFoundationPhase = compactLabel("P", "4");
  const portfolioBaselinePhase = compactLabel("P", "2");
  const multilingualSlot = compactLabel("P", "5", "A");
  const analyticsSlot = compactLabel("P", "5", "B");

  const roadmapPortfolio = programRoadmap
    .split(`## ${portfolioBaselinePhase} — Client-ready portfolio\n`, 2)[1]
    .split(`## ${lifecyclePhase} — Transactional lifecycle`, 1)[0];
  const sourceExpansion = sourcePlan
    .split(
      `#### ${clientExpansionPhase} — Client-required public-site expansion\n`,
      2,
    )[1]
    .split(
      `#### ${referenceHardeningPhase} — Automated removal-reference hardening`,
      1,
    )[0];
  const roadmapExpansion = programRoadmap
    .split(`## ${clientExpansionPhase} — Client-required public-site expansion\n`, 2)[1]
    .split(
      `## ${referenceHardeningPhase} — Automated removal-reference hardening`,
      1,
    )[0];

  assert.ok(roadmapPortfolio, "portfolio baseline roadmap section is missing");
  assert.doesNotMatch(roadmapPortfolio, /urgent first-client milestone/iu);
  assert.match(
    roadmapExpansion,
    /first client-ready milestone[\s\S]+representative synthetic client journey/iu,
  );
  assert.match(
    roadmapExpansion,
    /\*\*Stop gate:\*\*[\s\S]+production `site`[\s\S]+independent multilingual and analytics[\s\S]+combined representative synthetic client journey[\s\S]+retained migration fixture[\s\S]+before app-foundation/iu,
  );

  for (const section of [sourceExpansion, roadmapExpansion]) {
    assert.ok(section, "client-required public-site expansion is missing");
    assert.match(section, /production-complete `site` profile/iu);
    assert.match(section, /`multilingual`[\s\S]+independently selectable/iu);
    assert.match(
      section,
      /`analytics`[\s\S]+independently selectable[\s\S]+provider-neutral consent/iu,
    );
    assert.match(
      section,
      /capability implementation task[\s\S]+separate capability-certification task/iu,
    );
    assert.match(
      section,
      /representative synthetic client journey[\s\S]+derived from real engagement needs[\s\S]+generated[\s\S]+retained as migration evidence/iu,
    );
    assert.match(section, /operator-owned non-production accounts/iu);
    assert.match(
      section,
      /no actual client identity[\s\S]+content[\s\S]+approval[\s\S]+domain[\s\S]+account/iu,
    );
    assert.match(
      section,
      /does not establish[\s\S]+production deployment[\s\S]+provider certification[\s\S]+French certification[\s\S]+WCAG conformance[\s\S]+legal or privacy compliance[\s\S]+production readiness/iu,
    );
    assert.match(section, /no composite[\s\S]+profile[\s\S]+capability/iu);
    assert.match(section, /relocation ledger/iu);
    assert.match(
      section,
      new RegExp(
        `${escapeRegularExpression(multilingualSlot)}[\\s\\S]+${escapeRegularExpression(analyticsSlot)}[\\s\\S]+not deleted[\\s\\S]+not renumbered`,
        "iu",
      ),
    );
  }

  assert.match(
    sourcePlan,
    new RegExp(
      `${escapeRegularExpression(lifecyclePhase)}[\\s\\S]+${escapeRegularExpression(clientExpansionPhase)}[\\s\\S]+FIRST CLIENT-READY MILESTONE[\\s\\S]+${escapeRegularExpression(appFoundationPhase)}`,
      "u",
    ),
  );
  assert.match(
    overview,
    /transactional lifecycle[\s\S]+client-required public-site expansion[\s\S]+app-foundation/iu,
  );
  assert.match(
    capabilityModel,
    /Multilingual and analytics remain independent optional capabilities during initial portfolio\/site\/app generation[^\n]+addition\/removal supports all three profiles under the existing lifecycle preconditions[^\n]+CLI creation supports portfolio\/site\/app[^\n]+no composite profile or capability/iu,
  );
  assert.match(
    enforcementMap,
    new RegExp(
      `INV-ANALYTICS-SEPARATION[^\\n]+${escapeRegularExpression(clientExpansionPhase)}`,
      "iu",
    ),
  );
  assert.match(
    analyticsAdr,
    new RegExp(
      `INV-ANALYTICS-SEPARATION[^.]+${escapeRegularExpression(clientExpansionPhase)}`,
      "iu",
    ),
  );

  const closureStatusPattern = new RegExp(
    escapeRegularExpression(
      `${clientExpansionPhase} closure is approved and closed`,
    ),
    "iu",
  );
  const successorEligibilityPattern = new RegExp(
    escapeRegularExpression(
      `${referenceHardeningPhase} is the next eligible phase, but this closure does not authorize ${referenceHardeningPhase} planning or implementation`,
    ),
    "iu",
  );
  const historicalSuccessorEligibilityPattern = new RegExp(
    escapeRegularExpression(
      `At that historical boundary, ${referenceHardeningPhase} became the next eligible phase, but that closure did not authorize ${referenceHardeningPhase} planning or implementation`,
    ),
    "iu",
  );

  assert.doesNotMatch(
    `${clientExpansionPhase} closure is not approved and not closed`,
    closureStatusPattern,
  );
  assert.doesNotMatch(
    `${referenceHardeningPhase} is the next eligible phase, but this closure does not authorize deployment; ${referenceHardeningPhase} planning and implementation are authorized.`,
    successorEligibilityPattern,
  );

  for (const statusConsumer of [sourcePlan, programRoadmap]) {
    assert.match(statusConsumer, closureStatusPattern);
    assert.match(statusConsumer, successorEligibilityPattern);
  }
  assert.match(overview, closureStatusPattern);
  assert.match(overview, historicalSuccessorEligibilityPattern);

  assert.doesNotMatch(
    overview,
    new RegExp(
      `${escapeRegularExpression(clientExpansionPhase)} is the next eligible phase`,
      "iu",
    ),
  );

  assert.match(
    programRoadmap,
    /main@f7caa6ef0b8103c051c99eb6599debf969b8489c[^\n]+87d8be28fa2d611a07b5eb7c32712f0245d12b87/iu,
  );
  assert.match(
    programRoadmap,
    /site-routing@0\.4\.0[^\n]+6034d7330af912d1a1b9bcff3323ed360ebee2d0[^\n]+multilingual@0\.1\.0[^\n]+96b587a254cf6fc859867d6fc66c7e0c900c4cfd[^\n]+analytics@0\.1\.0[^\n]+a97341ea628210b6fa713fb12461084f20c3f8da/iu,
  );
  assert.match(
    programRoadmap,
    /9cd386ee637cad85162917b4f4a91e6c878fb75e[^\n]+e116adbff366be2bf674846f231e26a6e00d132f[^\n]+33456304959[^\n]+33456850947/iu,
  );
  assert.match(
    programRoadmap,
    /d0ad7eaaa9c7198a8a479540bdd8b4dcf4dee113[^\n]+3583e88902c8b2328da90b77e0a4edd112cdfd23/iu,
  );
  assert.match(
    programRoadmap,
    /33588604465[^\n]+f7caa6ef0b8103c051c99eb6599debf969b8489c[^\n]+passed every applicable job/iu,
  );
  assert.match(
    programRoadmap,
    /synthetic[^\n]+does not establish[^\n]+production readiness[^\n]+WCAG conformance/iu,
  );
});

test("multilingual implementation and certification remain exact and claim-limited", async () => {
  const [
    sourcePlan,
    programRoadmap,
    overview,
    capabilityModel,
    enforcementMap,
    packageOwnership,
    cliInstructions,
    builderCoreInstructions,
  ] = await Promise.all([
    readRepositoryFile(
      "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
    ),
    readRepositoryFile("docs/roadmaps/program-roadmap.md"),
    readRepositoryFile("docs/architecture/overview.md"),
    readRepositoryFile("docs/architecture/capability-model.md"),
    readRepositoryFile("docs/architecture/enforcement-map.md"),
    readRepositoryFile("docs/architecture/package-ownership.md"),
    readRepositoryFile("apps/cli/AGENTS.md"),
    readRepositoryFile("packages/builder-core/AGENTS.md"),
  ]);
  const clientExpansionPhase = compactLabel("P", "3", "B");

  for (const roadmap of [sourcePlan, programRoadmap]) {
    assert.match(
      roadmap,
      /one-time 2026-08-26 multilingual implementation-lane exception/iu,
    );
    assert.match(
      roadmap,
      /0a699d26198e94ddfaa596d812ad175284d05c49[\s\S]+a66890a6c30a275818e7b51f22ded987cc1d52ff/iu,
    );
    assert.match(
      roadmap,
      /Lane A[\s\S]+site-routing@0\.4\.0[\s\S]+accepted-main[\s\S]+Lane B[\s\S]+merge/iu,
    );
    assert.match(
      roadmap,
      /does not authorize[\s\S]+multilingual certification[\s\S]+analytics implementation[\s\S]+real client project/iu,
    );
  }

  assert.match(
    sourcePlan,
    new RegExp(
      `${escapeRegularExpression(clientExpansionPhase)}[\\s\\S]+multilingual@0\\.1\\.0[\\s\\S]+portfolio[\\s\\S]+site`,
      "iu",
    ),
  );
  assert.match(capabilityModel, /^### Executable multilingual boundary$/mu);
  const multilingualBoundary = capabilityModel
    .split("### Executable multilingual boundary\n", 2)[1]
    .split("\n### ", 1)[0];
  assert.ok(multilingualBoundary, "executable multilingual boundary is missing");
  assert.match(
    multilingualBoundary,
    /multilingual@0\.1\.1` is source-generated[^\n]+`portfolio`, `site`, and `app`/iu,
  );
  assert.match(
    multilingualBoundary,
    /supported locales are exactly `en-CA` and `fr-CA`[\s\S]+default locale is `en-CA`/u,
  );
  assert.match(
    multilingualBoundary,
    /every public URL[\s\S]+default locale[\s\S]+locale-prefixed[\s\S]+Accept-Language/iu,
  );
  assert.match(
    multilingualBoundary,
    /explicit unsupported locale[\s\S]+not-found[\s\S]+no runtime translation fallback/iu,
  );
  assert.match(
    multilingualBoundary,
    /missing[\s\S]+unused[\s\S]+structural parity[\s\S]+fail closed/iu,
  );
  assert.match(
    multilingualBoundary,
    /application-owned locale catalogs[\s\S]+preservation or ejection[\s\S]+removal/iu,
  );
  assert.match(
    multilingualBoundary,
    /multilingual@0\.1\.0[\s\S]+certified[\s\S]+96b587a254cf6fc859867d6fc66c7e0c900c4cfd[\s\S]+linguistic quality[\s\S]+WCAG conformance/iu,
  );

  assert.match(
    overview,
    /multilingual@0\.1\.0[\s\S]+exact addition and removal[\s\S]+certified[\s\S]+96b587a254cf6fc859867d6fc66c7e0c900c4cfd/iu,
  );
  assert.match(
    enforcementMap,
    /INV-MULTILINGUAL-ROUTING[^\n]+actual[^\n]+locale-prefixed[^\n]+no fallback/iu,
  );
  assert.match(
    enforcementMap,
    /INV-MULTILINGUAL-CONTENT[^\n]+actual[^\n]+missing[^\n]+unused[^\n]+parity/iu,
  );
  assert.match(
    packageOwnership,
    /eight capability descriptors[\s\S]+multilingual@0\.1\.0[\s\S]+initial generation[\s\S]+exact addition and removal/iu,
  );

  for (const instructions of [cliInstructions, builderCoreInstructions]) {
    assert.match(
      instructions,
      /booking-calendly@0\.2\.0[\s\S]+multilingual@0\.1\.1/iu,
    );
    assert.match(
      instructions,
      /\(\.\.\/\.\.\/docs\/architecture\/capability-model\.md#current-environment-generation\)/u,
    );
  }
});

test("executable capability certification ownership is current", async () => {
  const [
    rootReadme,
    overview,
    capabilityModel,
    enforcementMap,
    reviewProtocol,
    roadmap,
    builderCoreInstructions,
    builderCoreReadme,
    packageOwnership,
    registrySource,
  ] = await Promise.all([
    readRepositoryFile("README.md"),
    readRepositoryFile("docs/architecture/overview.md"),
    readRepositoryFile("docs/architecture/capability-model.md"),
    readRepositoryFile("docs/architecture/enforcement-map.md"),
    readRepositoryFile("docs/governance/review-and-contribution.md"),
    readRepositoryFile("docs/roadmaps/program-roadmap.md"),
    readRepositoryFile("packages/builder-core/AGENTS.md"),
    readRepositoryFile("packages/builder-core/README.md"),
    readRepositoryFile("docs/architecture/package-ownership.md"),
    readRepositoryFile("certifications/capabilities.json"),
  ]);

  for (const document of [
    rootReadme,
    overview,
    capabilityModel,
    enforcementMap,
    roadmap,
    builderCoreInstructions,
    builderCoreReadme,
    packageOwnership,
  ]) {
    assert.match(document, /\[certification registry\]\([^)\n]*certifications\/capabilities\.json\)/u);
  }
  assert.match(
    capabilityModel,
    /new persistence, standards and deployment subjects[^\n]+empty evidence[^\n]+historical receipts retain their exact identities/iu,
  );
  assert.match(
    enforcementMap,
    /exact current subjects[^\n]+registry records current status and accepted evidence[^\n]+all-certified[^\n]+rejects every pending subject[^\n]+historical receipts[^\n]+prior descriptor digests/iu,
  );
  const registry = JSON.parse(registrySource);
  assert.deepEqual(Object.keys(registry.records), [
    "analytics",
    "app-foundation",
    "application-persistence",
    "background-job-delivery",
    "booking-calendly",
    "contact-form-web3forms",
    "content-files",
    "deployment-cloudflare",
    "multilingual",
    "observability",
    "section-composition",
    "site-routing",
    "standards",
    "transactional-email-resend",
  ]);
  const taskPlanOverrides = new Map([
    ["background-job-delivery", "docs/superpowers/plans/2026-11-20-background-job-checked-attempt-certification-handoff.md"],
    ["deployment-cloudflare", "docs/superpowers/plans/2026-12-18-deployment-cloudflare-adapter-successor-certification.md"],
    ["multilingual", "docs/superpowers/plans/2026-12-16-multilingual-certification.md"],
    ["standards", "docs/superpowers/plans/2026-12-12-released-standards-certification.md"],
  ]);
  for (const [identifier, record] of Object.entries(registry.records)) {
    assert.match(record.status, /^(?:pending|certified)$/u, identifier);
    assert.equal(record.taskPlan, taskPlanOverrides.get(identifier)
      ?? "docs/superpowers/plans/2026-11-04-environment-generation-certification-handoff.md");
    const requiredKinds = record.status === "certified" ? record.requiredEvidence : [];
    assert.deepEqual(record.evidence.map(({ kind }) => kind), requiredKinds, identifier);
    for (const evidence of record.evidence) {
      assert.equal(evidence.outcome, "passed", identifier);
      assert.deepEqual(evidence.subject, record.subject, identifier);
    }
  }
  assert.match(
    rootReadme,
    /recipe `0\.10\.0`[^\n]+standards@0\.4\.0[^\n]+observability@0\.3\.0[^\n]+deployment-cloudflare@0\.3\.0/iu,
  );
  assert.match(
    capabilityModel,
    /prior `booking-calendly@0\.1\.0` descriptor subject was certified[^\n]+local evidence revision `b30e10b86b9ac9ef8dfdf1e8fa8e4077e2abe059`[^\n]+protected\/provider evidence revision `f9bd78f115c2118afd6dcc17ce49b2bfe34ca10d`/iu,
  );
  assert.match(
    capabilityModel,
    /all three Next\.js request-error inputs[^\n]+browser error\/rejection instrumentation[^\n]+five declared application-owned error surfaces[^\n]+app\/error\.tsx[^\n]+app\/global-error\.tsx[^\n]+externalized observability copy[^\n]+typed copy reader[^\n]+pure fallback presentation/iu,
  );
  assert.match(
    capabilityModel,
    /preceding generation-executable recipes were `portfolio@0\.11\.7`, `site@0\.12\.7`, and `app@0\.2\.7`[^\n]+shared[^\n]+project\/state[^\n]+generation/iu,
  );
  assert.match(
    capabilityModel,
    /same-origin[^\n]+safe-event and restricted error-report envelopes[^\n]+8,192 bytes/iu,
  );
  assert.match(
    capabilityModel,
    /Workers custom records receive only the bounded safe operational event[^\n]+only the Better Stack diagnostic adapter receives the restricted message/iu,
  );
  for (const document of [overview, capabilityModel, roadmap]) {
    assert.match(
      document,
      /observability@0\.3\.0[^\n]+certified[^\n]+bdcc55f1bfa6eca392ce3e36bdc35adb6f085bad/iu,
    );
    assert.match(
      document,
      /observability@0\.2\.0[^\n]+historical evidence[^\n]+(?:prior|exact historical) subject/iu,
    );
    assert.match(
      document,
      /multilingual@0\.1\.0[^\n]+certified[^\n]+96b587a254cf6fc859867d6fc66c7e0c900c4cfd/iu,
    );
  }
  for (const document of [
    rootReadme,
    overview,
    capabilityModel,
    enforcementMap,
    roadmap,
    builderCoreReadme,
    packageOwnership,
  ]) {
    assert.doesNotMatch(
      document,
      /\]\([^)]*(?:superpowers|implementation-evidence|review-packets)\//u,
    );
  }
  assert.match(
    packageOwnership,
    /observability `0\.3\.0`[^\n]+OIDC trusted publishing[^\n]+provenance/iu,
  );
  assert.match(
    capabilityModel,
    /certification does not establish[^\n]+durable delivery[^\n]+ongoing provider availability[^\n]+production readiness[^\n]+privacy completeness[^\n]+visual quality[^\n]+human accessibility[^\n]+WCAG conformance/iu,
  );
  assert.match(
    packageOwnership,
    /earlier `standards@0\.4\.0` subject was certified from accepted existing-repository-lifecycle and renewed fresh-scaffold evidence at revision `d7f9dac6e25d5dde32015968d0912b45e73644e7`[^\n]+generated repositories retain exact public package pin `0\.1\.0`/iu,
  );
  assert.match(
    enforcementMap,
    /exact current subjects[^\n]+registry records current status and accepted evidence[^\n]+all-certified[^\n]+rejects every pending subject[^\n]+historical receipts[^\n]+prior descriptor digests/iu,
  );
  assert.match(
    reviewProtocol,
    /pnpm run check:capability-certification/iu,
  );
  assert.doesNotMatch(
    reviewProtocol,
    /--closure legacy-backfill-exempt/iu,
  );
  assert.match(
    reviewProtocol,
    /--closure all-certified/iu,
  );
  assert.match(
    reviewProtocol,
    /pnpm run verify:booking-calendly-certification/iu,
  );
  assert.match(
    roadmap,
    /provider certification[^.]+complete/iu,
  );
  assert.match(builderCoreReadme, /private certification registry/iu);
  for (const document of [builderCoreInstructions, builderCoreReadme]) {
    assert.match(document, /descriptor admission/iu);
    assert.match(document, /closure/iu);
  }
});

test("canonical documentation records visual regression and the client-ready closure boundary", async () => {
  const visualCertificationTask = namedLabel("Task", "8B");
  const clientReadyPhase = compactLabel("P", "2");
  const lifecyclePhase = compactLabel("P", "3");
  const clientExpansionPhase = compactLabel("P", "3B");
  const [
    rootInstructions,
    contributing,
    rootReadme,
    sourcePlan,
    capabilityModel,
    enforcementMap,
    overview,
    packageOwnership,
    roadmap,
    builderInstructions,
    builderReadme,
  ] = await Promise.all([
    readRepositoryFile("AGENTS.md"),
    readRepositoryFile("CONTRIBUTING.md"),
    readRepositoryFile("README.md"),
    readRepositoryFile(
      "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
    ),
    readRepositoryFile("docs/architecture/capability-model.md"),
    readRepositoryFile("docs/architecture/enforcement-map.md"),
    readRepositoryFile("docs/architecture/overview.md"),
    readRepositoryFile("docs/architecture/package-ownership.md"),
    readRepositoryFile("docs/roadmaps/program-roadmap.md"),
    readRepositoryFile("packages/builder-core/AGENTS.md"),
    readRepositoryFile("packages/builder-core/README.md"),
  ]);

  for (const statusOwner of [sourcePlan, overview, roadmap]) {
    assert.match(
      statusOwner,
      /b46f5f59c7f98ed6be1fa569a2f4a1f23d1ca1ad[^\n]+32323617228/iu,
    );
  }
  for (const statusOwner of [sourcePlan, overview, roadmap]) {
    assert.match(
      statusOwner,
      /8e5f376f32a95f87420fd82a61566c08c2db020e[^\n]+32399819237/iu,
    );
    assert.match(
      statusOwner,
      /8e5f376f32a95f87420fd82a61566c08c2db020e[^\n]+32399819237[^\n]+integration evidence[^\n]+not[^\n]+certification evidence/iu,
    );
  }
  for (const historicalEvidenceOwner of [
    rootReadme,
    sourcePlan,
    capabilityModel,
    overview,
    packageOwnership,
    roadmap,
    builderReadme,
  ]) {
    assert.match(historicalEvidenceOwner, /standards@0\.4\.0/iu);
    assert.match(
      historicalEvidenceOwner,
      /standards@0\.4\.0[^\n]+certified|certified[^\n]+standards@0\.4\.0/iu,
    );
    assert.match(
      historicalEvidenceOwner,
      /standards@0\.4\.0[^\n]+fresh-scaffold[^\n]+d7f9dac6e25d5dde32015968d0912b45e73644e7/iu,
    );
  }
  assert.match(capabilityModel, /At environment activation, all fourteen registry records were pending[^\n]+separate required evidence[^\n]+no inherited successful receipt/iu);
  assert.match(capabilityModel, /At that historical boundary, admission passed for fourteen records[^\n]+closure rejected its eight pending subjects/iu);

  assert.match(
    capabilityModel,
    /compiled CLI[^\n]+fresh[^\n]+scaffold[^\n]+fixed generated-project verifier[^\n]+deterministic visual regression/iu,
  );

  assert.match(
    capabilityModel,
    /managed visual configuration[^\n]+application-owned specification[^\n]+profile baselines/iu,
  );
  assert.match(capabilityModel, /OpenNext\/workerd preview/iu);
  assert.match(capabilityModel, /1440[^\n]+900[^\n]+320[^\n]+800/iu);
  assert.match(capabilityModel, /--update-snapshots[^\n]+causal source change/iu);
  assert.match(capabilityModel, /failure-only[^\n]+seven days/iu);
  assert.match(
    capabilityModel,
    new RegExp(
      `${escapeRegularExpression(visualCertificationTask)}[^\\n]+complete[^\\n]+standards@0\\.4\\.0[^\\n]+fresh-scaffold`,
      "iu",
    ),
  );

  assert.match(
    enforcementMap,
    /deterministic visual regression[^\n]+actual[^\n]+verify:generated-visuals/iu,
  );
  assert.match(enforcementMap, /binary[^\n]+PNG/iu);
  assert.match(enforcementMap, /test:visual/iu);
  assert.match(enforcementMap, /failure-only[^\n]+seven days/iu);
  assert.match(
    packageOwnership,
    /standards@0\.4\.0[^\n]+public package pin `0\.1\.0`[^\n]+unchanged/iu,
  );

  for (const contributorSurface of [
    rootInstructions,
    contributing,
    rootReadme,
    builderInstructions,
    builderReadme,
  ]) {
    assert.match(contributorSurface, /verify:generated-visuals|test:visual/iu);
    assert.match(
      contributorSurface,
      /visual quality[^\n]+WCAG conformance/iu,
    );
  }
  for (const closureOwner of [
    rootReadme,
    sourcePlan,
    capabilityModel,
    enforcementMap,
    overview,
    roadmap,
  ]) {
    assert.match(
      closureOwner,
      /(?:deferring performance budgets[^\n]+no performance or production-readiness claim|performance budgets[^\n]+deferred[^\n]+no performance claim)/iu,
    );
  }
  for (const sequencingOwner of [sourcePlan, roadmap]) {
    assert.match(sequencingOwner, /unnumbered closure amendment/iu);
    assert.match(
      sequencingOwner,
      /standards@0\.4\.0[^\n]+fresh-scaffold[^\n]+d7f9dac6e25d5dde32015968d0912b45e73644e7/iu,
    );
    assert.match(
      sequencingOwner,
      /visual regression[^\n]+claim limits[^\n]+unchanged/iu,
    );
    assert.match(
      sequencingOwner,
      new RegExp(
        `${escapeRegularExpression(lifecyclePhase)}[^\\n]+eligible[^\\n]+verified-final-diff approval[^\\n]+accepted-main integration`,
        "iu",
      ),
    );
    assert.match(
      sequencingOwner,
      /explicit[^\n]+independent-work exception[^\n]+e354c4b36a6c1c30bd10b6ac9a7ea42678399fe9[^\n]+7645b65a056c643e775987679eeb922e5d5b6ff6[^\n]+33000891104[^\n]+reconciliation[^\n]+satisfying[^\n]+merge gate/iu,
    );
    assert.match(
      sequencingOwner,
      new RegExp(
        `${escapeRegularExpression(clientExpansionPhase)}[^\\n]+next eligible`,
        "iu",
      ),
    );
  }
  assert.doesNotMatch(
    overview,
    new RegExp(
      `in-progress ${escapeRegularExpression(clientReadyPhase)} portfolio`,
      "iu",
    ),
  );
  assert.doesNotMatch(
    sourcePlan,
    new RegExp(
      `${escapeRegularExpression(clientReadyPhase)}\\s+Production-ready portfolio`,
      "iu",
    ),
  );
  assert.match(
    roadmap,
    /no capability-certification backfill increment remains/iu,
  );
  assert.doesNotMatch(
    roadmap,
    /Accepted pre-foundation capabilities remain explicitly `backfill-pending`/iu,
  );
});

test("canonical documentation accepts profile-transition execution and records transactional-lifecycle closure", async () => {
  const lifecyclePhase = compactLabel("P", "3");
  const [
    rootReadme,
    sourcePlan,
    roadmap,
    overview,
    capabilityModel,
    packageOwnership,
    enforcementMap,
    builderCoreInstructions,
    builderCoreReadme,
  ] =
    await Promise.all([
      readRepositoryFile("README.md"),
      readRepositoryFile(
        "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
      ),
      readRepositoryFile("docs/roadmaps/program-roadmap.md"),
      readRepositoryFile("docs/architecture/overview.md"),
      readRepositoryFile("docs/architecture/capability-model.md"),
      readRepositoryFile("docs/architecture/package-ownership.md"),
      readRepositoryFile("docs/architecture/enforcement-map.md"),
      readRepositoryFile("packages/builder-core/AGENTS.md"),
      readRepositoryFile("packages/builder-core/README.md"),
    ]);

  for (const statusOwner of [sourcePlan, roadmap, overview]) {
    assert.match(
      statusOwner,
      /7ba461ac20d4a1d708e9f7b940e15cda0fce3295[^\n]+32429352322/iu,
    );
    assert.match(
      statusOwner,
      /31e1bab38496c87dc2e6084c958bd9300a141508[^\n]+32577925329/iu,
    );
  }

  assert.match(
    sourcePlan,
    /pre-write[^\n]+original repository[^\n]+unchanged[^\n]+committed write[^\n]+retains[^\n]+exact prefix[^\n]+recovery evidence/iu,
  );
  assert.match(
    sourcePlan,
    /injected removal failure[^\n]+exact mutation boundary[^\n]+three authoritative state files[^\n]+never[^\n]+automatic rollback/iu,
  );

  for (const sequencingOwner of [sourcePlan, roadmap]) {
    assert.match(
      sequencingOwner,
        /7509fc819ba8670040374c350762720848a47ef1[^\n]+direct predecessor[^\n]+apply-remove[^\n]+pull request 46[^\n]+7f59e8b093edb7be617cd2a30bfb4ebaa6a8ab6e[^\n]+32620215344/iu,
    );
    assert.match(
      sequencingOwner,
      /fingerprint-gated[^\n]+apply-remove[^\n]+booking-calendly@0\.1\.0/iu,
    );
    assert.match(
      sequencingOwner,
      /(?:verified-final-diff[^\n]+separate[^\n]+approval|separate[^\n]+verified-final-diff[^\n]+approval)/iu,
    );
  }

  for (const sequencingOwner of [sourcePlan, roadmap]) {
    assert.match(
      sequencingOwner,
      /performance budgets[^\n]+deferred[^\n]+no performance claim/iu,
    );
    assert.match(
      sequencingOwner,
      new RegExp(
        `94a1d88f500b145366e065797633788a415c00ef[^\\n]+${escapeRegularExpression(lifecyclePhase)} entry gate`,
        "iu",
      ),
    );
    assert.match(
      sequencingOwner,
      /independent-work exception[^\n]+e354c4b36a6c1c30bd10b6ac9a7ea42678399fe9[^\n]+reconciliation[^\n]+merge gate/iu,
    );
  }

  for (const boundaryOwner of [
    sourcePlan,
    roadmap,
    overview,
  ]) {
    assert.match(
      boundaryOwner,
      /read-only[^\n]+plan-add[^\n]+booking-calendly@0\.1\.0/iu,
    );
    assert.match(
      boundaryOwner,
      /fingerprint-gated[^\n]+apply-add[^\n]+booking-calendly@0\.1\.0/iu,
    );
    assert.match(
      boundaryOwner,
      /read-only[^\n]+plan-remove[^\n]+booking-calendly@0\.1\.0/iu,
    );
    assert.match(
      boundaryOwner,
      /(?:existing-repository[^\n]+(?:migration append|appends the migration)[^\n]+(?:state-last persistence|persists state last)|prepare one canonical appended successful migration record[^\n]+write `\.egeria\/migrations\.jsonl`[^\n]+write `\.egeria\/state\.json` last)/iu,
    );
    assert.match(
      boundaryOwner,
      /apply-remove[^\n]+accepted-main integrated/iu,
    );
    assert.match(
      boundaryOwner,
      /apply-profile-transition[^\n]+(?:pull request 50|accepted|641db9537f5dea4911b0b727eb083f8d6d359204)/iu,
    );
    assert.match(
      boundaryOwner,
      /generic lifecycle executor[^\n]+(?:another|any further) upgrade or profile-transition edge[^\n]+automated recovery[^\n]+remain planned/iu,
    );
  }

  assert.match(
    overview,
    /Existing-repository mutation[^\n]+Calendly, multilingual, and analytics addition\/removal[^\n]+standards and site-routing upgrades[^\n]+portfolio-to-site transition[^\n]+analytics implementation[^\n]+aa0bcd7e315b11f07e0f4207d11e230ce911b2f4[^\n]+532a7cd6e874db13ac8c4b1d2f376abe83862772[^\n]+Exact Calendly certification[^\n]+protected-staging\/provider journey[^\n]+Exact standards certification[^\n]+compiled upgrade\/refusal\/recovery[^\n]+renewed fresh-scaffold evidence[^\n]+analytics@0\.1\.0[^\n]+a97341ea628210b6fa713fb12461084f20c3f8da[^\n]+generic lifecycle executor[^\n]+any further upgrade or profile-transition edge[^\n]+automated recovery/iu,
  );
  assert.match(
    overview,
    /Generic or unapproved existing-repository changes[^\n]+unsupported transactional migrations[^\n]+remain outside the accepted baseline/iu,
  );

  assert.match(
    capabilityModel,
    /read-only `plan-add`[^\n]+fingerprint-gated `apply-add`[^\n]+read-only `plan-remove`[^\n]+booking-calendly@0\.1\.0/iu,
  );
  assert.match(
    capabilityModel,
    /verifies an isolated copy[^\n]+migration record[^\n]+state last[^\n]+verified-final-diff approval/iu,
  );
  assert.match(
    capabilityModel,
    /Pull requests 48, 49, and 50[^\n]+standards executor[^\n]+portfolio-to-site planner\/executor[^\n]+accepted-main integrated[^\n]+641db9537f5dea4911b0b727eb083f8d6d359204[^\n]+532a7cd6e874db13ac8c4b1d2f376abe83862772[^\n]+portfolio-to-site transition lifecycle certification[^\n]+complete[^\n]+8098c68c82aaa35a59345706c851e8111d463111[^\n]+generic lifecycle executor[^\n]+(?:another|any further) upgrade or profile-transition edge[^\n]+automated recovery[^\n]+remain planned/iu,
  );
  assert.match(
    enforcementMap,
    /INV-CLEAN-ISOLATED-MIGRATION[^\n]+exact Calendly, multilingual, analytics, persistence, transactional-email, hosted-contact and jobs[^\n]+plan-add[^\n]+apply-add[^\n]+plan-remove[^\n]+apply-remove[^\n]+capability model[^\n]+exact plan fingerprint[^\n]+exact expected dirty paths/iu,
  );
  assert.match(
    enforcementMap,
    /plan-remove[^\n]+ownership-aware[^\n]+delete[^\n]+preserve[^\n]+eject[^\n]+redact[^\n]+no write/iu,
  );
  assert.match(
    enforcementMap,
    /INV-STATE-UPDATE-ORDER[^\n]+exact Calendly, multilingual, and analytics addition\/removal[^\n]+migration-before-state persistence[^\n]+final manifest\/state\/inference agreement/iu,
  );
  assert.match(
    capabilityModel,
    /implemented existing-repository boundary[^\n]+apply-remove/iu,
  );
  assert.match(
    capabilityModel,
    /Exact Calendly removal[^\n]+accepted-main integrated/iu,
  );
  assert.match(
    capabilityModel,
    /Removal planning[^\n]+fingerprint/iu,
  );
  assert.match(
    enforcementMap,
    /INV-STATE-UPDATE-ORDER[^\n]+actual[^\n]+exact Calendly, multilingual, and analytics addition\/removal/iu,
  );

  assert.match(
    sourcePlan,
    /standards@0\.3\.0[^\n]+standards@0\.4\.0[^\n]+capability edge[^\n]+recipe[^\n]+builder-version[^\n]+profile-transition edge/iu,
  );
  assert.match(
    sourcePlan,
    /plan-upgrade --directory <absolute-existing-linked-worktree> --capability standards --to-version 0\.4\.0/iu,
  );
  assert.match(
    sourcePlan,
    /desired selection[^\n]+installed state[^\n]+inference[^\n]+project provenance[^\n]+state[^\n]+migration history/iu,
  );
  assert.match(
    sourcePlan,
    /drift[^\n]+dirty or unstable Git identity[^\n]+disagreement[^\n]+without repository mutation/iu,
  );
  assert.match(
    sourcePlan,
    /already-current refusal[^\n]+unsupported or missing-edge[^\n]+ambiguous versions[^\n]+incompatible control state/iu,
  );
  assert.match(
    sourcePlan,
    /stdout[^\n]+stderr[^\n]+exit-code[^\n]+fingerprint[^\n]+stable[^\n]+privacy-safe/iu,
  );
  assert.match(
    sourcePlan,
    /project\.yaml[^\n]+state\.json[^\n]+migrations\.jsonl[^\n]+exact original bytes/iu,
  );
  assert.match(
    sourcePlan,
    /0\.y\.z[^\n]+1\.0\.0[^\n]+control contracts[^\n]+not upgrade subjects[^\n]+previous capability major[^\n]+does not exist/iu,
  );
  assert.match(
    sourcePlan,
    /portfolio-to-site[^\n]+independent[^\n]+profile-transition boundary/iu,
  );

  for (const upgradeSummary of [roadmap, overview, capabilityModel]) {
    assert.match(
      upgradeSummary,
      /standards@0\.3\.0[^\n]+standards@0\.4\.0[^\n]+capability edge/iu,
    );
    assert.match(
      upgradeSummary,
      /first-supported-upgrade-planning-boundary/iu,
    );
  }

  for (const acceptedPlanningOwner of [sourcePlan, roadmap, capabilityModel]) {
    assert.match(
      acceptedPlanningOwner,
      /pull request 47[^\n]+main@138b5d712ab22016c020eb1c2a3e56e0efc89a5a/iu,
    );
  }
  for (const acceptedPlanningOwner of [sourcePlan, roadmap]) {
    assert.match(
      acceptedPlanningOwner,
      /cd57c479cb74a5e0f839f7b46ded220bc456b151[^\n]+32658708533/iu,
    );
  }
  for (const acceptedExecutorOwner of [
    sourcePlan,
    roadmap,
    overview,
    capabilityModel,
  ]) {
    assert.match(
      acceptedExecutorOwner,
      /pull request 48[^\n]+main@af8898b533f4a7ccf08c83bd7818312a5f27c3c0/iu,
    );
    assert.match(
      acceptedExecutorOwner,
      /apply-upgrade[^\n]+(?:verified-final-diff[^\n]+separate[^\n]+approval|separate[^\n]+verified-final-diff[^\n]+approval)/iu,
    );
  }
  for (const integrationOwner of [sourcePlan, roadmap]) {
    assert.match(
      integrationOwner,
      /3cd51b076d076d39151e96fc1d04c4d91a689a81[^\n]+a9335c1078d5d613f398196674b6b4a39efab4ab[^\n]+32690135067/iu,
    );
  }
  for (const currentStatusOwner of [
    sourcePlan,
    roadmap,
    overview,
    capabilityModel,
    packageOwnership,
    enforcementMap,
  ]) {
    assert.doesNotMatch(
      currentStatusOwner,
      /(?:apply-upgrade|standards executor)[^.\n]+(?:\bis\b|\bremains\b)[^.\n]+(?:\blocal\b|unaccepted|not accepted-main integrated)|(?:\blocal\b|unaccepted|not accepted-main integrated)[^.\n]+(?:apply-upgrade|standards executor)[^.\n]+(?:\bis\b|\bremains\b)/iu,
    );
  }
  assert.match(
    packageOwnership,
    /applyCapabilityUpgrade[^\n]+createFileSystemCapabilityUpgradeWriter[^\n]+private/iu,
  );
  assert.match(
    enforcementMap,
    /INV-SUPPORTED-UPGRADE-EDGE[^\n]+retired[^\n]+refuse without mutation/iu,
  );
  assert.match(
    enforcementMap,
    /INV-STATE-UPDATE-ORDER[^\n]+incoming app transactions[^\n]+migration-before-state[^\n]+verified-final-diff/iu,
  );
  for (const candidateOwner of [sourcePlan, capabilityModel, enforcementMap]) {
    assert.match(
      candidateOwner,
      /failure[^\n]+inspectable prefix[^\n]+never[^\n]+automatic rollback/iu,
    );
  }
  for (const claimOwner of [sourcePlan, roadmap, overview, capabilityModel]) {
    assert.match(
      claimOwner,
      /apply-upgrade[^\n]+accepted[^\n]+(?:does not|not)[^\n]+(?:certif|deploy|production)/iu,
    );
  }

  assert.match(
    sourcePlan,
    /plan-profile-transition --directory <absolute-existing-linked-worktree> --to-profile site/iu,
  );
  assert.match(
    sourcePlan,
    /single declared profile-transition edge[^\n]+portfolio@0\.10\.0[^\n]+site@0\.10\.0/iu,
  );
  assert.match(
    sourcePlan,
    /source profile[^\n]+infer[^\n]+no caller-supplied `--from-profile`/iu,
  );
  assert.match(
    sourcePlan,
    /success[^\n]+stdout[^\n]+exit `0`[^\n]+refusal[^\n]+stderr[^\n]+exit `1`[^\n]+invalid[^\n]+exit `2`/iu,
  );
  assert.match(
    sourcePlan,
    /recovery[^\n]+`not-required`[^\n]+approval-required/iu,
  );
  assert.match(
    sourcePlan,
    /builder-core[^\n]+canonical[^\n]+transition-planning owner[^\n]+CLI[^\n]+thin/iu,
  );
  assert.match(
    sourcePlan,
    /project\.yaml[^\n]+state\.json[^\n]+migrations\.jsonl[^\n]+every repository byte[^\n]+unchanged/iu,
  );
  for (const transitionConsumer of [
    roadmap,
    overview,
    capabilityModel,
    packageOwnership,
    enforcementMap,
  ]) {
    assert.match(
      transitionConsumer,
      /plan-profile-transition[^\n]+portfolio[^\n]+site|portfolio[^\n]+site[^\n]+plan-profile-transition/iu,
    );
    assert.match(
      transitionConsumer,
      /apply-profile-transition[^\n]+portfolio[^\n]+site|portfolio[^\n]+site[^\n]+apply-profile-transition/iu,
    );
  }

  assert.match(
    sourcePlan,
    /apply-profile-transition --directory <absolute-existing-linked-worktree> --to-profile site --approved-plan sha256:<digest>/iu,
  );
  assert.match(
    sourcePlan,
    /applyProfileTransition[^\n]+createFileSystemProfileTransitionWriter/iu,
  );
  assert.match(
    sourcePlan,
    /transition-portfolio-0-10-0-to-site-0-10-0[^\n]+profile-transition/iu,
  );
  assert.match(
    sourcePlan,
    /seven action paths[^\n]+migrations\.jsonl[^\n]+state\.json[^\n]+dirty/iu,
  );
  assert.match(
    sourcePlan,
    /(?:failure|refusal) before a committed write[^\n]+not-required[^\n]+failure after a committed write[^\n]+inspect-worktree/iu,
  );

  for (const acceptedTransitionOwner of [sourcePlan, roadmap]) {
    assert.match(
      acceptedTransitionOwner,
      /pull request 49[^\n]+main@612a963ab96221837b1c8ac815f41e90736d292e/iu,
    );
    assert.match(
      acceptedTransitionOwner,
      /d0ad744e3818046f755d3933843b22213307c109[^\n]+85afdf22ea8625f3b70cdd712f961d629e948daa[^\n]+32745968642/iu,
    );
  }

  for (const acceptedTransitionExecutorOwner of [
    sourcePlan,
    roadmap,
    overview,
    capabilityModel,
    packageOwnership,
  ]) {
    assert.match(
      acceptedTransitionExecutorOwner,
      /pull request(?: 50|s 48, 49, and 50)[^\n]+main@641db9537f5dea4911b0b727eb083f8d6d359204/iu,
    );
  }
  assert.match(
    enforcementMap,
    /INV-SUPPORTED-PROFILE-TRANSITION[^\n]+two exact incoming app edges[^\n]+Historical portfolio-to-site[^\n]+inert provenance/iu,
  );

  for (const extractionOwner of [
    sourcePlan,
    roadmap,
    overview,
    capabilityModel,
    packageOwnership,
    enforcementMap,
  ]) {
    assert.match(
      extractionOwner,
      /private[^\n]+(?:migration-log[^\n]+state-control|control-persistence|control persistence|shared control)/iu,
    );
  }

  const lifecycleClosureLabel = [
    lifecyclePhase,
    " ",
    namedLabel("Gate", "3"),
    " closure",
  ].join("");
  const finalLifecycleClosurePattern = new RegExp(
    `${escapeRegularExpression(lifecycleClosureLabel)}[^\\n]+approved[^\\n]+closed`,
    "iu",
  );
  const multilingualEligibilityPattern =
    /multilingual@0\.1\.0[^\n]+certified[^\n]+96b587a254cf6fc859867d6fc66c7e0c900c4cfd/iu;
  const semanticLifecycleClosurePattern =
    /transactional-lifecycle closure[^\n]+approved[^\n]+closed/iu;
  const semanticMultilingualPattern =
    /multilingual@0\.1\.0[^\n]+certified[^\n]+96b587a254cf6fc859867d6fc66c7e0c900c4cfd/iu;

  for (const sequencingOwner of [sourcePlan, roadmap]) {
    assert.doesNotMatch(sequencingOwner, /minimum one remaining increment/iu);
    assert.match(
      sequencingOwner,
      /booking-calendly@0\.1\.0[^\n]+lifecycle certification[^\n]+complete/iu,
    );
    assert.match(
      sequencingOwner,
      /standards@0\.4\.0[^\n]+lifecycle certification[^\n]+complete/iu,
    );
    assert.match(
      sequencingOwner,
      /portfolio-to-site[^\n]+transition[^\n]+lifecycle certification[^\n]+complete[^\n]+8098c68c82aaa35a59345706c851e8111d463111/iu,
    );
    assert.match(
      sequencingOwner,
      /content-files@0\.4\.0[^\n]+certification[^\n]+complete[^\n]+f03b9f624c370728f678924ce34e5287558d2a87/iu,
    );
    assert.match(
      sequencingOwner,
      /section-composition@0\.3\.0[^\n]+certification[^\n]+complete[^\n]+f74459c8833833186bb651c116ed524e51044677/iu,
    );
    assert.match(
      sequencingOwner,
      /site-routing@0\.3\.0[^\n]+certification[^\n]+complete[^\n]+77cea944513e521939bf4de088048f67acdfbc3c/iu,
    );
    assert.match(
      sequencingOwner,
      /site-routing@0\.4\.0[^\n]+certif(?:ied|ication)[^\n]+6034d7330af912d1a1b9bcff3323ed360ebee2d0/iu,
    );
    assert.match(
      sequencingOwner,
      finalLifecycleClosurePattern,
    );
    assert.doesNotMatch(sequencingOwner, /minimum two remaining increments/iu);
    assert.doesNotMatch(sequencingOwner, /minimum three remaining increments/iu);
    assert.doesNotMatch(sequencingOwner, /minimum four remaining increments/iu);
    assert.doesNotMatch(sequencingOwner, /minimum five remaining increments/iu);
    assert.doesNotMatch(
      sequencingOwner,
      /selected next increment[^\n]+portfolio-to-site transition lifecycle certification/iu,
    );
    assert.doesNotMatch(
      sequencingOwner,
      /site-routing@0\.3\.0[^\n]+next[^\n]+certification increment/iu,
    );
  }

  for (const closureStatusConsumer of [
    sourcePlan,
    roadmap,
    overview,
    capabilityModel,
    builderCoreInstructions,
  ]) {
    assert.match(closureStatusConsumer, finalLifecycleClosurePattern);
  }
  for (const historicalCertificationOwner of [
    sourcePlan,
    roadmap,
    overview,
    capabilityModel,
  ]) {
    assert.match(historicalCertificationOwner, multilingualEligibilityPattern);
  }
  assert.match(builderCoreInstructions, /Keep descriptor admission distinct from closure[^\n]+\[certification registry\][^\n]+records current status and accepted evidence/iu);

  for (const semanticStatusConsumer of [rootReadme, builderCoreReadme]) {
    assert.match(semanticStatusConsumer, semanticLifecycleClosurePattern);
    assert.match(semanticStatusConsumer, semanticMultilingualPattern);
  }

  assert.doesNotMatch(
    overview,
    /isolated production-site (?:implementation )?candidate/iu,
  );
  assert.doesNotMatch(
    builderCoreReadme,
    /public-site expansion is the next eligible phase/iu,
  );

  assert.match(
    roadmap,
    /main@392f2e27de1d4a24124d51daf059b1667207436e[^\n]+0f5b729262237aa6856be4d8e5aa4396584233a2/iu,
  );
  assert.match(
    roadmap,
    /32984587387[^\n]+unavailable[^\n]+outage[^\n]+waiv[^\n]+not[^\n]+passing hosted check/iu,
  );
  assert.match(
    roadmap,
    new RegExp(
      `${escapeRegularExpression(lifecycleClosureLabel)}[^\\n]+e354c4b36a6c1c30bd10b6ac9a7ea42678399fe9[^\\n]+7645b65a056c643e775987679eeb922e5d5b6ff6[^\\n]+33000891104[^\\n]+attempt 2[^\\n]+passed every applicable job[^\\n]+${escapeRegularExpression(lifecyclePhase)} is complete`,
      "iu",
    ),
  );

  for (const certificationStatusOwner of [
    overview,
    capabilityModel,
  ]) {
    assert.match(
      certificationStatusOwner,
      /portfolio-to-site[^\n]+transition[^\n]+lifecycle certification[^\n]+complete[^\n]+8098c68c82aaa35a59345706c851e8111d463111/iu,
    );
    assert.match(
      certificationStatusOwner,
      /content-files@0\.4\.0[^\n]+certified[^\n]+f03b9f624c370728f678924ce34e5287558d2a87/iu,
    );
    assert.match(
      certificationStatusOwner,
      /section-composition@0\.3\.0[^\n]+certified[^\n]+f74459c8833833186bb651c116ed524e51044677/iu,
    );
    assert.match(
      certificationStatusOwner,
      /site-routing@0\.3\.0[^\n]+certified[^\n]+77cea944513e521939bf4de088048f67acdfbc3c/iu,
    );
  }
  assert.match(
    enforcementMap,
    /INV-CAPABILITY-CERTIFICATION[^\n]+exact current subjects[^\n]+registry records current status and accepted evidence[^\n]+historical receipts[^\n]+prior descriptor digests/iu,
  );

  assert.match(
    sourcePlan,
    /Evidence-gated internal lifecycle extraction boundary[^]+private to `packages\/builder-core`[^]+not a generic lifecycle executor or public API/iu,
  );

  assert.match(
    enforcementMap,
    /INV-SUPPORTED-UPGRADE-EDGE[^\n]+retired[^\n]+refuse without mutation/iu,
  );
});

test("execution plans enforce direct predecessors and bounded independent-work exceptions", async () => {
  const [reviewProtocol, sourcePlan, roadmap] =
    await Promise.all([
      readRepositoryFile("docs/governance/review-and-contribution.md"),
      readRepositoryFile(
        "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
      ),
      readRepositoryFile("docs/roadmaps/program-roadmap.md"),
    ]);
  const implementationPredecessor = namedLabel("Task", "6");
  const independentStream = namedLabel("Task", "6B");
  const diagnosticsReleaseTask = namedLabel("Task", "5");
  const portfolioPhase = compactLabel("P", "2");
  const publicSitePhase = compactLabel("P", "3B");

  assert.match(reviewProtocol, /^### Direct-predecessor gate$/mu);
  assert.match(
    reviewProtocol,
    /every implementation or certification plan[^.]+direct predecessor[^.]+acceptance artifact/iu,
  );
  assert.match(
    reviewProtocol,
    /explicit approval[^.]+ancestor of `HEAD`[^.]+machine[^.]+admission or closure/iu,
  );
  assert.match(
    reviewProtocol,
    /missing, pending, unapproved, non-ancestor, or ambiguous[^.]+hard stop/iu,
  );
  assert.match(
    reviewProtocol,
    /never infer[^.]+incrementing[^.]+number/iu,
  );
  assert.match(
    reviewProtocol,
    /bounded independent-work exception[^.]+explicit human approval[^.]+plan amendment/iu,
  );
  assert.match(
    reviewProtocol,
    /exact base and isolated worktree[^.]+non-overlapping scope[^.]+state that must remain unchanged[^.]+reconciliation boundary/iu,
  );
  assert.match(
    reviewProtocol,
    /does not approve[^.]+waive[^.]+final-diff gate[^.]+external mutation/iu,
  );

  assert.match(sourcePlan, /2026-08-11[^.]+independent-work exception/iu);
  assert.match(
    sourcePlan,
    /main@f4f682d4c711dc86a0158ab7f05393d5c33f0160/iu,
  );
  assert.match(
    sourcePlan,
    new RegExp(
      `${escapeRegularExpression(implementationPredecessor)}[^.]+direct predecessor|accepted ${escapeRegularExpression(implementationPredecessor)}`,
      "iu",
    ),
  );
  assert.match(
    sourcePlan,
    new RegExp(
      `${escapeRegularExpression(independentStream)}[^.]+pending[^.]+unchanged|preserv(?:e|es|ed) ${escapeRegularExpression(independentStream)}'s pending`,
      "iu",
    ),
  );
  assert.match(sourcePlan, /reconciliation[^.]+separate review/iu);
  assert.match(
    sourcePlan,
    /2026-08-26[^.]+independent-work exception/iu,
  );
  assert.match(
    sourcePlan,
    /main@392f2e27de1d4a24124d51daf059b1667207436e[^.]+site-routing certification receipt/iu,
  );
  assert.match(
    sourcePlan,
    /reconciliation[^.]+isolated `production-site-profile` branch[^.]+accepted closure/iu,
  );
  assert.match(
    sourcePlan,
    new RegExp(
      `${escapeRegularExpression(publicSitePhase)}[^.]+next eligible`,
      "iu",
    ),
  );

  assert.match(
    roadmap,
    new RegExp(
      `${escapeRegularExpression(implementationPredecessor)}'s exact implementation diff[\\s\\S]+implementation task is complete`,
      "iu",
    ),
  );
  assert.match(
    roadmap,
    new RegExp(
      `(?:${escapeRegularExpression(portfolioPhase)} )?${escapeRegularExpression(independentStream)} is the separate[\\s\\S]+?certification increment[\\s\\S]+?complete`,
      "iu",
    ),
  );
  assert.match(
    roadmap,
    /cleanup-recovery[^.]+not claimed[^.]+retained-resource disposition[^.]+accepted/iu,
  );
  assert.match(
    roadmap,
    new RegExp(
      `diagnostics ${escapeRegularExpression(diagnosticsReleaseTask)}[^.]+selected[^.]+next increment[^.]+certification transition[^.]+integrated`,
      "iu",
    ),
  );
  assert.match(
    roadmap,
    /2026-08-26[^.]+independent-work exception[^.]+main@392f2e27de1d4a24124d51daf059b1667207436e/iu,
  );
  assert.match(
    roadmap,
    /reconciliation[^.]+isolated `production-site-profile` branch[^.]+accepted closure/iu,
  );
  assert.match(
    roadmap,
    new RegExp(
      `${escapeRegularExpression(publicSitePhase)}[^.]+next eligible`,
      "iu",
    ),
  );

});

test("analytics implementation is independently selectable and serialized behind multilingual certification", async () => {
  const [sourcePlan, roadmap, overview, capabilityModel, enforcementMap, packageOwnership] =
    await Promise.all([
      readRepositoryFile(
        "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
      ),
      readRepositoryFile("docs/roadmaps/program-roadmap.md"),
      readRepositoryFile("docs/architecture/overview.md"),
      readRepositoryFile("docs/architecture/capability-model.md"),
      readRepositoryFile("docs/architecture/enforcement-map.md"),
      readRepositoryFile("docs/architecture/package-ownership.md"),
    ]);
  const owners = [
    sourcePlan,
    roadmap,
    overview,
    capabilityModel,
    enforcementMap,
    packageOwnership,
  ];

  for (const owner of owners) {
    assert.match(owner, /analytics@0\.1\.0/iu);
    assert.match(
      owner,
      /Cloudflare Web Analytics[^\n]+Google Analytics 4[^\n]+Microsoft Clarity|Cloudflare Web Analytics[^\n]+GA4[^\n]+Microsoft Clarity/iu,
    );
    assert.match(owner, /Search Console[^\n]+Looker Studio/iu);
    assert.match(owner, /observability[^\n]+(?:independent|separate|no coupling)/iu);
  }

  for (const sequencingOwner of [sourcePlan, roadmap]) {
    assert.match(
      sequencingOwner,
      /one-time 2026-08-27 analytics implementation-lane exception/iu,
    );
    assert.match(
      sequencingOwner,
      /multilingual certification[^.]+merge(?:s|d)? first[^.]+analytics[^.]+rebase/iu,
    );
    assert.match(
      sequencingOwner,
      /not precedent[^.]+no concurrent merge/iu,
    );
  }

  assert.match(
    capabilityModel,
    /explicit-opt-in[\s\S]{0,800}deny-by-default[\s\S]{0,800}withdrawal/iu,
  );
  assert.match(
    capabilityModel,
    /provider identifiers[^.]+public[^.]+not secrets/iu,
  );
  assert.match(
    capabilityModel,
    /provider accounts[^.]+retained provider data[^.]+outside repository lifecycle authority/iu,
  );
  assert.match(
    enforcementMap,
    /INV-ANALYTICS-CONSENT[^\n]+actual/iu,
  );
  assert.match(
    enforcementMap,
    /INV-ANALYTICS-PROVIDER-BOUNDARY[^\n]+actual/iu,
  );
  assert.match(
    packageOwnership,
    /no public package[^.]+no generic lifecycle executor/iu,
  );
  assert.match(
    overview,
    /separate analytics certification[^.]+accepted[^.]+exact five-outcome receipt/iu,
  );

  for (const boundaryOwner of [sourcePlan, roadmap, overview, capabilityModel]) {
    assert.match(
      boundaryOwner,
      /no provider (?:provisioning|mutation)[^.]+no deployment[^.]+no legal-compliance claim/iu,
    );
  }
});

test("purpose-based analytics consent is canonical and fail-closed", async () => {
  const [adr, capabilityModel, enforcementMap] = await Promise.all([
    readRepositoryFile("docs/adr/0012-purpose-based-analytics-consent.md"),
    readRepositoryFile("docs/architecture/capability-model.md"),
    readRepositoryFile("docs/architecture/enforcement-map.md"),
  ]);

  assert.match(adr, /Status:\*\* Accepted/u);
  assert.match(capabilityModel, /purpose[^\n]+canonical choice/iu);
  assert.match(
    capabilityModel,
    /type AnalyticsConsentRecordV2 = Readonly<\{\n  schemaVersion: 2;\n  noticeVersion: 1;\n  decidedAt: string;\n  expiresAt: string;\n  providerPurposeContext: readonly AnalyticsConsentContextEntry\[\];\n  purposes: readonly AnalyticsPurposeDecision\[\];\n\}>;/u,
  );
  assert.match(capabilityModel, /180 days/iu);
  assert.match(capabilityModel, /configured purposes/iu);
  assert.match(capabilityModel, /local technical preference/iu);
  assert.match(
    capabilityModel,
    /stale grant[^\n]+revocation[^\n]+incomplete/iu,
  );
  assert.match(capabilityModel, /storage event[^\n]+open tabs/iu);
  const consentEnforcementRow = enforcementMap
    .split("\n")
    .find((row) => row.startsWith("| `INV-ANALYTICS-CONSENT` |"));
  assert.ok(consentEnforcementRow);
  const consentEnforcementColumns = consentEnforcementRow
    .split("|")
    .slice(1, -1)
    .map((column) => column.trim());
  assert.match(consentEnforcementColumns[1], /versioned[^\n]+purpose/iu);
  assert.match(
    consentEnforcementColumns[2],
    /^actual for the version-2 consent record/iu,
  );
  assert.doesNotMatch(consentEnforcementColumns[2], /\bplanned\b/iu);
  for (const evidenceOwner of [
    /builder contract[^;]+rendering[^;]+lifecycle tests/iu,
    /generated Vitest unit[^;]+component specifications/iu,
    /site-multilingual-analytics[^;]+Playwright specification/iu,
    /fixture determinism/iu,
    /verify:generated-skeletons/iu,
  ]) {
    assert.match(consentEnforcementColumns[3], evidenceOwner);
  }
});

test("accepted ADRs use the repository decision contract", async () => {
  const index = await readRepositoryFile("docs/adr/README.md");
  const rowPositions = [];

  for (const [fileName, identifier, acceptedDate] of acceptedAdrs) {
    const relativePath = `docs/adr/${fileName}`;
    const document = await readRepositoryFile(relativePath);

    assert.deepEqual(
      validateAcceptedAdr({
        document,
        fileName,
        identifier,
        index,
        acceptedDate,
      }),
      [],
      relativePath,
    );
    rowPositions.push(index.indexOf(`[${identifier}](${fileName})`));
  }

  assert.ok(
    rowPositions.every(
      (position, index) => index === 0 || position > rowPositions[index - 1],
    ),
    "accepted ADR index rows are out of order",
  );
});

test("generated fixture enforcement is wired through its canonical owners", async () => {
  const manifest = JSON.parse(await readRepositoryFile("package.json"));
  const [
    rootInstructions,
    readme,
    contributing,
    overview,
    capabilityModel,
    enforcementMap,
    packageOwnership,
    roadmap,
    builderCoreReadme,
    cliReadme,
    eslintConfiguration,
  ] = await Promise.all(
    [
      "AGENTS.md",
      "README.md",
      "CONTRIBUTING.md",
      "docs/architecture/overview.md",
      "docs/architecture/capability-model.md",
      "docs/architecture/enforcement-map.md",
      "docs/architecture/package-ownership.md",
      "docs/roadmaps/program-roadmap.md",
      "packages/builder-core/README.md",
      "apps/cli/README.md",
      "eslint.config.mjs",
    ].map(readRepositoryFile),
  );
  const builderStage = compactLabel("P", "1");
  const portfolioStage = compactLabel("P", "2");
  const copyEnforcementTask = namedLabel("Task", "2");
  const sectionCatalogTask = namedLabel("Task", "3");
  const responsiveInterfaceTask = namedLabel("Task", "4");
  const browserTestingTask = namedLabel("Task", "4B");
  const calendlyTask = namedLabel("Task", "5");
  const calendlyCertificationTask = namedLabel("Task", "5B");
  const observabilityTask = namedLabel("Task", "6");
  const generatedTestingTask = namedLabel("Task", "6C");
  const generatedTestingCertificationTask = namedLabel("Task", "6D");

  assert.deepEqual(
    {
      fixtures: manifest.scripts["test:generated-fixtures"],
      kernel: manifest.scripts["verify:builder-kernel"],
      skeletons: manifest.scripts["verify:generated-skeletons"],
    },
    {
      fixtures: "node --test tests/generated-fixtures/*.test.mjs",
      kernel: "node scripts/verify-builder-kernel.mjs",
      skeletons: "node scripts/verify-generated-skeletons.mjs",
    },
  );
  await Promise.all(
    (await import("../../scripts/verify-generated-skeletons.mjs")).generatedFixtureContracts
      .map(({ relativeRoot }) => access(resolve(repositoryRoot, relativeRoot))),
  );

  assert.match(
    readme,
    /## Current implementation status/,
  );
  assert.match(
    readme,
    /builder kernel has received verified-final-diff approval.*committed golden fixtures.*client-ready portfolio stage is completed through an unnumbered closure amendment/iu,
  );
  assert.match(
    readme,
    /retained `portfolio-calendly`, `site-multilingual`, and `site-multilingual-analytics` fixtures/iu,
  );
  assert.match(
    capabilityModel,
    /Runtime status:[^\n]+schema-2 source candidate[^\n]+fourteen admission descriptors[^\n]+current environment generation[^\n]+pending acceptance/iu,
  );
  assert.match(
    packageOwnership,
    /fourteen admission capability descriptors[^\n]+three generation recipes[^\n]+app-foundation@0\.1\.0[^\n]+app@0\.2\.7[^\n]+require separate certification/iu,
  );
  assert.match(
    builderCoreReadme,
    /exact fourteen executable admission capability descriptors/iu,
  );
  assert.match(
    cliReadme,
    /`--booking-calendly` and `--calendly-mode` selection-only options.*strict analytics options/isu,
  );
  assert.match(
    roadmap,
    new RegExp(
      `## ${builderStage} — Builder kernel[\\s\\S]+\\*\\*Completed \\(2026-08-09\\):\\*\\*[\\s\\S]+303ee9d35e19f9191948d994159f77c82c90a1ed\\.\\.5580da10eded51ceefa53a068c7ddaaddf2a2d50`,
    ),
  );
  assert.match(
    roadmap,
    new RegExp(
      "## " +
        escapeRegularExpression(portfolioStage) +
        " — Client-ready portfolio[\\s\\S]+" +
        escapeRegularExpression(copyEnforcementTask) +
        " added standards-owned static visible-copy enforcement for canonical templates[\\s\\S]+" +
        escapeRegularExpression(sectionCatalogTask) +
        " materialized the source-owned typed section catalog[\\s\\S]+" +
        escapeRegularExpression(responsiveInterfaceTask) +
        "'s responsive Tailwind presentation[\\s\\S]+are approved at committed artifact `e7026bd9e8c7a7ca20b5a485ee6702d2921a7586`[\\s\\S]+" +
        "Selecting " +
        escapeRegularExpression(calendlyTask) +
        " as the next increment approved " +
        escapeRegularExpression(browserTestingTask) +
        "'s generated browser-quality foundation at committed artifact `02ec5eb12741c1622beec02529c38965e7501d68`[\\s\\S]+" +
        "Selecting " +
        escapeRegularExpression(calendlyCertificationTask) +
        " as the next increment accepted " +
        escapeRegularExpression(calendlyTask) +
        " Calendly initial scaffolding[\\s\\S]+" +
        escapeRegularExpression(calendlyCertificationTask) +
        "'s bounded provider certification evidence is complete[\\s\\S]+" +
        escapeRegularExpression(observabilityTask) +
        "'s exact implementation diff `717c3bb0f048f4a4bc544100125ae42d818f09bc\\.\\.45b57d2dc265ef6ba9ac805d7352a01db5f1081d` is approved and the implementation task is complete",
    ),
  );
  assert.match(
    roadmap,
    /explicitly amended `observability@0\.2\.0` certification candidate records reviewed deployed-application and fresh-scaffold evidence[\s\S]{0,200}`cleanup-recovery` is not claimed/iu,
  );
  assert.match(
    roadmap,
    new RegExp(
      `${escapeRegularExpression(generatedTestingTask)} is integrated at \`main@12ecc73a8337ab12ece9dd3a6b2aec03f940383c\``,
      "u",
    ),
  );
  assert.match(
    roadmap,
    /Content candidate `93e4e9f6ea944329de7c47c9e8bf34382774b1f8` passed local verification and all three applicable hosted workflows/iu,
  );
  assert.match(
    roadmap,
    /always-on read-only builder\/package workflow and the path-scoped generated-project and compatibility-proof workflows passed hosted runs `31583624246`, `31583624387`, and `31583624223`/iu,
  );
  assert.match(
    roadmap,
    new RegExp(
      `${escapeRegularExpression(namedLabel("Task", "6D"))} is squash-integrated at accepted \`main@c9294e9dc59d4b7bafed406846af3b43a10733d3\`[\\s\\S]+accepted repair \`ee1e1df10fa2be2f09333efecd86de7f7a131d49\` binds the reviewed rerun receipt to accepted-main evidence revision`,
      "u",
    ),
  );
  assert.match(
    readme,
    /standards@0\.3\.0[^\n]+renewed eight-outcome private receipt[^\n]+ea5a8ae8a6b0aa5fd7b8bc3bab3e03a52242aee2/iu,
  );
  assert.match(
    roadmap,
    new RegExp(
      `${escapeRegularExpression(namedLabel("Task", "6D"))} evidence renewal[^\\n]+all eight[^\\n]+d7c63b0aaa9bebd56c075f16f1e5d86519853698`,
      "iu",
    ),
  );
  assert.match(
    roadmap,
    /restricted-error-diagnostics implementation revision `393225988aaed173e21dc547e69ff5b03305cf93`[^\n]+integrated by accepted-main merge `d543de78d8e1c238a499aeba5e315f4db724dd1b`[^\n]+observability@0\.3\.0[^\n]+certified[^\n]+fresh-scaffold[^\n]+deployed-application[^\n]+cleanup-recovery[^\n]+bdcc55f1bfa6eca392ce3e36bdc35adb6f085bad/iu,
  );
  assert.match(
    roadmap,
    new RegExp(
      `${escapeRegularExpression(generatedTestingTask)} is integrated at \`main@12ecc73a8337ab12ece9dd3a6b2aec03f940383c\`[\\s\\S]+${escapeRegularExpression(generatedTestingCertificationTask)} is squash-integrated at accepted \`main@c9294e9dc59d4b7bafed406846af3b43a10733d3\`[\\s\\S]+accepted repair \`ee1e1df10fa2be2f09333efecd86de7f7a131d49\`[\\s\\S]+Automatic-CI Plan A is integrated at accepted \`main@368b9491fd2f813f83f1e456823d8c7546f6762c\`[\\s\\S]+${escapeRegularExpression(generatedTestingCertificationTask)} evidence renewal is integrated at accepted \`main@7b5324cfcffc7eb94f48cc304cbfe0ceb08c3486\``,
      "u",
    ),
  );
  assert.match(
    contributing,
    /\]\(docs\/architecture\/capability-model\.md#current-environment-generation\)/u,
  );
  assert.match(
    contributing,
    /\[historical Calendly record\]\(docs\/architecture\/capability-model\.md#executable-calendly-boundary\)[^\n]*protected-staging[^\n]*confirmation[^\n]*cancellation[^\n]*cleanup[^\n]*`booking-calendly@0\.1\.0`/iu,
  );
  assert.match(
    packageOwnership,
    /Controlling package and API ownership through the approved builder kernel, generated validated content, responsive portfolio presentation/iu,
  );
  for (const document of [rootInstructions, readme, contributing]) {
    assert.match(document, /verify:builder-kernel/u);
  }
  assert.match(
    overview,
    /committed portfolio, portfolio-with-Calendly, and site fixtures/iu,
  );
  assert.match(enforcementMap, /verify:generated-skeletons/u);
  assert.match(packageOwnership, /committed golden fixtures/u);
  assert.doesNotMatch(enforcementMap, /temporary repository-local ESLint adapter/u);
  assert.doesNotMatch(packageOwnership, /temporary root ESLint adapter/u);
  assert.doesNotMatch(eslintConfiguration, /noSequencingLabels|semantic-naming/u);
  await assert.rejects(
    access(
      resolve(repositoryRoot, "scripts/eslint/no-sequencing-labels.mjs"),
    ),
  );
});

test("accepted removal-reference hardening closes before app foundation eligibility without authorizing it", async () => {
  const architecturePhase = compactLabel("P", "0");
  const lifecyclePhase = compactLabel("P", "3");
  const clientExpansionPhase = compactLabel("P", "3", "B");
  const referenceHardeningPhase = compactLabel("P", "3", "C");
  const appFoundationPhase = compactLabel("P", "4");
  const [
    sourcePlan,
    roadmap,
    architectureOverview,
    capabilityModel,
    enforcementMap,
  ] =
    await Promise.all([
      readRepositoryFile(
        "docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md",
      ),
      readRepositoryFile("docs/roadmaps/program-roadmap.md"),
      readRepositoryFile("docs/architecture/overview.md"),
      readRepositoryFile("docs/architecture/capability-model.md"),
      readRepositoryFile("docs/architecture/enforcement-map.md"),
    ]);

  const clientExpansionIndex = roadmap.indexOf(
    `## ${clientExpansionPhase} — Client-required public-site expansion`,
  );
  const referenceHardeningIndex = roadmap.indexOf(
    `## ${referenceHardeningPhase} — Automated removal-reference hardening`,
  );
  const appFoundationIndex = roadmap.indexOf(
    `## ${appFoundationPhase} — App foundation`,
  );
  const sourceReferenceHardening = sourcePlan
    .split(
      `#### ${referenceHardeningPhase} — Automated removal-reference hardening\n`,
      2,
    )[1]
    .split(`#### ${appFoundationPhase} — App foundation`, 1)[0];
  const roadmapReferenceHardening = roadmap
    .split(
      `## ${referenceHardeningPhase} — Automated removal-reference hardening\n`,
      2,
    )[1]
    .split(`## ${appFoundationPhase} — App foundation`, 1)[0];
  const sourceReferenceHardeningStopGate = sourceReferenceHardening.split(
    "**Stop gate:**",
    2,
  )[1];
  const roadmapReferenceHardeningStopGate = roadmapReferenceHardening.split(
    "**Stop gate:**",
    2,
  )[1];
  const removalReferenceGuardRow = enforcementMap
    .split("\n")
    .find((line) => line.startsWith("| `INV-REMOVAL-REFERENCE-GUARDS` |"));

  assert.ok(clientExpansionIndex >= 0);
  assert.ok(referenceHardeningIndex > clientExpansionIndex);
  assert.ok(appFoundationIndex > referenceHardeningIndex);
  assert.ok(sourceReferenceHardening);
  assert.ok(roadmapReferenceHardening);
  assert.ok(sourceReferenceHardeningStopGate);
  for (const obligation of [
    /Calendly exact-reference refusals/iu,
    /heuristic and coverage warnings/iu,
    /deterministic inventory/iu,
    /privacy-safe output/iu,
    /repository-identity refusal/iu,
    /executor revalidation/iu,
    /no-mutation refusal/iu,
    /Package-backed or reusable-analysis claims/iu,
    /separately named concrete evidence gates/iu,
  ]) {
    assert.match(sourceReferenceHardeningStopGate, obligation);
  }
  assert.match(
    roadmapReferenceHardening,
    /finding no detected match must never be represented as proof of dependency absence or complete removal/iu,
  );
  assert.ok(roadmapReferenceHardeningStopGate);
  for (const obligation of [
    /bounded Calendly guard/iu,
    /then-concrete package-backed guard/iu,
    /deterministic/iu,
    /privacy-safe/iu,
    /identity-change/iu,
    /executor-revalidation/iu,
    /no-mutation/iu,
    /before app-foundation/iu,
  ]) {
    assert.match(roadmapReferenceHardeningStopGate, obligation);
  }

  const gradualRoadmapStart = sourcePlan.indexOf(
    `\`\`\`text\n${architecturePhase}  Architecture materialization and deployed compatibility proof`,
  );
  const gradualRoadmapEnd = sourcePlan.indexOf(
    "```\n\n### Sequencing rules",
    gradualRoadmapStart,
  );
  const gradualRoadmap = sourcePlan.slice(
    gradualRoadmapStart,
    gradualRoadmapEnd,
  );
  const sourceClientExpansionIndex = gradualRoadmap.indexOf(
    `${clientExpansionPhase} Production site profile`,
  );
  const sourceReferenceHardeningIndex = gradualRoadmap.indexOf(
    `${referenceHardeningPhase} Automated removal-reference hardening`,
  );
  const sourceAppFoundationIndex = gradualRoadmap.indexOf(
    `${appFoundationPhase}  App profile/app-foundation`,
  );

  assert.ok(gradualRoadmapStart >= 0);
  assert.ok(gradualRoadmapEnd > gradualRoadmapStart);
  assert.ok(sourceClientExpansionIndex >= 0);
  assert.ok(sourceReferenceHardeningIndex > sourceClientExpansionIndex);
  assert.ok(sourceAppFoundationIndex > sourceReferenceHardeningIndex);
  assert.match(
    architectureOverview,
    new RegExp(
      `planned sequencing.+${lifecyclePhase} transactional lifecycle.+prerequisite.+${clientExpansionPhase} client-required public-site expansion.+after ${clientExpansionPhase} closes, ${referenceHardeningPhase} automated removal-reference hardening.+without reopening ${lifecyclePhase} or ${clientExpansionPhase}.+${appFoundationPhase}.+changes no capability defaults.+no composite client profile or capability`,
      "is",
    ),
  );
  assert.match(
    roadmap,
    new RegExp(
      `${referenceHardeningPhase} began after ${clientExpansionPhase} closed[^\n]+did not reopen or weaken ${lifecyclePhase} or ${clientExpansionPhase}`,
      "i",
    ),
  );
  assert.match(
    sourcePlan,
    new RegExp(
      `${referenceHardeningPhase} began only after ${clientExpansionPhase} closed.+no detected match.+never be represented as proof`,
      "is",
    ),
  );
  for (const closureConsumer of [
    sourceReferenceHardening,
    roadmapReferenceHardening,
    architectureOverview,
    capabilityModel,
  ]) {
    assert.match(
      closureConsumer,
      new RegExp(`${referenceHardeningPhase} is complete`, "u"),
    );
    assert.match(
      closureConsumer,
      new RegExp(`${appFoundationPhase} is the next eligible phase`, "u"),
    );
    assert.match(
      closureConsumer,
      new RegExp(
        `does not authorize ${appFoundationPhase} planning or implementation`,
        "u",
      ),
    );
  }
  assert.match(
    roadmapReferenceHardening,
    /Pull request 95 reviewed candidate `5d1e22a64c4d1b6dce476fa6a8ce02134e0fb6fa` with candidate tree `c66ba69d1206d3d3c66814f06105ebd0f3c73461` and accepted merge `51c1d2e48220e403fad68e9ce0f790df9e56cb6e` with the same tree[.].+Post-merge Repository quality run `33757605858` completed successfully for that exact accepted merge/isu,
  );
  assert.match(
    roadmapReferenceHardening,
    /accepted merge was the refreshed current accepted main/iu,
  );
  assert.ok(removalReferenceGuardRow);
  const removalReferenceGuardColumns = removalReferenceGuardRow
    .split("|")
    .slice(1, -1)
    .map((column) => column.trim());
  assert.deepEqual(
    removalReferenceGuardColumns.slice(0, 1),
    ["`INV-REMOVAL-REFERENCE-GUARDS`"],
  );
  assert.match(
    removalReferenceGuardColumns[1],
    /finding no detected match may never be represented as proof of dependency absence or complete removal/iu,
  );
  assert.match(
    removalReferenceGuardColumns[2],
    /^actual for exact `booking-calendly@0\.1\.0`, `multilingual@0\.1\.0`, and `analytics@0\.1\.0`/u,
  );
  assert.match(
    removalReferenceGuardColumns[2],
    /current \[application-persistence\].+removal additionally analyzes its removed package references/iu,
  );
  assert.match(
    removalReferenceGuardColumns[2],
    /repository-wide manual review and exact preserved\/ejected-path reconciliation remain mandatory/iu,
  );
  assert.match(
    removalReferenceGuardColumns[3],
    /actual.+planner.+executor.+CLI.+three accepted capabilities.+persistence-removal-references[.]test[.]mjs.+persistence-removal-lifecycle[.]test[.]mjs/iu,
  );
  assert.equal(removalReferenceGuardColumns[4], referenceHardeningPhase);
});


test("app transition hosted retention preserves successful measurements and bounded failure evidence", async () => {
  const workflow = parse(await readFile(join(repositoryRoot, ".github/workflows/repository-quality.yml"), "utf8"));
  const job = workflow.jobs["app-transition-visuals"];
  const upload = job.steps.find(step => step.with?.name === "app-transition-visual-artifacts");
  assert.equal(upload.if, "always()");
  assert.equal(upload["timeout-minutes"], 5);
  assert.equal(upload.with["include-hidden-files"], false);
  assert.equal(upload.with["retention-days"], 7);
  assert.deepEqual(upload.with.path.trim().split("\n"), [
    "generated-visual-artifacts/app-transitions/**/*.json",
    "generated-visual-artifacts/app-transitions/**/*.png",
    "generated-visual-artifacts/app-transitions/**/*.log",
    "generated-visual-artifacts/app-transitions/**/*.txt",
    "generated-visual-artifacts/app-transitions/**/*.md",
  ]);
  assert.equal(upload.with["if-no-files-found"], "${{ (steps.visual_candidates.outcome == 'success' || steps.visual_comparison.outcome == 'success') && 'error' || 'warn' }}");
  assert.equal(job.steps.find(step => step.run === withVerificationGit("pnpm run verify:app-transition-visuals -- --candidates")).id, "visual_candidates");
  assert.equal(job.steps.find(step => step.run === withVerificationGit("pnpm run verify:app-transition-visuals")).id, "visual_comparison");
  assert.equal(job["timeout-minutes"], 45);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(job.steps.some(step => /--promote|--update-snapshots/u.test(step.run ?? "")), false);
});

test("the native Queue certification has one headless protected job and a narrowly scoped credential step", async () => {
  const source = await readRepositoryFile(".github/workflows/background-job-delivery-certification.yml");
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const {
    expected_revision: expectedRevision, job_retention_reviewed: retention, inspection_owner: inspectionOwner, ...otherInputs
  } = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(otherInputs, {});
  assert.equal(expectedRevision.type, "string");
  assert.equal(expectedRevision.required, true);
  assert.equal(retention.type, "boolean");
  assert.equal(retention.default, false);
  assert.equal(retention.required, true);
  assert.equal(inspectionOwner.type, "string");
  assert.equal(inspectionOwner.required, true);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.concurrency, { group: "stateful-validation", "cancel-in-progress": false, queue: "max" });
  assert.deepEqual(Object.keys(workflow.jobs), ["verify-and-exercise"]);
  const job = workflow.jobs["verify-and-exercise"];
  assert.deepEqual(job.environment, { name: "stateful-validation" });
  assert.match(job.if, /github\.ref == 'refs\/heads\/main' && github\.run_attempt == '1' && inputs\.job_retention_reviewed$/u);
  assert.equal(job["timeout-minutes"], 60);
  assert.doesNotMatch(JSON.stringify(job.env), /\$\{\{\s*runner\./u);

  const step = job.steps.find(({ id }) => id === "exercise");
  assert.equal(step.run, "node scripts/background-job-delivery-staging-execute.mjs exercise");
  assert.deepEqual(step.env, {
    CLOUDFLARE_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
    CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_QUEUE_STAGING_API_TOKEN }}",
    QUEUE_STAGING_PRIMARY_ID: "${{ vars.QUEUE_STAGING_PRIMARY_ID }}",
    QUEUE_STAGING_DEAD_LETTER_ID: "${{ vars.QUEUE_STAGING_DEAD_LETTER_ID }}",
  });
  const secretNames = [...source.matchAll(/\$\{\{\s*secrets\.(\w+)\s*\}\}/gu)].map(([, name]) => name);
  assert.deepEqual(secretNames, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_QUEUE_STAGING_API_TOKEN"]);
  const names = job.steps.map(({ name }) => name);
  const exercise = names.indexOf(step.name);
  for (const preparation of [
    "Verify approved revision", "Test generated staging behavior in the local Workers runtime",
    "Prepare the inert Worker for exact closure", "Verify the exact prepared artifact and record sanitized provenance",
  ]) assert.ok(names.indexOf(preparation) >= 0 && names.indexOf(preparation) < exercise, preparation);

  const evidence = job.steps.find(({ with: inputs }) => inputs?.name === "queue-staging-provider-evidence");
  assert.equal(isPinnedGitHubActionReference(evidence.uses, "actions/upload-artifact"), true);
  assert.equal(
    evidence.if,
    "${{ always() && (steps.exercise.outcome == 'success' || steps.exercise.outcome == 'failure' || steps.exercise.outcome == 'cancelled') }}",
  );
  const receiptNames = [
    "dead-letter-resume-attempt", "dead-letter-resume-confirmed", "primary-resume-attempt", "primary-resume-confirmed",
    "worker-metadata", "publication", "active", "seed-attempt", "seed-accepted", "parked-publication",
    "isolation", "closure", "proof",
  ];
  assert.deepEqual(evidence.with.path.trim().split("\n"), receiptNames.map(
    (receipt) => "\${{ runner.temp }}/background-job-delivery-staging/provider-" + receipt + ".json",
  ));
  const policy = await readRepositoryFile("docs/governance/shared-test-deployment.md");
  assert.ok(/^## Protected headless Queue staging$/mu.test(policy), "missing Queue staging policy");
});


test("D1 qualification continues after a failed advisory scan but deployment still requires its own audit", async t => {
  const { jobs } = parse(await readRepositoryFile(".github/workflows/application-persistence-certification.yml"));
  const graphStep = job => job.steps.find(step => step.name === "Verify the generated dependency graph");
  const qualify = graphStep(jobs.qualify);
  const deploy = graphStep(jobs["verify-and-deploy"]);
  for (const step of [qualify, deploy]) {
    assert.equal(step["continue-on-error"], undefined);
    assert.equal(step.if, undefined);
  }
  assertAuditUpload(jobs.qualify, "persistence-dependency-audits");
  const root = await mkdtemp(join(tmpdir(), "persistence-audit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "application-persistence-certification/project");
  await mkdir(project, { recursive: true });
  await mkdir(join(root, "scripts/lib"), { recursive: true });
  for (const file of ["dependency-audit.mjs", "isolated-process.mjs"]) {
    await copyFile(join(repositoryRoot, "scripts/lib", file), join(root, "scripts/lib", file));
  }
  for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml"]) await writeFile(join(project, file), "synthetic");
  await writeFile(join(root, "pnpm"), `#!/bin/sh
if [ "$1" = --dir ]; then cd "$2" || exit 9; shift 2; fi
printf '%s\\n' "$*" >> calls
case "$*" in
  "audit signatures") exit 17 ;;
  audit*) exit 23 ;;
esac
`, { mode: 0o700 });
  const run = async (step, expected) => {
    await writeFile(join(project, "calls"), "");
    await assert.rejects(execFileAsync("/bin/bash", ["-eo", "pipefail", "-c", step.run], {
      cwd: root, env: { PATH: root + ":" + process.env.PATH, RUNNER_TEMP: root, GITHUB_STEP_SUMMARY: join(root, "summary"),
        GITHUB_SHA: "a".repeat(40), GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2" },
    }), { code: expected });
    return (await readFile(join(project, "calls"), "utf8")).trim().split("\n");
  };
  const prerequisites = ["install --frozen-lockfile", "peers check"];
  assert.deepEqual(await run(qualify, 17), [...prerequisites, "audit --audit-level info --json", "audit signatures"]);
  assert.match(await readFile(join(root, "summary"), "utf8"), /audit incomplete.*23.*123\/2.*a{40}/iu);
  assert.deepEqual(await run(deploy, 23), [...prerequisites, "audit --audit-level moderate"]);
  assert.ok(jobs.qualify.steps.some(step => step.run?.includes("run test:integration:bindings")));
});

test("D1 certification gives only its isolated protected job access to separate narrow credentials", async () => {
  const workflow = parse(await readRepositoryFile(".github/workflows/application-persistence-certification.yml"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const { inputs } = workflow.on.workflow_dispatch;
  assert.deepEqual(Object.keys(inputs), [
    "expected_revision", "authority_sha256", "scheduled_time_utc", "recovery_timestamp_utc", "recovery_bookmark_sha256",
    "recovery_reference_bookmark_sha256", "retained_migration_run_id",
  ]);
  assert(inputs.scheduled_time_utc.required);
  assert.equal(inputs.recovery_reference_bookmark_sha256.required, true);
  assert.equal(inputs.recovery_reference_bookmark_sha256.type, "string");
  assert.equal(inputs.retained_migration_run_id.required, false);
  assert.equal(inputs.retained_migration_run_id.type, "string");
  assert.deepEqual(workflow.permissions, { contents: "read", actions: "read" });
  assert.deepEqual(workflow.concurrency, { group: "stateful-d1-validation-staging", "cancel-in-progress": false, queue: "max" });
  const { qualify, "verify-and-deploy": protectedJob } = workflow.jobs;
  assert.deepEqual(Object.keys(workflow.jobs), ["qualify", "verify-and-deploy"]);
  assert(!JSON.stringify(qualify).includes("secrets."));
  assert(!JSON.stringify(qualify).includes("recovery_reference_bookmark_sha256"));
  assert(!JSON.stringify(qualify).includes("retained_migration_run_id"));
  assert.equal(qualify.environment, undefined);
  assert.deepEqual(protectedJob.needs, ["qualify"]);
  assert.deepEqual(protectedJob.environment, { name: "stateful-d1-validation-staging" });
  const verification = "node scripts/application-persistence-staging.mjs verify-dispatch";
  assert.deepEqual(qualify.steps.filter(step => step.env?.GITHUB_TOKEN).map(step => step.run), [verification]);
  assert.deepEqual(protectedJob.steps.filter(step => step.env?.GITHUB_TOKEN).map(step => step.run), [verification]);
  for (const job of [qualify, protectedJob]) {
    assert.match(job.if, /github\.run_attempt == '1'/u);
    assert.match(job.if, /github\.repository == 'Egeria-Systems\/egeria-scaffold'/u);
    assert.match(job.if, /github\.ref == 'refs\/heads\/main'/u);
    assert.equal(job.env?.D1_WORKER_TOKEN, undefined);
    assert.equal(job.env?.D1_DATABASE_TOKEN, undefined);
  }
  assert.equal(protectedJob["timeout-minutes"], 90);
  const steps = protectedJob.steps;
  const commandIndex = name => steps.findIndex(step => step.run === "node scripts/application-persistence-staging.mjs " + name);
  const commands = ["prepare", "compose", "verify-dispatch", "verify-baseline", "migrate", "deploy", "wait-to-arm", "arm", "observe-window", "close", "verify-migrated"];
  const indices = commands.map(commandIndex);
  assert(indices.every((index, position) => index >= 0 && (position === 0 || index > indices[position - 1])));
  assert(qualify.steps.some(step => step.run === "node scripts/application-persistence-staging.mjs verify-loopback"));
  const stepsWithEnvironment = key => steps.filter(step => step.env?.[key]).map(step => step.run.split(" ").at(-1));
  assert.deepEqual(stepsWithEnvironment("D1_WORKER_TOKEN"), ["verify-baseline", "deploy", "arm", "close"]);
  assert.deepEqual(stepsWithEnvironment("D1_DATABASE_TOKEN"), ["migrate", "verify-migrated"]);
  assert.equal(protectedJob.env?.D1_RECOVERY_REFERENCE_BOOKMARK_SHA256, undefined);
  assert.deepEqual(stepsWithEnvironment("D1_RECOVERY_REFERENCE_BOOKMARK_SHA256"), ["compose"]);
  assert.equal(steps[commandIndex("compose")].env.D1_RECOVERY_REFERENCE_BOOKMARK_SHA256,
    "${{ inputs.recovery_reference_bookmark_sha256 }}");
  assert.deepEqual(stepsWithEnvironment("D1_RETAINED_MIGRATION_RUN_ID"), ["compose"]);
  assert.equal(steps[commandIndex("compose")].env.D1_RETAINED_MIGRATION_RUN_ID, "${{ inputs.retained_migration_run_id }}");
  assert.equal(steps[commandIndex("close")].if, "always() && (steps.deploy.outcome == 'success' || steps.deploy.outcome == 'failure' || steps.deploy.outcome == 'cancelled')");
  const uploads = steps.filter(step => step.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(uploads.length, 1);
  assert.match(uploads[0].if, /^always\(\)/u);
  assert.match(uploads[0].with.path, /\/receipts$/u);
  assert(!JSON.stringify(workflow).includes("time_travel/restore"));
});

test("Clarity retains controlled and compiled proof separately before any live attempt", async () => {
  const workflow = parse(await readRepositoryFile(".github/workflows/clarity-certification.yml"));
  const protectedSteps = workflow.jobs["verify-and-deploy"].steps;
  const upload = protectedSteps.findIndex(step => step.name === "Upload controlled Clarity preparation proof");
  const preparation = protectedSteps.findIndex(step => step.name === "Prepare controlled Clarity candidate");
  assert.ok(preparation >= 0 && upload > preparation);
  assert.ok(upload < protectedSteps.findIndex(step => step.name === "Deploy closed Worker"));
  assert.equal(protectedSteps[upload].if, undefined);
  assert.equal(protectedSteps[upload].with["if-no-files-found"], "error");
  const preparationFiles = protectedSteps[upload].with.path.trim().split("\n");
  assert.deepEqual(preparationFiles, ["${{ runner.temp }}/clarity-staging/prepared-candidate.json",
    "${{ runner.temp }}/clarity-staging/preview-journey.json"]);
  const live = protectedSteps.find(step => step.name === "Upload protected staging receipt");
  assert.deepEqual(live.with.path.trim().split("\n"), ["${{ runner.temp }}/clarity-staging/readiness.json",
    "${{ runner.temp }}/clarity-staging/browser-journey.json"]);
  assert.equal(protectedSteps.find(step => step.name === "Upload staging closure evidence").with.path,
    "${{ runner.temp }}/clarity-staging/closure-receipt.json");
  const compiled = workflow.jobs["verify-compiled-cli"].steps;
  assert.ok(compiled.findIndex(step => step.name === "Upload compiled Clarity qualification proof") >
    compiled.findIndex(step => step.name === "Test compiled CLI scope"));
});

test("the unattended Clarity workflow keeps environment entry behind public preflight", async () => {
  const workflow = parse(await readRepositoryFile(".github/workflows/clarity-unattended-certification.yml"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs), ["expected_revision", "grant_sha256", "intent_sha256"]);
  assert.equal(workflow.jobs["verify-environment"].environment, undefined);
  assert.doesNotMatch(JSON.stringify(workflow.jobs["verify-environment"]), /secrets\.|github\.token/u);
  assert.equal(workflow.concurrency.group, "clarity-certification-unattended");
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  assert.ok(workflow.jobs.exercise.needs.includes("verify-environment"));
  const readback = workflow.jobs["verify-closure"];
  assert.ok(readback.needs.includes("exercise"));
  assert.match(readback.if, /^always\(\)/u);
  const activation = workflow.jobs.exercise.steps.find(step => step.run === "node scripts/clarity-unattended-staging.mjs activate");
  const outputNames = ["admission_sha256", "worker_sha256", "target_sha256", "settings_sha256",
    "verifier_slot_sha256", "closure_until"];
  assert.deepEqual(workflow.jobs.exercise.outputs, Object.fromEntries(outputNames.map(name =>
    [name, "${{ steps." + activation.id + ".outputs." + name + " }}"])));
  const closureStep = readback.steps.find(step => step.run === "node scripts/clarity-unattended-staging.mjs verify-closure");
  assert.equal(closureStep.env.STANDING_EXERCISE_RESULT, "${{ needs.exercise.result }}");
  for (const name of ["exercise", "verify-closure"]) {
    const job = workflow.jobs[name];
    assert.doesNotMatch(JSON.stringify(job), /vars\.CLARITY_STANDING_(?:ACCOUNT_ID|ORIGIN|PROJECT_ID)/u);
    const load = job.steps.findIndex(step => step.run === "node scripts/clarity-unattended-staging.mjs load-target");
    assert.ok(load >= 0, name);
    assert.doesNotMatch(JSON.stringify(job.steps.slice(0, load)), /NEXT_PUBLIC_SITE_URL|MICROSOFT_CLARITY_PROJECT_ID|STANDING_WORKER_ACCOUNT/u);
    assert.equal(job.env?.STANDING_WORKER_READ, undefined);
    const commandsWithCredential = key => job.steps.filter(step => step.env?.[key]).map(step => step.run.split(" ").at(-1));
    const exercise = name === "exercise";
    assert.deepEqual(commandsWithCredential("STANDING_WORKER_READ"),
      exercise ? ["admit", "upload", "activate", "open", "close"] : ["verify-closure"]);
    assert.deepEqual(commandsWithCredential("STANDING_WORKER_WRITE"), exercise ? ["upload", "activate", "open", "close"] : []);
  }
});
