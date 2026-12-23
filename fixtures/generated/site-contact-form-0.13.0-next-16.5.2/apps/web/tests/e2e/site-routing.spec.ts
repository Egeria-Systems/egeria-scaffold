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

async function expectNavigation(page: Page, menu: readonly MenuItem[], path?: string): Promise<void> {
  const navigation = page.locator("nav");
  await expect(navigation).toHaveCount(1);
  const links = navigation.locator("a");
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
}

const contentRoot = "content/en-CA";
const siteFile = `${contentRoot}/site.yaml`;
const site = readYaml(siteFile);
const menu = readNavigation(site.navigation, `${siteFile}:navigation`);
const home = requiredRecord(site.home, `${siteFile}:home`);

function authoredPage(name: string): PageCopy {
  const file = `${contentRoot}/${name}.yaml`;
  const content = readYaml(file);
  return readPageCopy(content.metadata, content.sections, `${file}:metadata`, `${file}:sections`);
}

const routes = [
  {
    path: "/",
    copy: readPageCopy(site.metadata, home.sections, `${siteFile}:metadata`, `${siteFile}:home.sections`),
  },
  { path: "/about", copy: authoredPage("about") },
  { path: "/work/featured", copy: authoredPage("work-featured") },
] as const;
const notFound = authoredPage("not-found");
const siteOrigin = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").origin;

test("serves route metadata and active navigation across a nested route", async ({
  openApplicationPage, page,
}) => {
  for (const route of routes) {
    const response = await openApplicationPage(page, route.path);
    expect(response?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe(route.path);
    await expectPageCopy(page, route.copy);
    await expectNavigation(page, menu, route.path);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href", route.path === "/" ? siteOrigin : new URL(route.path, siteOrigin).href,
    );
  }
});

test("publishes crawl metadata, redirects the work index, and serves a content-backed not-found page", async ({
  openApplicationPage, page,
  getApplicationResponse,
}) => {
  const sitemap = await getApplicationResponse("/sitemap.xml");
  expect(sitemap.ok()).toBe(true);
  const sitemapContent = await sitemap.text();
  for (const route of routes) {
    expect(sitemapContent).toContain(`<loc>${new URL(route.path, siteOrigin).href}</loc>`);
  }

  const robots = await getApplicationResponse("/robots.txt");
  expect(robots.ok()).toBe(true);
  const robotsContent = await robots.text();
  expect(robotsContent).toContain(`${siteOrigin}/sitemap.xml`);
  expect(robotsContent).toContain(process.env.APPLICATION_ENVIRONMENT === "production" ? "Allow: /" : "Disallow: /");

  const work = await openApplicationPage(page, "/work");
  expect(work?.status()).toBe(200);
  await expect(page).toHaveURL(/\/work\/featured$/u);

  const missing = await openApplicationPage(page, "/missing-page");
  expect(missing?.status()).toBe(404);
  expect(new URL(page.url()).pathname).toBe("/missing-page");
  expect(await page.locator('meta[name="robots"]').evaluateAll(elements => elements.map(element => element.getAttribute("content")).join(","))).toContain("noindex");
  await expectPageCopy(page, notFound);
  await expectNavigation(page, menu);
});
