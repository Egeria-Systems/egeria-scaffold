import { applicationEnvironmentRecipeVersions } from "../contracts/profile.js";
import { backgroundJobFiles } from "../catalog/capability-catalog.js";
import type { ContractIssue, ValidationResult } from "../contracts/result.js";
import type { ProfileIdentifier } from "../contracts/profile.js";
import { globModuleEntriesPatch } from "./recipe-lockfiles.js";
import { currentLegacyDependencyPolicy, currentNextVersion, currentViteDependencyPolicy, nextVersionForDependencyPolicy, previousDependencyPolicy, retainedReleasedDependencyPolicy, type RetainedDependencyPolicy } from "./recipe-lockfile-versions.js";
import { deriveTemplateDestination } from "./render-template.js";

export type TemplateCatalogEntry = Readonly<{
  source: string;
  destination: string;
  contentKind: "text" | "binary";
}>;

type TemplateSource = Readonly<{
  source: string;
  destinationSource?: string;
  contentKind: TemplateCatalogEntry["contentKind"];
}>;

function textTemplateSources(sources: readonly string[]): readonly TemplateSource[] {
  return sources.map((source) => ({ source, contentKind: "text" }));
}

const commonTemplateSources = textTemplateSources([
  "common/.github/workflows/deploy.yml.template",
  "common/.github/workflows/quality.yml.template",
  "common/.gitignore.template",
  "common/.nvmrc",
  "common/AGENTS.md.template",
  "common/README.md.template",
  "common/package.json.template",
  "common/pnpm-workspace.yaml",
  "common/apps/web/AGENTS.md.template",
  "common/apps/web/package.json.template",
  "common/apps/web/postcss.config.mjs",
  "common/apps/web/tsconfig.json",
  "common/apps/web/eslint.config.mjs",
  "common/apps/web/next.config.ts",
  "common/apps/web/open-next.config.ts",
  "common/apps/web/instrumentation-client.ts",
  "common/apps/web/instrumentation.ts",
  "common/apps/web/playwright.config.shared.ts",
  "common/apps/web/playwright.deployed.config.ts",
  "common/apps/web/playwright.dev.config.ts",
  "common/apps/web/playwright.preview.config.ts",
  "common/apps/web/playwright.visual.config.ts",
  "common/apps/web/wrangler.jsonc.template",
  "common/apps/web/app/globals.css",
  "common/apps/web/app/layout.tsx",
  "common/apps/web/app/page.tsx",
  "common/apps/web/app/api/observability/route.ts",
  "common/apps/web/app/error.tsx",
  "common/apps/web/app/global-error.tsx",
  "common/apps/web/content/content.config.yaml",
  "common/apps/web/content/en-CA/observability.yaml",
  "common/apps/web/src/content/content-schema.ts",
  "common/apps/web/src/content/content-source.d.ts",
  "common/apps/web/src/content/read-content.ts",
  "common/apps/web/src/infrastructure/cloudflare/observability-context.ts",
  "common/apps/web/src/infrastructure/observability/browser-reporter.ts",
  "common/apps/web/src/infrastructure/observability/error-copy.ts",
  "common/apps/web/src/infrastructure/observability/installed-capability.ts",
  "common/apps/web/src/infrastructure/observability/server-reporter.ts",
  "common/apps/web/src/infrastructure/observability/web-vitals-reporter.tsx",
  "common/apps/web/src/presentation/content-page.tsx",
  "common/apps/web/src/presentation/error-fallback.tsx",
  "common/apps/web/src/sections/section-registry.tsx",
  "common/apps/web/tests/component/content-page.test.tsx",
  "common/apps/web/tests/e2e/site-quality.spec.ts",
  "common/apps/web/tests/setup/component.ts",
  "common/apps/web/tests/unit/content-schema.test.ts",
  "common/apps/web/tests/visual/home-visual.spec.ts",
  "common/apps/web/vitest.config.ts",
] as const);

export const observabilityTransportTemplates = [
  {
    identifier: "observability-server-reporter",
    path: "apps/web/src/infrastructure/observability/server-reporter.ts",
    retained: "sha256:cf0801c20bd1f87b9b724ffa057ff58027da0fac9160e565c17d1afed8687c65",
    current: "sha256:e73443113df1379e06e2f38267bbd49fd2287a2f13b75b2c961b2229549f9ec5",
  },
  {
    identifier: "observability-environment-tests",
    path: "apps/web/tests/unit/observability-environment.test.ts",
    retained: "sha256:c1fab33b036a8933cf14f43d2ca3d6be26de53e778d6057ca814213f897ecb07",
    current: "sha256:ba13b3ea76632e59e0009d551a857f8732a52fce374d5ebf467b8700340409c9",
  },
] as const;

export const resendTransportTemplates = [
  {
    identifier: "transactional-email-resend-adapter",
    path: "apps/web/src/infrastructure/resend/transactional-email-sender.ts",
    retained: "sha256:c1a64fedd6ccb4b560560610bb1b67df68a8a6c48f8d893d44f53c3103fb1357",
    current: "sha256:1288bc3cb93af861f11b399429987d542615eb3b03a958f2769e42f405c22d54",
  },
  {
    identifier: "transactional-email-provider-contract-tests",
    path: "apps/web/tests/unit/resend-transactional-email-sender.test.ts",
    retained: "sha256:735af44aaaa5705cdc0b637a2e87f4e512535b6a19cfc699da9665ff6b0c24c4",
    current: "sha256:f45f1f8124f1d0e1eba73d3a20dc387b98fdb9139aa91ac9b1734c11433fef0d",
  },
] as const;

export const healthDeliveryTemplates = [
  {
    identifier: "app-foundation-health-route-entry",
    path: "apps/web/app/api/health/route.ts",
    retained: "sha256:a27bd1e2c97624c9a86d8415a9f7b093486d8c825c1c3c6f71fa6aa4ed85e790",
    current: "sha256:f4846c113dcf82ec0ef9e4cc6c84059bc26af1b7e4a2052e42cfd2579f24f2c3",
  },
  {
    identifier: "app-foundation-health-application",
    path: "apps/web/src/application/health.ts",
    retained: "sha256:c9c0bb42e519e438c5252c32bc9525e9b7f0b9272ab5b9f51285a97598cf0caa",
    current: "sha256:c3947e74c9f77622eb5fadc509e9fced596f88e8fb2e95c26c99bb59ff43db03",
  },
  {
    identifier: "app-foundation-server-health-composition",
    path: "apps/web/src/composition/server-health.ts",
    retained: "sha256:e74ae05952c40745e06140759a1e19c097877dbb4b296f9a5352172335cc99f9",
    current: "sha256:644ebb0916e5d5fbde9b2399676f5ac435f00729689f13e21c4ef3c1368d0c87",
  },
  {
    identifier: "app-foundation-health-route-delivery",
    path: "apps/web/src/delivery/health-route.ts",
    retained: "sha256:a7b4f14c2b99277b56d4a5ed4d0ec017480365ae2e17d600f159d5db5ffdb71b",
    current: "sha256:47a65edcdf50e703a56db5c80604a57f40ee0063327bd72a2b558992bf61dbfa",
  },
  {
    identifier: "app-foundation-whole-worker-specification",
    path: "apps/web/tests/integration/health-worker.test.ts",
    retained: "sha256:c93e70c1e53ad431d0d43b36cfd506f4dbf7f6ef4bd9ca2f6276ce2720208a27",
    current: "sha256:eaf2dc332f63b91714e185e2f4d4eda38ce5d89f6b9c9f1257f27236c127345c",
  },
  {
    identifier: "app-foundation-health-route-specification",
    path: "apps/web/tests/unit/health-route.test.ts",
    retained: "sha256:4179dde3712ef350b92c501dc737f9806a998c6d29acca90a5de9f6eb05f637a",
    current: "sha256:5e3fa8c66472869f26ec114c0b34c76dbbee9a832a0e2cff8d3468213424a1ad",
  },
] as const;

const appFoundationTemplateSources = textTemplateSources([
  "app-foundation/apps/web/app/api/health/route.ts",
  "app-foundation/apps/web/src/domain/build-information.ts",
  "app-foundation/apps/web/src/application/build-information-reader.ts",
  "app-foundation/apps/web/src/application/request-context.ts",
  "app-foundation/apps/web/src/application/health.ts",
  "app-foundation/apps/web/src/infrastructure/cloudflare/build-information-reader.ts",
  "app-foundation/apps/web/src/infrastructure/memory/build-information-reader.ts",
  "app-foundation/apps/web/src/composition/server-health.ts",
  "app-foundation/apps/web/src/delivery/health-route.ts",
  "app-foundation/apps/web/docs/application-boundaries.md",
  "app-foundation/apps/web/tests/unit/request-context.test.ts",
  "app-foundation/apps/web/tests/unit/build-information.test.ts",
  "app-foundation/apps/web/tests/unit/health.test.ts",
  "app-foundation/apps/web/tests/unit/cloudflare-build-information-reader.test.ts",
  "app-foundation/apps/web/tests/unit/health-route.test.ts",
  "app-foundation/apps/web/tests/integration/health-worker.test.ts",
  "app-foundation/apps/web/vitest.cloudflare.config.ts",
] as const);

const portfolioTemplateSources: readonly TemplateSource[] = [
  ...textTemplateSources([
    "portfolio/apps/web/content/en-CA/long-form/introduction.md.template",
    "portfolio/apps/web/content/en-CA/site.yaml.template",
  ] as const),
  {
    source:
      "portfolio/apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
    contentKind: "binary",
  },
  {
    source:
      "portfolio/apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
    contentKind: "binary",
  },
];


const productionSiteTemplateSources: readonly TemplateSource[] = [
  ...textTemplateSources([
    "site/apps/web/app/page.tsx",
    "site/apps/web/app/not-found.tsx",
    "site/apps/web/app/robots.ts",
    "site/apps/web/app/sitemap.ts",
    "site/apps/web/app/work/error.tsx",
    "site/apps/web/app/work/featured/page.tsx",
    "site/apps/web/app/work/page.tsx",
    "site/apps/web/content/en-CA/long-form/introduction.md.template",
    "site/apps/web/content/en-CA/not-found.yaml.template",
    "site/apps/web/content/en-CA/routing.yaml",
    "site/apps/web/content/en-CA/work-featured.yaml.template",
    "site/apps/web/src/routing/read-routing-content.ts",
    "site/apps/web/src/routing/routing-content-schema.ts",
    "site/apps/web/src/routing/site-page.tsx",
    "site/apps/web/tests/component/site-page.test.tsx",
    "site/apps/web/tests/e2e/site-routing.spec.ts.template",
    "site/apps/web/tests/unit/routing-content.test.ts",
  ] as const),
  {
    source: "site/apps/web/app/about/production-page.tsx",
    destinationSource: "site/apps/web/app/about/page.tsx",
    contentKind: "text",
  },
  {
    source: "site/apps/web/content/en-CA/about.production.yaml.template",
    destinationSource: "site/apps/web/content/en-CA/about.yaml.template",
    contentKind: "text",
  },
  {
    source: "site/apps/web/content/en-CA/site.production.yaml.template",
    destinationSource: "site/apps/web/content/en-CA/site.yaml.template",
    contentKind: "text",
  },
  {
    source:
      "site/apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
    contentKind: "binary",
  },
  {
    source:
      "site/apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
    contentKind: "binary",
  },
];

const bookingCalendlyTemplateSources = textTemplateSources([
  "booking-calendly/apps/web/app/page.tsx",
  "booking-calendly/apps/web/content/en-CA/booking-calendly.yaml",
  "booking-calendly/apps/web/src/integrations/booking-calendly/booking-content.ts",
  "booking-calendly/apps/web/src/integrations/booking-calendly/booking-settings.ts.template",
  "booking-calendly/apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
  "booking-calendly/apps/web/tests/e2e/calendly-booking.spec.ts",
] as const);

const web3FormsTemplateSources = textTemplateSources([
  "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-content-source.d.ts",
  "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-settings.ts.template",
  "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-content.ts",
  "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-form.tsx",
  "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/web3forms-contact.tsx",
  "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-form-placement.tsx",
  "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/submit-contact.ts",
  "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/hcaptcha.tsx",
  "contact-form-web3forms/apps/web/content/en-CA/contact-form-web3forms.yaml",
  "contact-form-web3forms/apps/web/content/fr-CA/contact-form-web3forms.yaml",
  "contact-form-web3forms/apps/web/tests/unit/web3forms-contact.test.ts",
  "contact-form-web3forms/apps/web/tests/component/web3forms-contact.test.tsx",
  "contact-form-web3forms/apps/web/tests/e2e/web3forms-contact.spec.ts",
  "contact-form-web3forms/docs/contact-form-web3forms.md",
]);

export const retainedAnalyticsConsentViews = ["preSession", "session", "withdrawal", "authoredNotices"] as const;
export const freshAnalyticsConsentView = "cookieJarAssertions";

export type RetainedAnalyticsConsentView = typeof retainedAnalyticsConsentViews[number];
export type AnalyticsConsentView = RetainedAnalyticsConsentView | typeof freshAnalyticsConsentView;

export const bookingBrowserSpecification = {
  identifier: "booking-calendly-browser-specification",
  path: "apps/web/tests/e2e/calendly-booking.spec.ts",
  retainedFingerprint: "sha256:2681c0d37352ce70a34009af8776800c5b1fe153419128fea84358616a9f264d",
} as const;

export const contactBrowserSpecification = {
  identifier: "contact-browser-tests",
  path: "apps/web/tests/e2e/web3forms-contact.spec.ts",
  retainedFingerprint: "sha256:a1c7df901de953aeb7a40c7591075374ee787cc53bb616a27e7a64b8ecd93fa2",
} as const;

function consentTemplate(
  identifier: string,
  path: string,
  preSession: string,
  session: string,
  withdrawal = session,
  authoredNotices = withdrawal,
  cookieJarAssertions = authoredNotices,
) {
  const withdrawalDirectory = withdrawal === session ? "consent-session/" : "consent-withdrawal/";
  const authoredNoticesDirectory = authoredNotices === withdrawal ? withdrawalDirectory : "authored-notices/";
  return {
    identifier,
    path,
    fingerprints: { preSession, session, withdrawal, authoredNotices, cookieJarAssertions },
    directories: {
      preSession: "",
      session: "consent-session/",
      withdrawal: withdrawalDirectory,
      authoredNotices: authoredNoticesDirectory,
      cookieJarAssertions: cookieJarAssertions === authoredNotices ? authoredNoticesDirectory : "cookie-jar-assertions/",
    },
  };
}

// The five managed declarations together identify an installed source view.
export const analyticsConsentTemplates = [
  consentTemplate("analytics-runtime", "apps/web/src/integrations/analytics/analytics-runtime.ts",
    "sha256:3dd7170ac3d7e58bc8d6d1cee9fa91c1e7bd4fbbd89b656958f0f750a940f2d2",
    "sha256:34877e6b0fe8a5b9f3c54ef1cf3f60f2edc38e49ccdf081282a09bc2bf068ebb",
    "sha256:269223bdd18e103e57ff49a3f6dcd5b8a5c33da26ca6c722646cd2251c290ad3"),
  consentTemplate("analytics-consent-control", "apps/web/src/integrations/analytics/analytics-consent.tsx",
    "sha256:118bd3ff9e957d61606be15d9d26b11ccc85978aeaf21ee789f5f3dcdf153d44",
    "sha256:9bfe634222501f80462e95397f5bbc6bb9f4f3a0d95f9f3da0a487a92ab0f5e0"),
  consentTemplate("analytics-runtime-specification", "apps/web/tests/unit/analytics-runtime.test.ts",
    "sha256:2d8111516009ed376a5b92d76ea27c49af5df81a437d40fac9eb318494145935",
    "sha256:a7e01363fbda316107ec335d9d91f1ee6034d405feccdc35bf3b75788403bb6b",
    "sha256:d9f8fed9f9072007a61fd40142bcf9db183b68e664f6993ca20c003faaa0cbca"),
  consentTemplate("analytics-consent-component-specification", "apps/web/tests/component/analytics-consent.test.tsx",
    "sha256:40eee3323e4fca5ff60675b1a1d6abd661e594e040ff54703fc1b92936d3dbe1",
    "sha256:d0eac47052d66732dac31d8405793d66d82d9b4e695c670237034d910f019cdc",
    "sha256:d0eac47052d66732dac31d8405793d66d82d9b4e695c670237034d910f019cdc",
    "sha256:e4fa3ae43f8d408e7d0d7214453f6c9bec6da67a40607dbbc3f1f93f99d6476f"),
  consentTemplate("analytics-browser-specification", "apps/web/tests/e2e/analytics-consent.spec.ts",
    "sha256:ad6c1bfe450fe2c12d06ce1650495381e108eec0c1c61d996ef9594393811035",
    "sha256:95865e541192d280b6de84cf4c0f71791331d8b564368f96d64a7b6179a527d5",
    undefined, undefined,
    "sha256:2b93c34cfd43e06f8c3d360f964c1aed01e9e9d06d5ab1062c3f2c0d63baee87"),
] as const;

export const retainedSectionTemplates = [
  ["content-files-schema", "content-files", "apps/web/src/content/content-schema.ts", "sha256:8c8c4fd3412112fa50773ce02756ccf2f97b265c8b609c35b397bcbac8203085"],
  ["section-composition-registry", "section-composition", "apps/web/src/sections/section-registry.tsx", "sha256:f69d5ae9ce4eb7da4b6b76a209c699f8586d886ccdac196dc1299ea6f29720d6"],
] as const;

const retainedSectionSources = new Set([
  "common/apps/web/AGENTS.md.template",
  ...retainedSectionTemplates.map(([, , path]) => `common/${path}`),
]);

const publicContentRoutingSources = new Map([
  ...[
    "site/apps/web/app/sitemap.ts",
    "multilingual/apps/web/app/[locale]/[[...segments]]/page.tsx",
    "multilingual/apps/web/src/integrations/booking/localized-booking.stub.tsx",
    "multilingual/docs/multilingual.md",
  ].map(source => [source, source.replace("/", "/application-environments/public-content-and-routing/")] as const),
  ...[
    "site/application-environments/apps/web/src/routing/routing-content-schema.ts",
    "site/application-environments/apps/web/tests/unit/routing-content.test.ts",
    "multilingual/application-environments/apps/web/app/[locale]/[[...segments]]/page.tsx",
    "multilingual/application-environments/apps/web/src/integrations/booking/localized-booking.calendly.tsx",
    "booking-calendly/application-environments/apps/web/content/fr-CA/booking-calendly.yaml",
  ].map(source => [source, source.replace("/application-environments/", "/application-environments/public-content-and-routing/")] as const),
  ...["portfolio", "site"].flatMap(profile => ["en-CA", "fr-CA"].map(locale => {
    const path = `apps/web/content/${locale}/localized-content.yaml.template`;
    return [`multilingual/${profile}/${path}`, `multilingual/${profile}/application-environments/public-content-and-routing/${path}`] as const;
  })),
  [
    "multilingual/site/apps/web/src/i18n/localized-profile.ts",
    "multilingual/site/application-environments/public-content-and-routing/apps/web/src/i18n/localized-profile.ts",
  ],
]);

const localizedNavigationSources = new Set([
  "multilingual/application-environments/apps/web/src/i18n/localized-content.ts",
  "multilingual/application-environments/apps/web/tests/unit/localized-content.test.ts",
]);

function publicContentRoutingSource(
  source: string,
  multilingual: boolean,
  retainDuplicateLocalizedNavigation?: true,
): string {
  if (multilingual && source === "common/apps/web/app/global-error.tsx") {
    return "multilingual/application-environments/public-content-and-routing/apps/web/app/global-error.tsx";
  }
  if (multilingual && source === "site/application-environments/apps/web/tests/unit/routing-content.test.ts") {
    return source;
  }
  if (localizedNavigationSources.has(source)) {
    const overlay = retainDuplicateLocalizedNavigation ? "public-content-and-routing" : "localized-navigation";
    return source.replace("/application-environments/", `/application-environments/${overlay}/`);
  }
  return publicContentRoutingSources.get(source) ?? source;
}

export const routingSpecificationPath = "apps/web/tests/e2e/site-routing.spec.ts";

export function retainedRoutingSpecificationTemplate(multilingual: boolean): TemplateCatalogEntry {
  return {
    source: multilingual
      ? "multilingual/application-environments/retained-routing-specification/site/apps/web/tests/e2e/site-routing.spec.ts.template"
      : "site/application-environments/retained-routing-specification/apps/web/tests/e2e/site-routing.spec.ts.template",
    destination: routingSpecificationPath,
    contentKind: "text",
  };
}

const analyticsConsentSources = new Map(
  analyticsConsentTemplates.map(template => [`analytics/${template.path}`, template]),
);

const analyticsTemplateSources = textTemplateSources([
  "analytics/apps/web/content/en-CA/analytics.yaml",
  "analytics/apps/web/content/fr-CA/analytics.yaml",
  "analytics/apps/web/src/integrations/analytics/analytics-settings.ts.template",
  "analytics/apps/web/src/integrations/analytics/analytics-provider-contract.ts",
  "analytics/apps/web/src/integrations/analytics/analytics-consent-state.ts",
  "analytics/apps/web/src/integrations/analytics/analytics-runtime.ts",
  "analytics/apps/web/src/integrations/analytics/analytics-content-source.d.ts",
  "analytics/apps/web/src/integrations/analytics/analytics-content.ts",
  "analytics/apps/web/src/integrations/analytics/analytics-consent.tsx",
  "analytics/apps/web/tests/unit/analytics-provider-contract.test.ts",
  "analytics/apps/web/tests/unit/analytics-consent-state.test.ts",
  "analytics/apps/web/tests/unit/analytics-runtime.test.ts",
  "analytics/apps/web/tests/component/analytics-consent.test.tsx",
  "analytics/apps/web/tests/e2e/analytics-consent.spec.ts",
  "analytics/docs/analytics.md",
] as const);

function analyticsLayoutSource(includeMultilingual: boolean): TemplateSource {
  return {
    source: includeMultilingual
      ? "analytics/multilingual/apps/web/app/layout.tsx"
      : "analytics/apps/web/app/layout.tsx",
    destinationSource: "common/apps/web/app/layout.tsx",
    contentKind: "text",
  };
}

const multilingualCommonTemplateSources = textTemplateSources([
  "multilingual/apps/web/app/error.tsx",
  "multilingual/apps/web/middleware.ts",
  "multilingual/apps/web/app/layout.tsx",
  "multilingual/apps/web/app/[locale]/layout.tsx",
  "multilingual/apps/web/app/[locale]/[[...segments]]/page.tsx",
  "multilingual/apps/web/app/[locale]/not-found.tsx",
  "multilingual/apps/web/src/i18n/locale.ts",
  "multilingual/apps/web/src/i18n/localized-content.ts",
  "multilingual/apps/web/src/i18n/read-localized-content.ts",
  "multilingual/apps/web/src/presentation/localized-page.tsx",
  "multilingual/apps/web/tests/component/multilingual-page.test.tsx",
  "multilingual/apps/web/tests/e2e/multilingual-routing.spec.ts",
  "multilingual/apps/web/tests/unit/locale.test.ts",
  "multilingual/apps/web/tests/unit/localized-content.test.ts",
  "multilingual/apps/web/tests/visual/home-visual.spec.ts",
  "multilingual/docs/multilingual.md",
] as const);

function multilingualProfileSources(
  profile: "portfolio" | "site",
): readonly TemplateSource[] {
  return [
    {
      source: `multilingual/${profile}/apps/web/src/i18n/localized-profile.ts`,
      destinationSource: "common/apps/web/src/i18n/localized-profile.ts",
      contentKind: "text",
    },
    ...["en-CA", "fr-CA"].map((locale) => ({
      source: `multilingual/${profile}/apps/web/content/${locale}/localized-content.yaml.template`,
      destinationSource: `common/apps/web/content/${locale}/localized-content.yaml.template`,
      contentKind: "text" as const,
    })),
    ...(profile === "site"
      ? [
          {
            source: "multilingual/site/apps/web/app/sitemap.ts",
            destinationSource: "site/apps/web/app/sitemap.ts",
            contentKind: "text" as const,
          },
          {
            source:
              "multilingual/site/apps/web/tests/e2e/site-routing.spec.ts.template",
            destinationSource:
              "site/apps/web/tests/e2e/site-routing.spec.ts.template",
            contentKind: "text" as const,
          },
        ]
      : []),
  ];
}

function multilingualBookingSource(
  includeBookingCalendly: boolean,
): TemplateSource {
  return {
    source: includeBookingCalendly
      ? "multilingual/apps/web/src/integrations/booking/localized-booking.calendly.tsx"
      : "multilingual/apps/web/src/integrations/booking/localized-booking.stub.tsx",
    destinationSource:
      "common/apps/web/src/integrations/booking/localized-booking.tsx",
    contentKind: "text",
  };
}

const productionSiteBookingHome: TemplateSource = {
  source: "site/apps/web/app/page-with-booking.tsx",
  destinationSource: "site/apps/web/app/page.tsx",
  contentKind: "text",
};

const commonHomeRouteSource = "common/apps/web/app/page.tsx";

const transactionalEmailTemplateSources = textTemplateSources([
  "transactional-email-resend/apps/web/src/application/transactional-email-sender.ts",
  "transactional-email-resend/apps/web/src/infrastructure/resend/transactional-email-sender.ts",
  "transactional-email-resend/apps/web/src/composition/server-transactional-email.ts",
  "transactional-email-resend/apps/web/src/infrastructure/cloudflare/transactional-email-configuration.ts",
  "transactional-email-resend/apps/web/src/infrastructure/observability/transactional-email-events.ts",
  "transactional-email-resend/apps/web/tests/unit/resend-transactional-email-sender.test.ts",
  "transactional-email-resend/apps/web/tests/unit/server-transactional-email.test.ts",
  "transactional-email-resend/apps/web/tests/unit/transactional-email-events.test.ts",
  "transactional-email-resend/docs/transactional-email.md",
]);

const persistenceTemplateSources = textTemplateSources([
  "deployment-cloudflare/apps/web/vitest.bindings.config.ts",
  "application-persistence/apps/web/drizzle.config.ts",
  "application-persistence/apps/web/src/infrastructure/persistence/schema.ts",
  "application-persistence/apps/web/tests/bindings/application-persistence.test.ts",
  "application-persistence/apps/web/tests/bindings/fixtures/schema.ts",
  "application-persistence/apps/web/tests/bindings/fixtures/worker.ts",
  "application-persistence/apps/web/tests/bindings/fixtures/migrations/0000_persistence_fixture.sql",
  "application-persistence/apps/web/tests/bindings/fixtures/migrations/0001_persistence_fixture_index.sql",
  "application-persistence/.github/workflows/migrate-application-database.yml.template",
  "application-persistence/docs/application-persistence.md",
]);

const persistenceSharedTemplateSources: readonly TemplateSource[] = [
  { source: "deployment-cloudflare/application-persistence/apps/web/wrangler.jsonc.template", destinationSource: "common/apps/web/wrangler.jsonc.template", contentKind: "text" },
  { source: "deployment-cloudflare/application-persistence/apps/web/scripts/check-application-database.mjs.template", destinationSource: "common/apps/web/scripts/check-application-database.mjs", contentKind: "text" },
  { source: "deployment-cloudflare/application-persistence/.github/workflows/deploy.yml.template", destinationSource: "common/.github/workflows/deploy.yml.template", contentKind: "text" },
  { source: "standards/application-persistence/.github/workflows/quality.yml.template", destinationSource: "common/.github/workflows/quality.yml.template", contentKind: "text" },
];

const persistenceEnvironmentSource = "application-persistence/application-environments/";
const persistenceTargetSources = new Set([
  "apps/web/src/configuration/application-database.ts",
  "apps/web/tests/unit/application-database-environment.test.ts",
  "apps/web/tests/bindings/fixtures/worker.ts",
  "apps/web/tests/bindings/application-persistence.test.ts",
  "docs/application-persistence.md",
].map(path => persistenceEnvironmentSource + path));

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function remapSourceIssue(
  issue: ContractIssue,
  index: number,
): ContractIssue {
  return {
    ...issue,
    path: ["templates", index, "source"],
  };
}

export function createTemplateCatalog(
  profile: ProfileIdentifier,
  includeBookingCalendly = false,
  recipeVersion: string = applicationEnvironmentRecipeVersions[profile],
  includeMultilingual = false,
  includeAnalytics = false,
  includeApplicationPersistence = false,
  includeFoundation = false,
  includeTransactionalEmail = false,
  includeWeb3Forms = false,
  includeBackgroundJobs = false,
  consentView: AnalyticsConsentView = freshAnalyticsConsentView,
  retainDeployment = true,
  checkedJobAttempts = false,
  retainSections?: true,
  retainPublicContentRouting?: true,
  retainPersistenceTarget?: true,
  retainDependencyPolicy?: RetainedDependencyPolicy,
  retainHealthDelivery?: true,
  retainDuplicateLocalizedNavigation?: true,
  retainObservabilityTransport?: true,
  retainResendTransport?: true,
  releasedStandards = false,
  retainRoutingSpecification?: true,
  retainBookingBrowserSpecification?: true,
  retainContactBrowserSpecification?: true,
): ValidationResult<readonly TemplateCatalogEntry[]> {
  if (recipeVersion !== applicationEnvironmentRecipeVersions[profile]) {
    return { ok: false, issues: [{ code: "TEMPLATE_CATALOG_INVALID", path: ["recipeVersion"], context: { reason: "unsupported-recipe" } }] };
  }
  const app = profile === "app";
  const productionSite = app || profile === "site";
  const releasedStandardsSource = "common/application-environments/released-standards/";
  const usesCurrentWorkspace = retainDependencyPolicy === currentLegacyDependencyPolicy ||
    retainDependencyPolicy === currentViteDependencyPolicy || nextVersionForDependencyPolicy(retainDependencyPolicy) === currentNextVersion ||
    (releasedStandards && retainDependencyPolicy === undefined);
  const workspaceDirectory = retainDependencyPolicy === true
    ? "retained-transitives/"
    : retainDependencyPolicy === previousDependencyPolicy
      ? "retained-cross-spawn-7.1.0/"
      : usesCurrentWorkspace
        ? ""
        : `retained-${retainedReleasedDependencyPolicy}/`;
  const workspaceSource = `common/dependency-security/${workspaceDirectory}pnpm-workspace.yaml`;
  const sources = [
    ...(releasedStandards && (app || includeFoundation) ? [{
      source: releasedStandardsSource + "apps/web/scripts/check-application-boundaries.mjs",
      destinationSource: "common/apps/web/scripts/check-application-boundaries.mjs",
      contentKind: "text" as const,
    }] : []),
    ...(retainDependencyPolicy === true ? [] : [{
      source: "common/dependency-security/" + globModuleEntriesPatch.path,
      destinationSource: "common/" + globModuleEntriesPatch.path,
      contentKind: "text" as const,
    }]),
    {
      source: "common/literal-lint-roots/patches/next-eslint-plugin-next.patch",
      destinationSource: "common/patches/next-eslint-plugin-next.patch",
      contentKind: "text" as const,
    },
    ...(textTemplateSources([
      "common/apps/web/src/configuration/application-environment.ts",
      "common/apps/web/scripts/check-application-environment.mjs",
      "common/apps/web/tests/unit/application-environment.test.ts",
      "common/docs/environments.md",
    ])),
    ...commonTemplateSources.map(entry => releasedStandards && entry.source === "common/apps/web/eslint.config.mjs"
      ? { ...entry, source: releasedStandardsSource + "apps/web/eslint.config.mjs", destinationSource: entry.source }
      : entry.source === "common/pnpm-workspace.yaml"
      ? { ...entry, source: workspaceSource, destinationSource: entry.source }
      : [
      "common/apps/web/package.json.template",
      "common/apps/web/tests/setup/component.ts",
    ].includes(entry.source)
      ? { ...entry, source: entry.source.replace("common/", "common/vitest-five/"), destinationSource: entry.source }
      : entry).filter(
      ({ source }) =>
        !(includeBackgroundJobs && ["common/apps/web/wrangler.jsonc.template", "common/.github/workflows/deploy.yml.template"].includes(source)) &&
        !(includeApplicationPersistence && persistenceSharedTemplateSources.some(({ destinationSource }) => destinationSource === source)) &&
        !(
          (includeBookingCalendly || productionSite) &&
          source === commonHomeRouteSource
        ) &&
        !(
          (includeMultilingual || includeAnalytics || includeWeb3Forms) &&
          source === "common/apps/web/app/layout.tsx"
        ) &&
        !(includeMultilingual && source === "common/apps/web/app/error.tsx") &&
        !(
          includeMultilingual &&
          source === "common/apps/web/tests/visual/home-visual.spec.ts"
        ),
    ),
    ...(profile === "portfolio"
      ? portfolioTemplateSources
      : productionSiteTemplateSources.filter(
            ({ source }) =>
              (!includeBookingCalendly || source !== "site/apps/web/app/page.tsx") &&
              (!includeMultilingual ||
                (source !== "site/apps/web/app/sitemap.ts" &&
                  source !==
                    "site/apps/web/tests/e2e/site-routing.spec.ts.template")),
          )),
    ...(includeBookingCalendly
      ? bookingCalendlyTemplateSources.filter(
          ({ source }) =>
            !productionSite || source !== "booking-calendly/apps/web/app/page.tsx",
        )
      : []),
    ...(includeBookingCalendly && productionSite
      ? [productionSiteBookingHome]
      : []),
    ...(includeMultilingual
      ? [
          ...multilingualCommonTemplateSources.filter(
            ({ source }) =>
              !(
                (includeAnalytics || includeWeb3Forms) &&
                source === "multilingual/apps/web/app/layout.tsx"
              ),
          ),
          ...multilingualProfileSources(profile === "app" ? "site" : profile),
          multilingualBookingSource(includeBookingCalendly),
        ]
      : []),
    ...(includeAnalytics
      ? [...analyticsTemplateSources, ...(includeWeb3Forms ? [] : [analyticsLayoutSource(includeMultilingual)])]
      : []),
    ...((app || includeFoundation) ? appFoundationTemplateSources : []),
    ...(includeTransactionalEmail ? transactionalEmailTemplateSources : []),
    ...(includeWeb3Forms ? [...web3FormsTemplateSources, {
      source: `contact-form-web3forms/apps/web/app/layout${includeMultilingual ? ".multilingual" : ""}${includeAnalytics ? (includeMultilingual ? "-analytics" : ".analytics") : ""}.tsx`,
      destinationSource: "common/apps/web/app/layout.tsx",
      contentKind: "text" as const,
    }] : []),
    ...(includeApplicationPersistence ? [...persistenceTemplateSources, ...persistenceSharedTemplateSources.filter(({ destinationSource }) =>
      !includeBackgroundJobs || destinationSource === undefined || !["common/apps/web/wrangler.jsonc.template", "common/.github/workflows/deploy.yml.template"].includes(destinationSource))] : []),
    ...(includeBackgroundJobs ? [
      ...backgroundJobFiles.map(({ path }) => ({
        source: `background-job-delivery/${(["docs/background-job-delivery.md", "apps/web/tests/integration/job-worker.test.ts", "apps/web/tests/integration/fixtures/job-worker.mjs"].includes(path)) ? "operations/" : ""}${path}`,
        destinationSource: `background-job-delivery/${path}`,
        contentKind: "text" as const,
      })),
      { source: "deployment-cloudflare/background-job-delivery/apps/web/worker.mjs", destinationSource: "common/apps/web/worker.mjs", contentKind: "text" as const },
      { source: "deployment-cloudflare/background-job-delivery/apps/web/scripts/check-job-delivery.mjs", destinationSource: "common/apps/web/scripts/check-job-delivery.mjs", contentKind: "text" as const },
      { source: `deployment-cloudflare/background-job-delivery/apps/web/wrangler${includeApplicationPersistence ? ".persistence" : ""}.jsonc.template`, destinationSource: "common/apps/web/wrangler.jsonc.template", contentKind: "text" as const },
      { source: `deployment-cloudflare/background-job-delivery/.github/workflows/deploy${includeApplicationPersistence ? ".persistence" : ""}.yml.template`, destinationSource: "common/.github/workflows/deploy.yml.template", contentKind: "text" as const },
    ] : []),
  ];
  {
    for (const path of ["apps/web/tests/unit/observability-environment.test.ts", "docs/observability.md", "apps/web/src/configuration/site-origin.ts", "apps/web/src/configuration/application-build.ts",
      "apps/web/tests/unit/site-origin.test.ts", "apps/web/tests/unit/application-build.test.ts",
      "apps/web/scripts/check-prepared-artifact.mjs", "apps/web/scripts/check-deployment-protection.mjs",
      "apps/web/scripts/browser-development-server.ts", "apps/web/scripts/prepare-ci-git.sh",
      "apps/web/tests/scripts/prepared-artifact.test.mjs", "apps/web/tests/scripts/deployment-protection.test.mjs",
      "apps/web/tests/e2e/application-test.ts", "apps/web/tests/e2e/application-transport.ts",
      "apps/web/tests/transport/application-transport.spec.ts", "apps/web/playwright.transport.config.ts"]) {
      sources.push({ source: `common/application-environments/${path}`, destinationSource: `common/${path}`, contentKind: "text" });
    }
  }
  if (((app || includeFoundation))) {
    sources.push({
      source: "app-foundation/application-environments/apps/web/src/infrastructure/cloudflare/application-environment.ts",
      destinationSource: "app-foundation/apps/web/src/infrastructure/cloudflare/application-environment.ts",
      contentKind: "text",
    });
  }
  if ((includeApplicationPersistence)) {
    for (const path of ["apps/web/src/configuration/application-database.ts", "apps/web/tests/unit/application-database-environment.test.ts"]) {
      sources.push({ source: `application-persistence/application-environments/${path}`, destinationSource: `application-persistence/${path}`, contentKind: "text" });
    }
  }
  if ((includeWeb3Forms)) {
    for (const path of ["apps/web/tests/unit/contact-configuration.test.ts", "apps/web/tests/component/contact-availability.test.tsx"]) {
      sources.push({
        source: `contact-form-web3forms/application-environments/${path}`,
        destinationSource: `contact-form-web3forms/${path}`,
        contentKind: "text",
      });
    }
  }
  if ((includeBookingCalendly)) {
    for (const path of [
      "apps/web/content/fr-CA/booking-calendly.yaml",
      "apps/web/tests/unit/booking-configuration.test.ts",
      "apps/web/tests/component/booking-availability.test.tsx",
      "docs/booking-calendly.md",
    ]) {
      sources.push({ source: `booking-calendly/application-environments/${path}`, destinationSource: `booking-calendly/${path}`, contentKind: "text" });
    }
  }
  if ((includeAnalytics)) {
    for (const path of ["apps/web/src/integrations/analytics/analytics-configuration.ts", "apps/web/tests/unit/analytics-configuration.test.ts"]) {
      sources.push({ source: `analytics/application-environments/${path}`, destinationSource: `analytics/${path}`, contentKind: "text" });
    }
  }
  const selectedSources = sources.filter(entry => (entry.source !== "site/apps/web/content/en-CA/routing.yaml")).map((entry) => {

    if ([
      "common/README.md.template", "common/apps/web/app/layout.tsx", "multilingual/apps/web/app/layout.tsx",
      "contact-form-web3forms/apps/web/app/layout.tsx", "contact-form-web3forms/apps/web/app/layout.multilingual.tsx",
      "site/apps/web/src/routing/read-routing-content.ts", "site/apps/web/src/routing/routing-content-schema.ts",
      "site/apps/web/tests/unit/routing-content.test.ts", "site/apps/web/app/robots.ts",
      "site/apps/web/tests/e2e/site-routing.spec.ts.template", "multilingual/site/apps/web/tests/e2e/site-routing.spec.ts.template",
      "multilingual/apps/web/tests/e2e/multilingual-routing.spec.ts",
      "multilingual/apps/web/src/i18n/localized-content.ts",
      "multilingual/apps/web/tests/unit/localized-content.test.ts",
      "multilingual/apps/web/tests/component/multilingual-page.test.tsx",
      "site/apps/web/app/about/production-page.tsx", "site/apps/web/app/work/featured/page.tsx",
    ].includes(entry.source)) {
      const separator = entry.source.indexOf("/");
      return { ...entry, source: `${entry.source.slice(0, separator)}/application-environments${entry.source.slice(separator)}`, destinationSource: entry.destinationSource ?? entry.source };
    }
    if (includeBackgroundJobs) {
      const jobSource = entry.source.replace("background-job-delivery/operations/", "background-job-delivery/");
      if (jobSource.startsWith("deployment-cloudflare/background-job-delivery/")) {
        return { ...entry, source: jobSource.replace("background-job-delivery/", "background-job-delivery/application-environments/") };
      }
      if ([
        "background-job-delivery/apps/web/src/application/job-delivery.ts",
        "background-job-delivery/apps/web/src/application/job-handlers.ts",
        "background-job-delivery/apps/web/src/composition/job-handler-composition.ts",
        "background-job-delivery/apps/web/tests/unit/job-handler-composition.test.ts",
        "background-job-delivery/apps/web/src/infrastructure/memory/job-delivery.ts",
        "background-job-delivery/apps/web/src/infrastructure/cloudflare/job-delivery.ts",
        "background-job-delivery/apps/web/src/composition/server-jobs.ts",
        "background-job-delivery/apps/web/tests/unit/job-delivery.test.ts",
        "background-job-delivery/apps/web/tests/integration/job-worker.test.ts",
        "background-job-delivery/apps/web/tests/integration/fixtures/job-worker.mjs",
        "background-job-delivery/docs/background-job-delivery.md",
      ].includes(jobSource)) {
        const sharedComposition = [
          "background-job-delivery/apps/web/src/application/job-handlers.ts",
          "background-job-delivery/apps/web/src/composition/job-handler-composition.ts",
          "background-job-delivery/apps/web/src/composition/server-jobs.ts",
        ].includes(jobSource);
        const directory = checkedJobAttempts && !sharedComposition ? "application-environments/checked-attempt/" : "application-environments/";
        return { ...entry, source: jobSource.replace("background-job-delivery/", `background-job-delivery/${directory}`), destinationSource: entry.destinationSource ?? jobSource };
      }
    }
    if (includeTransactionalEmail && [
      "transactional-email-resend/apps/web/src/composition/server-transactional-email.ts",
      "transactional-email-resend/apps/web/src/infrastructure/resend/transactional-email-sender.ts",
      "transactional-email-resend/apps/web/tests/unit/resend-transactional-email-sender.test.ts",
      "transactional-email-resend/apps/web/tests/unit/server-transactional-email.test.ts",
      "transactional-email-resend/apps/web/src/infrastructure/observability/transactional-email-events.ts",
      "transactional-email-resend/apps/web/tests/unit/transactional-email-events.test.ts",
      "transactional-email-resend/docs/transactional-email.md",
    ].includes(entry.source)) {
      const transport = resendTransportTemplates.some(({ path }) => entry.source === `transactional-email-resend/${path}`);
      const directory = transport && !retainResendTransport ? "application-environments/resend-transport/" : "application-environments/";
      return {
        ...entry,
        source: entry.source.replace("transactional-email-resend/", `transactional-email-resend/${directory}`),
        destinationSource: entry.destinationSource ?? entry.source,
      };
    }
    if (includeApplicationPersistence) {
      if ([
        "application-persistence/apps/web/tests/bindings/application-persistence.test.ts",
        "application-persistence/apps/web/tests/bindings/fixtures/worker.ts",
        "application-persistence/.github/workflows/migrate-application-database.yml.template",
        "application-persistence/docs/application-persistence.md",
      ].includes(entry.source)) {
        return { ...entry, source: entry.source.replace("application-persistence/", "application-persistence/application-environments/"), destinationSource: entry.destinationSource ?? entry.source };
      }
      if (entry.source.startsWith("deployment-cloudflare/application-persistence/")) {
        return { ...entry, source: entry.source.replace("application-persistence/", "application-persistence/application-environments/") };
      }
    }
    if (includeAnalytics) {
      const composition = includeWeb3Forms && includeBookingCalendly ? "contact-booking" : includeWeb3Forms ? "contact" : includeBookingCalendly ? "booking" : undefined;
      if (entry.source === "common/apps/web/next.config.ts") {
        return { ...entry, source: `analytics/application-environments/apps/web/next.${composition ?? "config"}.ts`, destinationSource: entry.source };
      }
      if (entry.source === "common/apps/web/scripts/check-application-environment.mjs") {
        return { ...entry, source: `analytics/application-environments/apps/web/scripts/check-application-environment${composition === undefined ? "" : `.${composition}`}.mjs`, destinationSource: entry.source };
      }
      const consentTemplate = analyticsConsentSources.get(entry.source);
      if (consentTemplate) {
        const directory = consentTemplate.directories[consentView];
        return { ...entry, source: `analytics/application-environments/${directory}${consentTemplate.path}`, destinationSource: entry.source };
      }
      if ((entry.source.startsWith("analytics/") && !entry.source.startsWith("analytics/application-environments/") && !entry.source.endsWith("analytics-content-source.d.ts")) ||
        ["contact-form-web3forms/apps/web/app/layout.analytics.tsx", "contact-form-web3forms/apps/web/app/layout.multilingual-analytics.tsx"].includes(entry.source)) {
        const separator = entry.source.indexOf("/");
        return { ...entry, source: `${entry.source.slice(0, separator)}/application-environments${entry.source.slice(separator)}`, destinationSource: entry.destinationSource ?? entry.source };
      }
    }
    if (includeBookingCalendly) {
      if (entry.source === `booking-calendly/${bookingBrowserSpecification.path}`) {
        const directory = retainBookingBrowserSpecification ? "" : "authored-fallback/";
        return { ...entry, source: `booking-calendly/application-environments/${directory}${bookingBrowserSpecification.path}`, destinationSource: entry.destinationSource ?? entry.source };
      }
      if (entry.source === "common/apps/web/next.config.ts") {
        return { ...entry, source: `booking-calendly/application-environments/apps/web/next${includeWeb3Forms ? ".contact" : ".config"}.ts`, destinationSource: entry.source };
      }
      if (entry.source === "common/apps/web/scripts/check-application-environment.mjs") {
        return { ...entry, source: `booking-calendly/application-environments/apps/web/scripts/check-application-environment${includeWeb3Forms ? ".contact" : ""}.mjs`, destinationSource: entry.source };
      }
      if ([
        "booking-calendly/apps/web/content/en-CA/booking-calendly.yaml",
        "booking-calendly/apps/web/src/integrations/booking-calendly/booking-content.ts",
        "booking-calendly/apps/web/src/integrations/booking-calendly/booking-settings.ts.template",
        "booking-calendly/apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
        "multilingual/apps/web/app/[locale]/[[...segments]]/page.tsx",
        "multilingual/apps/web/src/integrations/booking/localized-booking.calendly.tsx",
      ].includes(entry.source)) {
        const separator = entry.source.indexOf("/");
        return { ...entry, source: `${entry.source.slice(0, separator)}/application-environments${entry.source.slice(separator)}`, destinationSource: entry.destinationSource ?? entry.source };
      }
    }
    if (includeWeb3Forms) {
      if (entry.source === `contact-form-web3forms/${contactBrowserSpecification.path}`) {
        const directory = retainContactBrowserSpecification ? "" : "authored-wording/";
        return { ...entry, source: `contact-form-web3forms/application-environments/${directory}${contactBrowserSpecification.path}`, destinationSource: entry.destinationSource ?? entry.source };
      }
      if (["common/apps/web/next.config.ts", "common/apps/web/scripts/check-application-environment.mjs"].includes(entry.source)) {
        return { ...entry, source: entry.source.replace("common/", "contact-form-web3forms/application-environments/"), destinationSource: entry.source };
      }
      if ([
        "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-settings.ts.template",
        "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-form-placement.tsx",
        "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-content.ts",
        "contact-form-web3forms/apps/web/content/en-CA/contact-form-web3forms.yaml",
        "contact-form-web3forms/apps/web/content/fr-CA/contact-form-web3forms.yaml",
        "contact-form-web3forms/apps/web/tests/component/web3forms-contact.test.tsx",
        "contact-form-web3forms/docs/contact-form-web3forms.md",
      ].includes(entry.source)) {
        return { ...entry, source: entry.source.replace("contact-form-web3forms/", "contact-form-web3forms/application-environments/").replace(/\.template$/u, ""), destinationSource: entry.source };
      }
    }
    const common = [
      "common/.github/workflows/deploy.yml.template", "common/apps/web/tests/e2e/site-quality.spec.ts",
      "common/apps/web/playwright.config.shared.ts", "common/apps/web/playwright.deployed.config.ts", "common/apps/web/playwright.preview.config.ts", "common/apps/web/playwright.dev.config.ts",
      "common/apps/web/next.config.ts", "common/apps/web/wrangler.jsonc.template", "common/apps/web/AGENTS.md.template",
      "common/apps/web/src/infrastructure/cloudflare/observability-context.ts",
      "common/apps/web/src/infrastructure/observability/browser-reporter.ts",
    ].includes(entry.source);
    const transport = observabilityTransportTemplates.find(({ path }) =>
      (entry.destinationSource ?? entry.source) === `common/${path}`,
    );
    if (transport !== undefined) {
      const sourcePath = retainObservabilityTransport ? transport.path : `observability-transport/${transport.path}`;
      return { ...entry, source: `common/application-environments/${sourcePath}`, destinationSource: `common/${transport.path}` };
    }
    const health = healthDeliveryTemplates.find(({ path }) => entry.source === `app-foundation/${path}`);
    if (health !== undefined) {
      if (retainHealthDelivery && health.path === "apps/web/src/application/health.ts") return entry;
      const source = retainHealthDelivery ? health.path : `health-operation/${health.path}`;
      return {
        ...entry,
        source: `app-foundation/application-environments/${source}`,
        destinationSource: entry.source,
      };
    }
    const foundation = entry.source === "app-foundation/apps/web/docs/application-boundaries.md";
    return common || foundation
      ? { ...entry, source: entry.source.replace(common ? "common/" : "app-foundation/", common ? "common/application-environments/" : "app-foundation/application-environments/"), destinationSource: entry.source }
      : entry;
  });
  const buildSources = retainDeployment ? selectedSources : selectedSources.map(entry => {
    const destinationSource = entry.destinationSource ?? entry.source;
    if (destinationSource === "common/apps/web/next.config.ts" || destinationSource === "common/apps/web/scripts/check-application-environment.mjs") {
      const suffix = destinationSource === "common/apps/web/next.config.ts" ? ".template" : "";
      return { ...entry, source: destinationSource.replace("common/", "common/application-environments/public-build/") + suffix, destinationSource };
    }
    if (destinationSource.endsWith("/apps/web/app/layout.tsx")) {
      return { ...entry, source: entry.source.replace("/application-environments/", "/application-environments/public-build/"), destinationSource };
    }
    return entry;
  });
  if (!retainDeployment) {
    for (const file of ["public-build.ts.template", "document-metadata.ts"]) {
      const destinationSource = `common/apps/web/src/configuration/${file}`;
      buildSources.push({ source: destinationSource.replace("common/", "common/application-environments/"), destinationSource, contentKind: "text" });
    }
  }
  const destinations = new Set<string>();
  const entries: TemplateCatalogEntry[] = [];

  for (const [index, { source, destinationSource, contentKind }] of buildSources.entries()) {
    const destinationResult = deriveTemplateDestination(
      destinationSource ?? source,
    );

    if (!destinationResult.ok) {
      return {
        ok: false,
        issues: destinationResult.issues.map((issue) =>
          remapSourceIssue(issue, index),
        ),
      };
    }

    if (destinations.has(destinationResult.value)) {
      return {
        ok: false,
        issues: [
          {
            code: "TEMPLATE_DESTINATION_DUPLICATE",
            path: ["files", destinationResult.value],
            context: { reason: "duplicate-destination" },
          },
        ],
      };
    }

    const templateSource = !retainPersistenceTarget && persistenceTargetSources.has(source)
      ? source.replace(persistenceEnvironmentSource, persistenceEnvironmentSource + "target-validation/")
      : retainSections && retainedSectionSources.has(destinationSource ?? source)
      ? (destinationSource ?? source).replace("common/", "common/application-environments/retained-sections/")
      : retainPublicContentRouting ? source : publicContentRoutingSource(source, includeMultilingual, retainDuplicateLocalizedNavigation);
    const selectedSource = retainRoutingSpecification && destinationResult.value === routingSpecificationPath
      ? retainedRoutingSpecificationTemplate(includeMultilingual).source
      : templateSource;
    destinations.add(destinationResult.value);
    entries.push({ source: selectedSource, destination: destinationResult.value, contentKind });
  }

  return {
    ok: true,
    value: [...entries].sort((left, right) =>
      compareText(left.destination, right.destination),
    ),
  };
}
