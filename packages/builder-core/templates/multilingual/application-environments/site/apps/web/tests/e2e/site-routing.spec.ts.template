import { readFileSync } from "node:fs";
import { parseDocument } from "yaml";
import { expect, test, type Page } from "./application-test";

type MenuItem = Readonly<{ href: string; label: string }>;
type PageCopy = Readonly<{ title: string; description: string; heading: string }>;

function invalidInput(field: string, expectation: string): never {
  throw new Error(`ROUTING_TEST_CONTENT_INVALID: ${field} (expected ${expectation})`);
}

function requiredRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalidInput(field, "object");
  }
  return value as Record<string, unknown>;
}

function requiredList(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) return invalidInput(field, "array");
  return value;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    return invalidInput(field, "non-empty string");
  }
  return value;
}

function readYaml(file: string): Record<string, unknown> {
  let source: string;
  try {
    source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  } catch {
    return invalidInput(file, "readable YAML");
  }
  const document = parseDocument(source, {
    version: "1.2",
    schema: "core",
    resolveKnownTags: false,
    strict: true,
    stringKeys: true,
    uniqueKeys: true,
  });
  if (document.errors.length > 0 || document.warnings.length > 0) {
    return invalidInput(file, "valid YAML");
  }
  let value: unknown;
  try {
    value = document.toJS({ maxAliasCount: 0, mapAsMap: false });
  } catch {
    return invalidInput(file, "valid YAML");
  }
  return requiredRecord(value, file);
}

function readNavigation(value: unknown, field: string): readonly MenuItem[] {
  return requiredList(value, field).map((item, index) => {
    const path = `${field}[${index}]`;
    const entry = requiredRecord(item, path);
    return {
      href: requiredText(entry.href, `${path}.href`),
      label: requiredText(entry.label, `${path}.label`),
    };
  });
}

function enabledHeroHeading(value: unknown, field: string): string {
  const enabled = requiredList(value, field).map((item, index) => {
    const path = `${field}[${index}]`;
    const section = requiredRecord(item, path);
    const type = requiredText(section.type, `${path}.type`);
    if (typeof section.enabled !== "boolean") {
      return invalidInput(`${path}.enabled`, "boolean");
    }
    return { section, path, type, enabled: section.enabled };
  }).filter(section => section.enabled);
  const hero = enabled[0];
  if (hero?.type !== "hero" || enabled.filter(section => section.type === "hero").length !== 1) {
    return invalidInput(field, "exactly one enabled hero as the first enabled section");
  }
  const content = requiredRecord(hero.section.content, `${hero.path}.content`);
  return requiredText(content.heading, `${hero.path}.content.heading`);
}

function readPageCopy(
  metadataValue: unknown, sectionsValue: unknown, metadataField: string, sectionsField: string,
): PageCopy {
  const metadata = requiredRecord(metadataValue, metadataField);
  return {
    title: requiredText(metadata.title, `${metadataField}.title`),
    description: requiredText(metadata.description, `${metadataField}.description`),
    heading: enabledHeroHeading(sectionsValue, sectionsField),
  };
}

async function expectPageCopy(page: Page, copy: PageCopy): Promise<void> {
  await expect(page).toHaveTitle(copy.title);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", copy.description);
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveCount(1);
  await expect(heading).toHaveText(copy.heading);
  await expect(heading).toBeVisible();
}

const locales = ["en-CA", "fr-CA"] as const;
type Locale = typeof locales[number];
type LocaleSwitch = MenuItem & Readonly<{ language: Locale }>;

async function expectNavigation(
  page: Page, menu: readonly MenuItem[], path: string | undefined, localeSwitch: LocaleSwitch,
): Promise<void> {
  const navigation = page.locator("nav");
  await expect(navigation).toHaveCount(1);
  const links = navigation.locator("a:not([hreflang])");
  await expect(links).toHaveCount(menu.length);
  for (const [index, item] of menu.entries()) {
    await expect(links.nth(index)).toHaveText(item.label);
    await expect(links.nth(index)).toHaveAttribute("href", item.href);
    await expect(links.nth(index)).toBeVisible();
  }
  const current = menu.find(item => item.href === path);
  const currentLinks = navigation.locator('a[aria-current]:not([aria-current=""]):not([aria-current="false" i])');
  await expect(currentLinks).toHaveCount(current === undefined ? 0 : 1);
  if (current !== undefined) {
    await expect(currentLinks).toHaveAttribute("href", current.href);
    await expect(currentLinks).toHaveAttribute("aria-current", "page");
  }

  const switchLink = navigation.locator("a[hreflang]");
  await expect(switchLink).toHaveCount(1);
  await expect(switchLink).toHaveAttribute("hreflang", localeSwitch.language);
  await expect(switchLink).toHaveAttribute("href", localeSwitch.href);
  await expect(switchLink).toHaveText(localeSwitch.label);
  await expect(switchLink).toBeVisible();
}

const routes = [
  { page: "home", suffix: "" },
  { page: "about", suffix: "/about" },
  { page: "workFeatured", suffix: "/work/featured" },
] as const;

function localizedPath(locale: Locale, suffix: string): string {
  return `/${locale}${suffix}`;
}

function otherLocale(locale: Locale): Locale {
  return locale === "en-CA" ? "fr-CA" : "en-CA";
}

function authoredPage(value: unknown, field: string): PageCopy {
  const page = requiredRecord(value, field);
  return readPageCopy(page.metadata, page.sections, `${field}.metadata`, `${field}.sections`);
}

function readCatalog(locale: Locale) {
  const file = `content/${locale}/localized-content.yaml`;
  const catalog = readYaml(file);
  const pages = requiredRecord(catalog.pages, `${file}:pages`);
  const localeSwitch = requiredRecord(catalog.localeSwitch, `${file}:localeSwitch`);
  return {
    locale,
    menu: readNavigation(catalog.navigation, `${file}:navigation`),
    switchLabel: requiredText(localeSwitch.label, `${file}:localeSwitch.label`),
    routes: routes.map(route => ({
      suffix: route.suffix,
      copy: authoredPage(pages[route.page], `${file}:pages.${route.page}`),
    })),
    notFound: authoredPage(catalog.notFound, `${file}:notFound`),
  };
}

const catalogs = locales.map(readCatalog);
const siteOrigin = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").origin;

function parseSitemapAlternates(source: string) {
  const entries = new Map<string, Map<string, string>>();
  for (const match of source.matchAll(/<url>([\s\S]*?)<\/url>/gu)) {
    const body = match[1] ?? "";
    const location = body.match(/<loc>([^<]+)<\/loc>/u)?.[1];
    if (location === undefined) continue;
    entries.set(
      location,
      new Map(
        [...body.matchAll(
          /<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\s*\/>/gu,
        )].map((alternate) => [alternate[1] ?? "", alternate[2] ?? ""]),
      ),
    );
  }
  return entries;
}

test("serves localized route metadata and active navigation across nested routes", async ({
  openApplicationPage, page,
}) => {
  for (const catalog of catalogs) {
    const alternateLocale = otherLocale(catalog.locale);
    for (const route of catalog.routes) {
      const path = localizedPath(catalog.locale, route.suffix);
      const response = await openApplicationPage(page, path);
      expect(response?.status()).toBe(200);
      expect(new URL(page.url()).pathname).toBe(path);
      await expectPageCopy(page, route.copy);
      await expect(page.locator("html")).toHaveAttribute("lang", catalog.locale);
      await expectNavigation(page, catalog.menu, path, {
        language: alternateLocale,
        href: localizedPath(alternateLocale, route.suffix),
        label: catalog.switchLabel,
      });
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href", new URL(path, siteOrigin).href,
      );
      for (const locale of locales) {
        await expect(
          page.locator(`link[rel="alternate"][hreflang="${locale}"]`),
        ).toHaveAttribute("href", new URL(localizedPath(locale, route.suffix), siteOrigin).href);
      }
    }
  }
});

test("publishes localized discovery, redirects, and not-found behavior", async ({
  openApplicationPage, page,
  getApplicationResponse,
}) => {
  const sitemap = await getApplicationResponse("/sitemap.xml");
  expect(sitemap.ok()).toBe(true);
  const sitemapAlternates = parseSitemapAlternates(await sitemap.text());
  for (const route of routes) {
    const expectedAlternates = new Map(locales.map(locale => [
      locale, new URL(localizedPath(locale, route.suffix), siteOrigin).href,
    ]));
    for (const location of expectedAlternates.values()) {
      expect(sitemapAlternates.get(location)).toEqual(expectedAlternates);
    }
  }

  const robots = await getApplicationResponse("/robots.txt");
  expect(robots.ok()).toBe(true);
  const robotsContent = await robots.text();
  expect(robotsContent).toContain(`${siteOrigin}/sitemap.xml`);
  expect(robotsContent).toContain(process.env.APPLICATION_ENVIRONMENT === "production" ? "Allow: /" : "Disallow: /");

  for (const catalog of catalogs) {
    const work = await openApplicationPage(page, localizedPath(catalog.locale, "/work"));
    expect(work?.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/${catalog.locale}/work/featured$`, "u"));

    const missing = await openApplicationPage(page, localizedPath(catalog.locale, "/missing-page"));
    expect(missing?.status()).toBe(404);
    expect(new URL(page.url()).pathname).toBe(localizedPath(catalog.locale, "/missing-page"));
    expect(await page.locator('meta[name="robots"]').evaluateAll(elements => elements.map(element => element.getAttribute("content")).join(","))).toContain("noindex");
    await expectPageCopy(page, catalog.notFound);
    await expect(page.locator("html")).toHaveAttribute("lang", catalog.locale);
    const alternateLocale = otherLocale(catalog.locale);
    await expectNavigation(page, catalog.menu, undefined, {
      language: alternateLocale,
      href: localizedPath(alternateLocale, ""),
      label: catalog.switchLabel,
    });
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    await expect(page.locator('link[rel="alternate"]')).toHaveCount(0);
  }
});
