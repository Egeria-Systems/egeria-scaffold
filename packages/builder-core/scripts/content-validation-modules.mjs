const localizedContentImports = [
  ['"../content/content-schema"', '"../content-schema.js"'],
  ['"./locale"', '"../locale.js"'],
];
export const contentValidationModules = [
  ["common/apps/web/src/content/content-schema.ts", "content-schema.js", []],
  ["multilingual/apps/web/src/i18n/locale.ts", "locale.js", []],
  ["site/apps/web/src/routing/routing-content-schema.ts", "routing-content-schema.js", [
    ['"../content/content-schema"', '"./content-schema.js"'],
  ]],
  ["site/application-environments/public-content-and-routing/apps/web/src/routing/routing-content-schema.ts", "site-routing-model.js", [
    ['"../content/content-schema"', '"./content-schema.js"'],
  ]],
  ["multilingual/site/application-environments/public-content-and-routing/apps/web/src/i18n/localized-profile.ts", "site/localized-profile.js", [
    ['"../routing/routing-content-schema"', '"../site-routing-model.js"'],
  ]],
  ["multilingual/portfolio/apps/web/src/i18n/localized-profile.ts", "portfolio/localized-profile.js", []],
  ["multilingual/site/apps/web/src/i18n/localized-profile.ts", "site/retained-localized-profile.js", []],
  ["booking-calendly/application-environments/apps/web/src/integrations/booking-calendly/booking-content.ts", "booking-content.js", [
    ['"../../content/content-schema"', '"./content-schema.js"'],
  ], ["frenchBookingContentSource", "bookingContentSource", "readBookingContent"]],
  ["analytics/application-environments/apps/web/src/integrations/analytics/analytics-content.ts", "analytics-content.js", [
    ['"../../content/content-schema"', '"./content-schema.js"'],
  ], ["englishAnalyticsContentSource", "frenchAnalyticsContentSource", "contentByLocale", "readAnalyticsContent"]],
  ["common/apps/web/src/infrastructure/observability/error-copy.ts", "error-copy.js", [
    ['"../../content/content-schema"', '"./content-schema.js"'],
  ], ["observabilityCopySource", "readErrorFallbackCopy"]],
  ...["portfolio", "site"].flatMap((profile) => [
    ["multilingual/application-environments/apps/web/src/i18n/localized-content.ts", `${profile}/retained-localized-content.js`, [
      ...localizedContentImports,
      ['"./localized-profile"', profile === "site" ? '"./retained-localized-profile.js"' : '"./localized-profile.js"'],
    ]],
    ["multilingual/application-environments/public-content-and-routing/apps/web/src/i18n/localized-content.ts", `${profile}/localized-content.js`, [
      ...localizedContentImports,
      ['"./localized-profile"', '"./localized-profile.js"'],
    ]],
    ["multilingual/application-environments/localized-navigation/apps/web/src/i18n/localized-content.ts", `${profile}/unique-localized-content.js`, [
      ...localizedContentImports,
      ['"./localized-profile"', '"./localized-profile.js"'],
    ]],
  ]),
];
