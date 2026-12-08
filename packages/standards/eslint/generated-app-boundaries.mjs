import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const protectedDirectories = [
  "src/domain",
  "src/application",
  "src/presentation",
  "src/content",
  "src/sections",
];
const healthDelivery = "src/delivery/health-route.ts";
const unitTestDirectory = "tests/unit";
const infrastructureDirectory = "src/infrastructure";
const compositionDirectory = "src/composition";
const cloudflareDirectory = "src/infrastructure/cloudflare";
const resendDirectory = "src/infrastructure/resend";
const fallbackCopy = "src/infrastructure/observability/error-copy";

const exactAdapterEdges = new Map([
  ["app/api/health/route.ts", ["src/composition/server-health"]],
  ["app/api/compatibility/route.ts", ["src/infrastructure/cloudflare/read-compatibility-runtime"]],
  ["src/infrastructure/observability/server-reporter.ts", ["src/infrastructure/cloudflare/observability-context"]],
  ["src/infrastructure/observability/transactional-email-events.ts", ["src/infrastructure/cloudflare/application-environment"]],
  ["tests/unit/cloudflare-build-information-reader.test.ts", ["src/infrastructure/cloudflare/build-information-reader"]],
  ["tests/unit/health-route.test.ts", ["src/composition/server-health"]],
  ["tests/unit/job-delivery.test.ts", ["src/infrastructure/cloudflare/job-delivery", "src/composition/server-jobs"]],
  ["tests/unit/job-handler-composition.test.ts", ["src/composition/server-jobs"]],
  ["tests/unit/observability-environment.test.ts", ["src/infrastructure/cloudflare/observability-context"]],
  ["tests/unit/resend-transactional-email-sender.test.ts", ["src/infrastructure/resend/transactional-email-sender"]],
  ["tests/unit/server-transactional-email.test.ts", ["src/composition/server-transactional-email"]],
]);

const drizzleModules = {
  regex: "^drizzle-orm(?:/|$)",
  caseSensitive: true,
  message: "Keep Drizzle imports in persistence adapters and their binding tests.",
};

function within(path, directory) {
  return path === directory || path.startsWith(`${directory}/`);
}

function webPath(root, absolutePath) {
  const path = relative(root, absolutePath);
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) return undefined;
  return path.split(sep).join("/");
}

function localModule(root, importer, specifier) {
  if (specifier.startsWith("@/")) return webPath(root, resolve(root, `./${specifier.slice(2)}`));
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return webPath(root, resolve(dirname(importer), specifier));
  }
  return undefined;
}

function literalSpecifier(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return undefined;
}

function matchesModule(dependency, module) {
  return dependency === module || dependency === `${module}.ts` || dependency === `${module}.js`;
}

function isFallbackCopyImport(importer, dependency, node) {
  if (importer !== "src/presentation/error-fallback.tsx" || !matchesModule(dependency, fallbackCopy) ||
      node.type !== "ImportDeclaration" || node.specifiers.length !== 1) return false;
  const [specifier] = node.specifiers;
  return specifier.type === "ImportSpecifier" && specifier.imported.name === "ErrorFallbackCopy" &&
    (node.importKind === "type" || specifier.importKind === "type");
}

function createImportBoundary(providerBoundaries, providerModules) {
  const cloudflarePattern = new RegExp(providerModules.regex, "u");
  const drizzlePattern = new RegExp(drizzleModules.regex, "u");
  return {
    meta: {
      schema: [],
      messages: { outsideBoundary: "Import '{{specifier}}' through the generated application's provider boundary." },
    },
    create(context) {
      const root = context.cwd;
      const sourceFile = resolve(root, context.physicalFilename);
      const importer = webPath(root, sourceFile);
      if (importer === undefined) return {};

      const protectedSource = importer === healthDelivery || protectedDirectories.some(path => within(importer, path));
      const restrictDrizzle = protectedSource || within(importer, unitTestDirectory);
      const cloudflareBoundary = providerBoundaries.some(path => path.endsWith("/**")
        ? within(importer, path.slice(0, -3))
        : importer === path);
      const composition = within(importer, compositionDirectory);
      const platformBoundary = cloudflareBoundary && !within(importer, cloudflareDirectory);
      const exactEdges = exactAdapterEdges.get(importer) ?? [];

      function forbiddenLocalImport(dependency, node) {
        if (protectedSource && (within(dependency, infrastructureDirectory) || within(dependency, compositionDirectory))) {
          return !isFallbackCopyImport(importer, dependency, node);
        }
        if (composition || exactEdges.some(module => matchesModule(dependency, module))) return false;
        if (within(dependency, cloudflareDirectory)) return !cloudflareBoundary;
        if (within(dependency, resendDirectory)) return !within(importer, resendDirectory);
        if (within(dependency, compositionDirectory)) return !platformBoundary;
        return false;
      }

      function check(node, dynamic = false) {
        const specifier = literalSpecifier(node.source);
        if (typeof specifier !== "string") return;
        const dependency = localModule(root, sourceFile, specifier);
        const forbidden = dependency !== undefined
          ? forbiddenLocalImport(dependency, node)
          : dynamic && ((!cloudflareBoundary && cloudflarePattern.test(specifier)) ||
            (restrictDrizzle && drizzlePattern.test(specifier)));
        if (forbidden) context.report({ node: node.source, messageId: "outsideBoundary", data: { specifier } });
      }

      return {
        ImportDeclaration: node => check(node),
        ExportNamedDeclaration: node => check(node),
        ExportAllDeclaration: node => check(node),
        ImportExpression: node => check(node, true),
        TSImportType: node => check(node, true),
      };
    },
  };
}

export function createGeneratedAppBoundaryConfigs({ sourceFiles, providerBoundaries, providerModules, restrictImports }) {
  return [
    {
      name: "@egeria-systems/standards/generated-app-drizzle-imports",
      files: [
        ...[...protectedDirectories, unitTestDirectory].map(directory => [`${directory}/**`, sourceFiles]),
        healthDelivery,
      ],
      rules: restrictImports(providerModules, drizzleModules),
    },
    {
      name: "@egeria-systems/standards/generated-app-import-boundary",
      files: [sourceFiles],
      plugins: {
        "provider-boundaries": { rules: { "import-boundary": createImportBoundary(providerBoundaries, providerModules) } },
      },
      rules: { "provider-boundaries/import-boundary": "error" },
    },
  ];
}
