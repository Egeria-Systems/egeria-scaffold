import assert from "node:assert/strict";
import test from "node:test";

import typescriptEslint from "typescript-eslint";

import * as isolation from "../eslint/cloudflare-isolation.mjs";

const { cloudflareIsolation } = isolation;

const eslintPackages = [
  ["ESLint 9", "eslint"],
  ["ESLint 10", "eslint-10"],
];

test("the Cloudflare isolation API preserves the proof boundary", () => {
  assert.deepEqual(cloudflareIsolation, {
    name: "@egeria-systems/standards/cloudflare-isolation",
    files: ["app/**/*.{ts,tsx}", "src/**/*.{ts,tsx}"],
    ignores: ["src/infrastructure/cloudflare/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@opennextjs/cloudflare",
              message:
                "Cloudflare imports belong in the infrastructure adapter or configuration root.",
            },
          ],
          patterns: [
            {
              group: ["cloudflare:*"],
              message:
                "Cloudflare imports belong in the infrastructure adapter.",
            },
            {
              regex:
                "^\\.\\./(?:\\.\\./)*infrastructure/cloudflare(?:/|$)",
              message:
                "Cloudflare adapter imports belong in a composition root.",
            },
          ],
        },
      ],
    },
  });
});

for (const [eslintName, eslintPackage] of eslintPackages) {
  test(`${eslintName} rejects Cloudflare imports in protected code`, async () => {
    const { Linter } = await import(eslintPackage);
    const linter = new Linter({ configType: "flat" });

    const packageMessages = linter.verify(
      'import { getCloudflareContext } from "@opennextjs/cloudflare";\n',
      [cloudflareIsolation],
      { filename: "src/application/example.ts" },
    );
    const runtimeMessages = linter.verify(
      'import { env } from "cloudflare:workers";\n',
      [cloudflareIsolation],
      { filename: "src/domain/example.ts" },
    );
    const adapterMessages = linter.verify(
      'import { readCompatibilityRuntime } from "../infrastructure/cloudflare/read-compatibility-runtime.js";\n',
      [cloudflareIsolation],
      { filename: "src/application/example.ts" },
    );

    assert.deepEqual(
      packageMessages.map(({ message, ruleId, severity }) => ({
        message,
        ruleId,
        severity,
      })),
      [
        {
          message:
            "'@opennextjs/cloudflare' import is restricted from being used. Cloudflare imports belong in the infrastructure adapter or configuration root.",
          ruleId: "no-restricted-imports",
          severity: 2,
        },
      ],
    );
    assert.deepEqual(
      runtimeMessages.map(({ message, ruleId, severity }) => ({
        message,
        ruleId,
        severity,
      })),
      [
        {
          message:
            "'cloudflare:workers' import is restricted from being used by a pattern. Cloudflare imports belong in the infrastructure adapter.",
          ruleId: "no-restricted-imports",
          severity: 2,
        },
      ],
    );
    assert.deepEqual(
      adapterMessages.map(({ message, ruleId, severity }) => ({
        message,
        ruleId,
        severity,
      })),
      [
        {
          message:
            "'../infrastructure/cloudflare/read-compatibility-runtime.js' import is restricted from being used by a pattern. Cloudflare adapter imports belong in a composition root.",
          ruleId: "no-restricted-imports",
          severity: 2,
        },
      ],
    );
  });

  test(`${eslintName} permits provider-neutral imports`, async () => {
    const { Linter } = await import(eslintPackage);
    const linter = new Linter({ configType: "flat" });

    assert.deepEqual(
      linter.verify(
        'import { requestContext } from "../ports/request-context.js";\n',
        [cloudflareIsolation],
        { filename: "src/application/example.ts" },
      ),
      [],
    );
  });

  test(`${eslintName} permits Cloudflare adapter imports in a composition root`, async () => {
    const { Linter } = await import(eslintPackage);
    const linter = new Linter({ configType: "flat" });

    assert.deepEqual(
      linter.verify(
        'import { readCompatibilityRuntime } from "../../../src/infrastructure/cloudflare/read-compatibility-runtime";\n',
        [cloudflareIsolation],
        { filename: "app/api/compatibility/route.ts" },
      ),
      [],
    );
  });
}

test("the complete Cloudflare policy is available as a separate flat config array", () => {
  assert.ok(Array.isArray(isolation.cloudflareIsolationConfigs));
});

const adapterAlias = "@/src/infrastructure/cloudflare/example";
const adapterRelative = "../infrastructure/cloudflare/example";
const adapterFromRootChild = "../src/infrastructure/cloudflare/example";
const adapterFromAppRoute = "../../../src/infrastructure/cloudflare/example";
const openNext = "@opennextjs/cloudflare";
const workersRuntime = "cloudflare:workers";
const workerTypes = "@cloudflare/workers-types";
const namedImport = 'import { example } from "SOURCE";';
const typeImport = 'import type { Example } from "SOURCE";';
const starExport = 'export * from "SOURCE";';

const staticStatements = [
  namedImport,
  'import "SOURCE";',
  typeImport,
  'export { example } from "SOURCE";',
  starExport,
  'export type { Example } from "SOURCE";',
];

const adapterCases = [
  ["src/application/nested/example.ts", "../../infrastructure/cloudflare/example", false],
  ["src/example.ts", "./infrastructure/cloudflare/example", false],
  ["src/domain/example.ts", adapterAlias, false],
  ["src/presentation/example.tsx", adapterRelative, false],
  ["src/content/example.ts", "@/src/infrastructure/cloudflare", false],
  ["src/infrastructure/observability/server-reporter.ts", "../cloudflare/observability-context", false],
  ["src/infrastructure/example.ts", "./cloudflare/observability-context", false],
  ["src/infrastructure/observability/transactional-email-events.ts", adapterAlias, false],
  ["app/page.tsx", adapterFromRootChild, false],
  ["app/api/another/route.ts", adapterFromAppRoute, false],
  ["tests/unit/example.ts", "../../src/infrastructure/cloudflare/example", false],
  ["tests/component/example.tsx", adapterAlias, false],
  ["tests/contract/example.ts", adapterAlias, false],
  ["tests/integration/ordinary.test.ts", adapterAlias, false],
  ["vitest.config.ts", "./src/infrastructure/cloudflare/example", false],
  ["src/composition-extra/example.ts", adapterAlias, false],
  ["src/infrastructure/cloudflare-extra/example.ts", adapterAlias, false],
  ["src/infrastructure/cloudflare/example.ts", "../cloudflare/example", true],
  ["app/api/health/route.ts", adapterAlias, true],
  ["app/api/health/route.ts", adapterFromAppRoute, true],
  ["app/api/compatibility/route.ts", adapterAlias, true],
  ["app/api/compatibility/route.ts", "../../../src/infrastructure/cloudflare/read-compatibility-runtime", true],
  ["tests/integration/fixtures/job-worker.mjs", "../../../src/infrastructure/cloudflare/job-delivery.ts", true],
  ["tests/integration/cloudflare/example.ts", adapterAlias, true],
  ["tests/bindings/application-persistence.test.ts", adapterAlias, true],
  ["src/application/example.ts", "../ports/request-context.js", true],
  ["src/application/example.ts", "../cloudflare/example", true],
  ["src/application/example.ts", "@/src/infrastructure/cloudflare-extra/example", true],
  ["src/application/example.ts", "@/src/content/infrastructure/cloudflare/example", true],
];

const providerCases = [
  ["src/domain/example.ts", workersRuntime, false],
  ["src/application/example.ts", openNext, false],
  ["src/infrastructure/observability/server-reporter.ts", openNext, false],
  ["src/composition/example.ts", openNext, false],
  ["app/api/health/route.ts", workersRuntime, false],
  ["app/api/compatibility/route.ts", openNext, false],
  ["another.config.ts", openNext, false],
  ["tests/unit/example.ts", workerTypes, false, typeImport],
  ["tests/component/example.tsx", openNext, false],
  ["tests/contract/example.ts", "@opennextjs/cloudflare/helpers", false],
  ["tests/integration/ordinary.test.ts", "wrangler", false],
  ["tests/integration/cloudflare-extra/example.ts", workersRuntime, false],
  ["src/infrastructure/cloudflare/example.ts", workersRuntime, true],
  ["next.config.ts", openNext, true],
  ["open-next.config.ts", openNext, true],
  ["worker.mjs", workersRuntime, true],
  ["tests/integration/cloudflare.test.ts", "wrangler", true],
  ["tests/integration/queue-topology.test.ts", "wrangler", true],
  ["tests/integration/health-worker.test.ts", "wrangler", true],
  ["tests/integration/job-worker.test.ts", "wrangler", true],
  ["tests/integration/cloudflare/example.ts", workersRuntime, true],
  ["tests/bindings/application-persistence.test.ts", workerTypes, true, typeImport],
  ["tests/bindings/fixtures/worker.ts", workerTypes, true, typeImport],
  ["tests/bindings/ordinary.test.ts", workerTypes, false, typeImport],
  ["tests/integration/ordinary.test.ts", "wrangler-tools", true],
];

function assertStaticImport(linter, config, filename, source, allowed, statement) {
  const code = statement.replace("SOURCE", source);
  const messages = linter.verify(code, config, { filename });
  const context = `${filename}: ${code}`;

  if (allowed) {
    assert.deepEqual(messages, [], context);
    return;
  }

  assert.deepEqual(
    messages.map(({ ruleId, severity, line }) => ({ ruleId, severity, line })),
    [{ ruleId: "no-restricted-imports", severity: 2, line: 1 }],
    context,
  );
  assert.ok(messages[0].message.includes(source), context);
}

for (const [eslintName, eslintPackage] of eslintPackages) {
  test(`${eslintName} applies the complete static Cloudflare boundary`, async (context) => {
    const { Linter } = await import(eslintPackage);
    const linter = new Linter({ configType: "flat" });
    const config = [
      {
        files: ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"],
        languageOptions: { parser: typescriptEslint.parser },
      },
      ...(isolation.cloudflareIsolationConfigs ?? [cloudflareIsolation]),
    ];

    for (const filename of ["src/application/example.ts", "src/composition/example.ts"]) {
      const allowed = filename === "src/composition/example.ts";
      for (const source of [adapterAlias, adapterRelative]) {
        await context.test(`${filename} with ${source}`, () => {
          for (const statement of staticStatements) {
            assertStaticImport(linter, config, filename, source, allowed, statement);
          }
        });
      }
    }
    for (const [filename, source, allowed] of adapterCases) {
      await context.test(`adapter boundary in ${filename} with ${source}`, () => {
        assertStaticImport(linter, config, filename, source, allowed, starExport);
      });
    }
    for (const [filename, source, allowed, statement = namedImport] of providerCases) {
      await context.test(`provider boundary in ${filename} with ${source}`, () => {
        assertStaticImport(linter, config, filename, source, allowed, statement);
      });
    }
  });
}

const generatedImportRule = "provider-boundaries/import-boundary";
const generatedCases = [
  ["src/domain/model.ts", adapterAlias, namedImport, generatedImportRule],
  ["src/application/port.ts", adapterRelative, typeImport, generatedImportRule],
  ["src/content/catalog.ts", "@/src/composition/server-health", starExport, generatedImportRule],
  ["src/presentation/summary.tsx", "@/src/infrastructure/resend/transactional-email-sender", namedImport, generatedImportRule],
  ["src/sections/summary.tsx", "@/src/composition/server-health", namedImport, generatedImportRule],
  ["src/delivery/health-route.ts", "../composition/server-health", 'export type { Example } from "SOURCE";', generatedImportRule],
  ["src/application/port.ts", "../content/../infrastructure/resend/transactional-email-sender", 'export { example } from "SOURCE";', generatedImportRule],
  ["src/application/port.ts", "@/src/infrastructure/resend/transactional-email-sender", 'import "SOURCE";', generatedImportRule],
  ["src/application/port.ts", "@/src/infrastructure/resend/transactional-email-sender", 'void import("SOURCE");', generatedImportRule],
  ["src/application/port.ts", "../composition/server-health", 'type Example = import("SOURCE").Example;', generatedImportRule],
  ["src/application/port.ts", "@/src/composition/server-health", 'void import(`SOURCE`);', generatedImportRule],
  ["src/application/port.ts", "server-health", 'const name = "SOURCE"; void import(`../composition/${name}`);'],
  ["src/domain/model.ts", openNext, namedImport, "no-restricted-imports"],
  ["src/domain/model.ts", workersRuntime, 'void import("SOURCE");', generatedImportRule],
  ["src/application/port.ts", "drizzle-orm", typeImport, "no-restricted-imports"],
  ["src/application/port.ts", "drizzle-orm/sql", 'type Example = import("SOURCE").Example;', generatedImportRule],
  ["tests/unit/ordinary.test.ts", "drizzle-orm", namedImport, "no-restricted-imports"],
  ["tests/bindings/fixtures/schema.ts", "drizzle-orm/sqlite-core", namedImport],
  ["src/content/catalog.ts", "drizzle-orm-extra", namedImport],
  ["src/presentation/summary.tsx", "@/src/infrastructure-extra/example", namedImport],
  ["src/application/port.ts", "@/src/composition-extra/example", namedImport],
  ["src/application/port.ts", "@shared/src/infrastructure/cloudflare/example", namedImport],
  ["src/application/port.ts", "../domain/example", typeImport],
  ["src/presentation/error-fallback.tsx", "../infrastructure/observability/error-copy", 'import type { ErrorFallbackCopy as Copy } from "SOURCE";'],
  ["src/presentation/error-fallback.tsx", "../infrastructure/observability/error-copy.ts", 'import { type ErrorFallbackCopy } from "SOURCE";'],
  ["src/presentation/error-fallback.tsx", "../infrastructure/observability/error-copy.js", 'import type { ErrorFallbackCopy } from "SOURCE";'],
  ["src/presentation/error-fallback.tsx", "../infrastructure/observability/error-copy", 'import { ErrorFallbackCopy } from "SOURCE";', generatedImportRule],
  ["src/presentation/error-fallback.tsx", "../infrastructure/observability/error-copy.js", 'import { ErrorFallbackCopy } from "SOURCE";', generatedImportRule],
  ["src/presentation/error-fallback.tsx", "../infrastructure/observability/error-copy", 'import { type ErrorFallbackCopy, example } from "SOURCE";', generatedImportRule],
  ["src/presentation/ordinary.tsx", "../infrastructure/observability/error-copy", 'import type { ErrorFallbackCopy } from "SOURCE";', generatedImportRule],
  ["src/infrastructure/observability/server-reporter.ts", "../cloudflare/observability-context", namedImport],
  ["src/infrastructure/observability/server-reporter.ts", "../cloudflare/observability-context.js", namedImport],
  ["src/infrastructure/observability/server-reporter.ts", "../cloudflare/build-information-reader", namedImport, generatedImportRule],
  ["src/infrastructure/observability/server-reporter.ts", "../cloudflare/build-information-reader.js", namedImport, generatedImportRule],
  ["src/infrastructure/observability/ordinary.ts", "../cloudflare/observability-context", namedImport, generatedImportRule],
  ["src/infrastructure/observability/ordinary.ts", "../cloudflare/observability-context.js", namedImport, generatedImportRule],
  ["src/infrastructure/observability/transactional-email-events.ts", "@/src/infrastructure/cloudflare/application-environment", namedImport],
  ["src/infrastructure/observability/transactional-email-events.ts", "@/src/infrastructure/cloudflare/transactional-email-configuration", namedImport, generatedImportRule],
  ["app/api/health/route.ts", "@/src/composition/server-health", namedImport],
  ["app/api/health/route.ts", "@/src/delivery/health-route", namedImport],
  ["src/composition/server-jobs.ts", "@/src/composition/job-handler-composition", 'void import("SOURCE");'],
  ["tests/unit/job-handler-composition.test.ts", "@/src/composition/server-jobs", 'void import("SOURCE");'],
  ["tests/unit/ordinary.test.ts", "@/src/composition/server-jobs", 'void import("SOURCE");', generatedImportRule],
  ["tests/unit/cloudflare-build-information-reader.test.ts", "@/src/infrastructure/cloudflare/build-information-reader", namedImport],
  ["tests/unit/observability-environment.test.ts", "@/src/infrastructure/cloudflare/observability-context", namedImport],
  ["tests/unit/job-delivery.test.ts", "@/src/infrastructure/cloudflare/job-delivery", namedImport],
  ["tests/unit/resend-transactional-email-sender.test.ts", "@/src/infrastructure/resend/transactional-email-sender", namedImport],
  ["tests/unit/ordinary.test.ts", "@/src/infrastructure/resend/transactional-email-sender", namedImport, generatedImportRule],
  ["tests/unit/job-delivery.test.ts", "@/src/infrastructure/cloudflare/build-information-reader", namedImport, generatedImportRule],
  ["tests/unit/health.test.ts", "@/src/infrastructure/memory/build-information-reader", namedImport],
  ["tests/integration/cloudflare/worker.test.ts", workersRuntime, 'void import("SOURCE");'],
];

for (const [eslintName, eslintPackage] of eslintPackages) {
  test(`${eslintName} exposes the opt-in generated app boundary`, () => {
    assert.ok(Array.isArray(isolation.generatedAppProviderBoundaryConfigs));
  });

  test(`${eslintName} enforces the generated app boundary`, async (context) => {
    const { Linter } = await import(eslintPackage);
    const linter = new Linter({ configType: "flat" });
    const config = [
      {
        files: ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"],
        languageOptions: { parser: typescriptEslint.parser },
      },
      ...(isolation.generatedAppProviderBoundaryConfigs ?? isolation.cloudflareIsolationConfigs),
    ];
    for (const [filename, source, statement, expectedRule] of generatedCases) {
      const code = statement.replace("SOURCE", source);
      await context.test(`${filename}: ${code}`, () => {
        const result = linter.verify(code, config, { filename });
        assert.deepEqual(
          result.map(({ severity, ruleId, line }) => ({ severity, ruleId, line })),
          expectedRule === undefined ? [] : [{ severity: 2, ruleId: expectedRule, line: 1 }],
        );
        if (expectedRule !== undefined) assert.ok(result[0].message.includes(source));
      });
    }
  });
}
