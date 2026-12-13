import { generatedAppProviderBoundaryConfigs } from "@egeria-systems/standards/eslint/cloudflare-isolation";
import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextCoreWebVitals,
  ...nextTypeScript,
  ...generatedAppProviderBoundaryConfigs,
  globalIgnores([
    ".next/**",
    ".open-next/**",
    ".wrangler/**",
    "playwright-report/**",
    "test-results/**",
    "cloudflare-env.d.ts",
    "next-env.d.ts",
  ]),
]);
