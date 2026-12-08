import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import test from "node:test";

import typescript from "typescript";

async function createWebProject(t, files) {
  const root = await mkdtemp(join(tmpdir(), "application-boundaries-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, "tsconfig.json");
  const config = {
    compilerOptions: {
      jsx: "preserve",
      lib: ["DOM", "ES2022"],
      module: "ESNext",
      moduleResolution: "Bundler",
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: "ES2022",
      types: [],
    },
    include: ["cloudflare-env.d.ts", "src/**/*.ts", "src/**/*.tsx", "tests/**/*.ts", "tests/**/*.tsx"],
  };
  await writeFile(configPath, JSON.stringify(config));
  for (const [name, contents] of Object.entries(files)) {
    const filePath = join(root, name);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, contents);
  }
  return { root, configPath };
}

function assertOrdinaryTypecheckPasses(configPath) {
  const config = typescript.getParsedCommandLineOfConfigFile(configPath, {}, {
    ...typescript.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      assert.fail(typescript.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  });
  assert.deepEqual(config.errors, []);
  const program = typescript.createProgram(config.fileNames, config.options);
  const messages = typescript.getPreEmitDiagnostics(program).map((diagnostic) =>
    typescript.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
  );
  assert.deepEqual(messages, []);
}

const resolvedProviderSources = {
  "cloudflare-env.d.ts": "interface CloudflareEnv { readonly binding: string }",
  "node_modules/drizzle-orm/package.json": '{"name":"drizzle-orm","types":"sql/sql.d.ts"}',
  "node_modules/drizzle-orm/sql/sql.d.ts": "export declare class SQL { private readonly opaque: string; }",
  "src/infrastructure/provider-types.ts": `
    import type { SQL } from "drizzle-orm";
    export type { SQL as ProviderQuery } from "drizzle-orm";
    export declare function readQuery(): Promise<SQL>;
    export type ReexportedBinding = CloudflareEnv;
  `,
  "src/content/worker-bits.d.ts": "export type AdapterBinding = CloudflareEnv;",
};

test("detects resolved provider types in annotations, re-exports and inferred signatures", async (t) => {
  const { root, configPath } = await createWebProject(t, {
    ...resolvedProviderSources,
    "src/domain/ports.ts": `
      import type { SQL } from "drizzle-orm";
      export type QueryPort = (query: SQL) => void;
      export type ImportedQueryKeys = keyof import("drizzle-orm").SQL;
      export interface WorkerPort { read(bindings: CloudflareEnv): Request; }
    `,
    "src/application/aliases.ts": `
      export type { ProviderQuery as Query } from "../infrastructure/provider-types";
      import type { AdapterBinding } from "../content/worker-bits";
      type BindingKeys = keyof AdapterBinding;
      export type LocalProjection = readonly BindingKeys[];
    `,
    "src/application/component-input.tsx": `
      import type { AdapterBinding } from "../content/worker-bits";
      export interface ComponentInput {
        readonly request: Request;
        readonly nested: Promise<{ readonly binding: AdapterBinding }>;
      }
    `,
    "src/application/inferred.ts": `
      import { SQL } from "drizzle-orm";
      import { readQuery } from "../infrastructure/provider-types";
      declare const bindings: CloudflareEnv;
      export const adapter = { input: () => [bindings] };
      export function read() { return readQuery(); }
      export function isQuery(value: unknown) { return value instanceof SQL; }
    `,
    "src/application/reexport.ts": 'export * from "../infrastructure/public-types";',
    "src/infrastructure/public-types.ts": `
      import type { ReexportedBinding } from "./provider-types";
      export type RenderBinding = () => ReexportedBinding;
    `,
  });
  assertOrdinaryTypecheckPasses(configPath);

  const { checkApplicationBoundaryTypes } = await import("../typescript/application-boundaries.mjs");
  const diagnostics = checkApplicationBoundaryTypes(typescript, configPath);
  const observations = diagnostics.map((diagnostic) => {
    assert.equal(diagnostic.code, 98001);
    assert.equal(diagnostic.category, typescript.DiagnosticCategory.Error);
    assert.ok(diagnostic.file);
    assert.ok(diagnostic.start >= 0 && diagnostic.length > 0);
    const { file, start, length, messageText } = diagnostic;
    const origin = /\b(CloudflareEnv|SQL)\b/.exec(messageText)?.[1];
    return [relative(root, file.fileName).split(sep).join("/"), file.text.slice(start, start + length), origin];
  });
  assert.deepEqual(observations.sort(), [
    ["src/application/aliases.ts", "LocalProjection", "CloudflareEnv"],
    ["src/application/aliases.ts", "Query", "SQL"],
    ["src/application/component-input.tsx", "ComponentInput", "CloudflareEnv"],
    ["src/application/inferred.ts", "adapter", "CloudflareEnv"],
    ["src/application/inferred.ts", "isQuery", "SQL"],
    ["src/application/inferred.ts", "read", "SQL"],
    ["src/application/reexport.ts", 'export * from "../infrastructure/public-types";', "CloudflareEnv"],
    ["src/domain/ports.ts", "ImportedQueryKeys", "SQL"],
    ["src/domain/ports.ts", "QueryPort", "SQL"],
    ["src/domain/ports.ts", "WorkerPort", "CloudflareEnv"],
  ].sort());
});

test("checks protected TypeScript modules reached through .mjs and .cjs imports", async (t) => {
  const { root, configPath } = await createWebProject(t, {
    ...resolvedProviderSources,
    "src/domain/worker-port.mts": "export type WorkerPort = (bindings: CloudflareEnv) => void;",
    "src/application/query-port.cts": 'export type QueryPort = (query: import("drizzle-orm").SQL) => void;',
    "src/domain/portable-port.mts": "export type PortablePort = (request: Request) => Response;",
    "src/infrastructure/worker-adapter.cts": "export type WorkerAdapter = (bindings: CloudflareEnv) => void;",
    "src/infrastructure/consumer.ts": `
      import type { WorkerPort } from "../domain/worker-port.mjs";
      import type { QueryPort } from "../application/query-port.cjs";
      import type { PortablePort } from "../domain/portable-port.mjs";
      import type { WorkerAdapter } from "./worker-adapter.cjs";
      export type ConsumerPorts = [WorkerPort, QueryPort, PortablePort, WorkerAdapter];
    `,
  });
  assertOrdinaryTypecheckPasses(configPath);

  const { checkApplicationBoundaryTypes } = await import("../typescript/application-boundaries.mjs");
  const diagnostics = checkApplicationBoundaryTypes(typescript, configPath);
  assert.deepEqual(diagnostics.map(({ code, file, start, length }) => [
    relative(root, file.fileName).split(sep).join("/"), code, file.text.slice(start, start + length),
  ]).sort(), [
    ["src/application/query-port.cts", 98001, "QueryPort"],
    ["src/domain/worker-port.mts", 98001, "WorkerPort"],
  ]);
});

for (const { name, sources, expected } of [
  {
    name: "checks the public value of a CommonJS export assignment",
    sources: {
      "src/application/worker-port.cts": "function port(env: CloudflareEnv) { return env; }\nexport = port;",
      "src/application/portable-port.cts": "function port(request: Request) { return request; }\nexport = port;",
      "src/infrastructure/consumer.ts": `
        import worker from "../application/worker-port.cjs";
        import portable from "../application/portable-port.cjs";
        export const ports = [worker, portable];
      `,
    },
    expected: [["src/application/worker-port.cts", "export = port;", "CloudflareEnv"]],
  },
  {
    name: "checks the directly exposed members of a provider namespace",
    sources: {
      "node_modules/portable-query/package.json": '{"name":"portable-query","types":"index.d.ts"}',
      "node_modules/portable-query/index.d.ts": "export interface SQL { readonly query: string }",
      "src/domain/worker-queries.ts": 'export * as queries from "drizzle-orm";',
      "src/domain/portable-queries.ts": 'export * as queries from "portable-query";',
    },
    expected: [["src/domain/worker-queries.ts", "queries", "SQL"]],
  },
  {
    name: "checks the instantiated signature of a bound public value",
    sources: {
      "src/application/bound-ports.ts": `
        function worker(prefix: string, env: CloudflareEnv): string { return prefix + env.binding; }
        function portable(prefix: string, request: Request): string { return prefix + request.url; }
        export const workerPort = worker.bind(undefined, "x");
        export const portablePort = portable.bind(undefined, "x");
      `,
    },
    expected: [["src/application/bound-ports.ts", "workerPort", "CloudflareEnv"]],
  },
  {
    name: "checks bound callables returned by public factories",
    sources: {
      "src/application/factories.ts": `
        function worker(prefix: string, env: CloudflareEnv): string { return prefix + env.binding; }
        function portable(prefix: string, request: Request): string { return prefix + request.url; }
        export function createWorkerPort() { return worker.bind(undefined, "x"); }
        export async function createWorkerPortAsync() { return worker.bind(undefined, "x"); }
        export async function createPortablePort() { return portable.bind(undefined, "x"); }
        interface RecursiveFactory<Input> { (input: Input): RecursiveFactory<readonly Input[]>; }
        export declare const recursiveFactory: RecursiveFactory<Request>;
      `,
    },
    expected: [
      ["src/application/factories.ts", "createWorkerPort", "CloudflareEnv"],
      ["src/application/factories.ts", "createWorkerPortAsync", "CloudflareEnv"],
    ],
  },
  {
    name: "rejects a provider-bearing public constructor while preserving private constructors",
    sources: {
      "src/application/constructors.ts": `
        export class WorkerPort {
          constructor(env: CloudflareEnv) { void env; }
        }
        export class PrivateWorkerPort {
          private constructor(env: CloudflareEnv) { void env; }
        }
        export class PrivateOverloadedWorkerPort {
          private constructor(env: CloudflareEnv);
          private constructor(env: CloudflareEnv) { void env; }
        }
        class Adapter {
          private read(env: CloudflareEnv): string { return env.binding; }
          publish() { return this.read; }
        }
        export const publishedPort = new Adapter().publish();
      `,
    },
    expected: [
      ["src/application/constructors.ts", "WorkerPort", "CloudflareEnv"],
      ["src/application/constructors.ts", "publishedPort", "CloudflareEnv"],
    ],
  },
]) {
  test(name, async (t) => {
    const { root, configPath } = await createWebProject(t, { ...resolvedProviderSources, ...sources });
    assertOrdinaryTypecheckPasses(configPath);

    const { checkApplicationBoundaryTypes } = await import("../typescript/application-boundaries.mjs");
    const diagnostics = checkApplicationBoundaryTypes(typescript, configPath);
    assert.deepEqual(diagnostics.map(({ category, code, file, start, length, messageText }) => [
      category,
      code,
      relative(root, file.fileName).split(sep).join("/"),
      file.text.slice(start, start + length),
      /\b(CloudflareEnv|SQL)\b/.exec(messageText)?.[1],
    ]), expected.map((entry) => [typescript.DiagnosticCategory.Error, 98001, ...entry]));
  });
}

test("preserves unrelated types, private declarations, and adapters outside the protected exports", async (t) => {
  const { configPath } = await createWebProject(t, {
    ...resolvedProviderSources,
    "node_modules/external-contract/package.json": '{"name":"external-contract","types":"index.d.ts"}',
    "node_modules/external-contract/index.d.ts": `
      export interface ExternalIndex { readonly [key: string]: string | CloudflareEnv; }
    `,
    "src/application/legal.ts": `
      import type { ExternalIndex } from "external-contract";
      import type { ProviderQuery } from "../infrastructure/provider-types";
      import type { AdapterBinding } from "../content/worker-bits";
      interface CloudflareEnv { readonly label: string }
      interface SQL { readonly cursor: number }
      type Chain<Item> = { readonly next?: Chain<readonly Item[]> };
      interface ApplicationDto { readonly value: string }
      export type Contract = (request: Request) => Promise<Response | ApplicationDto | SQL | CloudflareEnv>;
      export type RecursiveContract = Chain<number>;
      export interface PortableIndex extends ExternalIndex { readonly label: string }
      export function health(): string;
      export function health(): string | ProviderQuery { return "healthy"; }
      export class SafeService {
        private bindings?: AdapterBinding;
        #query?: ProviderQuery;
        read(request: Request): Response {
          const internal: ProviderQuery | null = null;
          return new Response(internal ?? request.url);
        }
      }
    `,
    "src/application-extra/neighborhood.ts": "export type OutsideBoundary = CloudflareEnv;",
    "tests/integration/cloudflare/bindings.ts": 'export type BindingSchema = import("drizzle-orm").SQL;',
  });
  assertOrdinaryTypecheckPasses(configPath);

  const { checkApplicationBoundaryTypes } = await import("../typescript/application-boundaries.mjs");
  const diagnostics = checkApplicationBoundaryTypes(typescript, configPath);
  assert.deepEqual(diagnostics.map(({ code, messageText }) => ({ code, messageText })), []);
});

test("returns TypeScript configuration diagnostics and requires an absolute path", async (t) => {
  const { root, configPath } = await createWebProject(t, {
    "src/domain/port.ts": "export type Port = string;",
  });
  const { checkApplicationBoundaryTypes } = await import("../typescript/application-boundaries.mjs");
  assert.throws(() => checkApplicationBoundaryTypes(typescript, "tsconfig.json"), /absolute/);
  const [missing] = checkApplicationBoundaryTypes(typescript, join(root, "missing.json"));
  assert.equal(missing.code, 5083);
  assert.equal(missing.category, typescript.DiagnosticCategory.Error);

  await writeFile(configPath, '{"compilerOptions":{"unknownBoundaryOption":true}}');
  const diagnostics = checkApplicationBoundaryTypes(typescript, configPath);
  assert.deepEqual(diagnostics.map(({ code }) => code), [5023]);
  assert.equal(diagnostics[0].file.fileName, configPath);
});
