import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./application-test";

const themes = {
  stock: {
    headingFont: "Arial, Helvetica, sans-serif",
    colors: {
      link: "rgb(11, 105, 89)",
      "link-hover": "rgb(7, 83, 70)",
      card: "rgb(255, 255, 255)",
      panel: "rgb(11, 105, 89)",
      "panel-ink": "rgb(255, 255, 255)",
      action: "rgb(255, 255, 255)",
      "action-ink": "rgb(11, 105, 89)",
      "action-hover": "rgb(255, 255, 255)",
      "action-ink-hover": "rgb(7, 83, 70)",
    },
  },
  branded: {
    headingFont: "Georgia, serif",
    colors: {
      link: "rgb(61, 50, 142)",
      "link-hover": "rgb(36, 25, 92)",
      card: "rgb(255, 255, 255)",
      panel: "rgb(35, 51, 76)",
      "panel-ink": "rgb(255, 255, 255)",
      action: "rgb(255, 223, 133)",
      "action-ink": "rgb(53, 35, 9)",
      "action-hover": "rgb(255, 243, 206)",
      "action-ink-hover": "rgb(53, 35, 9)",
    },
  },
};

function portfolioSections(page: Page) {
  const cards = page.locator("main #selected-work article");
  const panel = page.locator("main #contact");
  return {
    cards,
    links: cards.getByRole("link"),
    panel,
    action: panel.getByRole("link"),
  };
}

function computedStyle(locator: Locator, property: string) {
  return locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
}

function setRootProperty(page: Page, property: string, value: string) {
  return page.locator("html").evaluate((root, rule) => {
    root.style.setProperty(rule.property, rule.value);
  }, { property, value });
}

async function readPortfolioColors(page: Page) {
  const { cards, links, panel, action } = portfolioSections(page);
  const projectLink = links.first();
  await page.mouse.move(0, 0);
  const [link, card, panelColor, panelInk, actionColor, actionInk] = await Promise.all([
    computedStyle(projectLink, "color"),
    computedStyle(cards.first(), "background-color"),
    computedStyle(panel, "background-color"),
    computedStyle(panel.locator("p"), "color"),
    computedStyle(action, "background-color"),
    computedStyle(action, "color"),
  ]);
  await projectLink.hover();
  const linkHover = await computedStyle(projectLink, "color");
  await action.hover();
  const [actionHover, actionInkHover] = await Promise.all([
    computedStyle(action, "background-color"),
    computedStyle(action, "color"),
  ]);
  await page.mouse.move(0, 0);
  return {
    link,
    "link-hover": linkHover,
    card,
    panel: panelColor,
    "panel-ink": panelInk,
    action: actionColor,
    "action-ink": actionInk,
    "action-hover": actionHover,
    "action-ink-hover": actionInkHover,
  };
}

function luminance(color: string) {
  const channels = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/u.exec(color);
  if (!channels) throw new Error(`Expected an opaque RGB colour, received ${color}`);
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(Number(channels[1])) + 0.7152 * linear(Number(channels[2])) + 0.0722 * linear(Number(channels[3]));
}

function contrast(first: string, second: string) {
  const colors = [luminance(first), luminance(second)];
  return (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05);
}

async function expectVisibleFocus(link: Locator, adjacentColor: string) {
  await expect(link).toBeFocused();
  const outline = await computedStyle(link, "outline-style");
  expect(outline).toBe("solid");
  expect(Number.parseFloat(await computedStyle(link, "outline-width"))).toBeGreaterThan(0);
  const outlineColor = await computedStyle(link, "outline-color");
  const shadowColor = (await computedStyle(link, "box-shadow")).match(/rgb\([^)]+\)/u)?.[0];
  const outlineContrast = contrast(outlineColor, adjacentColor);
  const shadowContrast = shadowColor === undefined ? 0 : contrast(shadowColor, adjacentColor);
  expect(Math.max(outlineContrast, shadowContrast)).toBeGreaterThanOrEqual(3);
}

async function cardPositions(cards: Locator) {
  const [first, second] = await Promise.all([cards.first().boundingBox(), cards.nth(1).boundingBox()]);
  if (!first || !second) throw new Error("Two laid-out project cards are required");
  return { first, second };
}

async function expectPageReflow(page: Page) {
  expect(await page.locator("html").evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
}

test("the home action uses the project stylesheet override", async ({ page, openApplicationPage }) => {
  const response = await openApplicationPage(page, "./");
  expect(response?.ok()).toBe(true);

  const action = page.locator("main #contact").getByRole("link");
  await expect(action).toBeVisible();
  await expect(action).toHaveAttribute("href", "mailto:hello@example.com");
  await expect(action).toHaveCSS("background-color", "rgb(255, 223, 133)");
});

test("the authored site action edit leaves adjacent controls unchanged", async ({ page, openApplicationPage }) => {
  expect((await openApplicationPage(page, "/fr-CA"))?.ok()).toBe(true);
  const action = page.locator("main #contact").getByRole("link");
  const skip = page.locator('a[href="#main-content"]');
  const neighbours = [
    skip,
    page.locator('nav a[aria-current="page"]'),
    page.locator('[data-analytics-consent-action="allow"]'),
    page.getByTestId("booking-link"),
    page.locator('#contact-form button[type="submit"]'),
  ];
  await skip.focus();
  await expect(skip).toBeFocused();
  for (const control of [action, ...neighbours]) await expect(control).toBeVisible();

  const readNeighbourColors = () => Promise.all(neighbours.map(control =>
    control.evaluate(element => {
      const { backgroundColor, borderColor, color, outlineColor } = getComputedStyle(element);
      return { backgroundColor, borderColor, color, outlineColor };
    }),
  ));
  await expect(action).toHaveCSS("background-color", themes.stock.colors.action);
  const coloursBefore = await readNeighbourColors();
  const actionInk = await computedStyle(action, "color");

  await setRootProperty(page, "--design-color-action", "#ffdf85");
  await expect(action).toHaveCSS("background-color", themes.branded.colors.action);
  await expect(action).toHaveCSS("color", actionInk);
  expect(await readNeighbourColors()).toEqual(coloursBefore);
});

for (const [name, theme] of Object.entries(themes)) {
  test(`the ${name} portfolio renders the project-owned palette and headings`, async ({ page, openApplicationPage }) => {
    expect((await openApplicationPage(page, "/fr-CA"))?.ok()).toBe(true);
    await expect(page.locator("html")).toHaveAttribute("lang", "fr-CA");
    const { cards, links, panel } = portfolioSections(page);
    await expect(cards).toHaveCount(2);
    await expect(links).toHaveCount(2);
    const colors = await readPortfolioColors(page);
    expect(colors).toEqual(theme.colors);
    const description = await computedStyle(cards.first().locator("p"), "color");
    for (const [text, background] of [
      [colors.link, colors.card],
      [colors["link-hover"], colors.card],
      [description, colors.card],
      [colors["panel-ink"], colors.panel],
      [colors["action-ink"], colors.action],
      [colors["action-ink-hover"], colors["action-hover"]],
    ] as const) {
      expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5);
    }

    for (const heading of await page.locator("main :is(h1, h2, h3)").all()) {
      await expect(heading).toHaveCSS("font-family", theme.headingFont);
    }
    const fontProbe = page.locator("[data-project-font-probe]");
    await expect(fontProbe.locator("xpath=..")).toHaveCSS("font-family", "monospace");
    await expect(fontProbe).toHaveCSS("font-family", "Arial, Helvetica, sans-serif");
    await setRootProperty(page, "--design-font-body", '"Courier New", monospace');
    await expect(fontProbe).toHaveCSS("font-family", /Courier New/u);
    await expect(panel.locator("p")).toHaveCSS("font-family", /Courier New/u);
  });

  test(`the ${name} portfolio reflows and retains keyboard cues`, async ({ page, openApplicationPage }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 800 });
    expect((await openApplicationPage(page, "/fr-CA"))?.ok()).toBe(true);
    const { cards, links, panel, action } = portfolioSections(page);
    await expect(cards).toHaveCount(2);
    expect((await links.nth(1).textContent())?.trim().length).toBeGreaterThan(55);
    const narrow = await cardPositions(cards);
    expect(narrow.second.x).toBeCloseTo(narrow.first.x);
    expect(narrow.second.y).toBeGreaterThanOrEqual(narrow.first.y + narrow.first.height);
    await expectPageReflow(page);

    await page.setViewportSize({ width: 900, height: 800 });
    const wide = await cardPositions(cards);
    expect(wide.second.y).toBeCloseTo(wide.first.y);
    expect(wide.second.x).toBeGreaterThanOrEqual(wide.first.x + wide.first.width);
    const summary = panel.locator("p");
    const originalSize = Number.parseFloat(await computedStyle(summary, "font-size"));
    await setRootProperty(page, "font-size", "200%");
    expect(Number.parseFloat(await computedStyle(summary, "font-size"))).toBeCloseTo(originalSize * 2);
    await expectPageReflow(page);
    await setRootProperty(page, "font-size", "");

    const firstLink = links.first();
    const secondLink = links.nth(1);
    for (let count = 0; count < 12; count++) {
      await page.keyboard.press("Tab");
      if (await firstLink.evaluate(element => element === document.activeElement)) break;
    }
    await expectVisibleFocus(firstLink, theme.colors.card);
    await page.keyboard.press("Tab");
    await expectVisibleFocus(secondLink, theme.colors.card);
    await page.keyboard.press("Tab");
    await expectVisibleFocus(action, theme.colors.panel);
    for (const link of [firstLink, secondLink, action]) {
      const box = await link.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: testInfo.outputPath("action-keyboard-focus.png") });

    await page.emulateMedia({ forcedColors: "active" });
    await expect(action).toBeFocused();
    await expect(action).toHaveCSS("box-shadow", "none");
    await expect(action).toHaveCSS("outline-style", "solid");
    expect(Number.parseFloat(await computedStyle(action, "outline-width"))).toBeGreaterThan(0);
    await page.screenshot({ path: testInfo.outputPath("action-forced-colors.png") });
    await page.emulateMedia({ forcedColors: "none", reducedMotion: "reduce" });
    await action.evaluate(element => {
      element.style.transitionDuration = "200ms";
      element.style.animationDuration = "200ms";
    });
    for (const property of ["transition-duration", "animation-duration"]) {
      expect(Number.parseFloat(await computedStyle(action, property))).toBeLessThanOrEqual(0.001);
    }

    const accessibility = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(accessibility.violations).toEqual([]);
  });
}

test("the portfolio colour roles can be edited independently", async ({ page, openApplicationPage }) => {
  expect((await openApplicationPage(page, "/fr-CA"))?.ok()).toBe(true);
  const initial = await readPortfolioColors(page);
  const probeColor = "rgb(209, 46, 154)";
  for (const role of Object.keys(initial)) {
    await setRootProperty(page, `--design-color-${role}`, probeColor);
    expect(await readPortfolioColors(page), role).toEqual({ ...initial, [role]: probeColor });
    await setRootProperty(page, `--design-color-${role}`, "");
  }

  await setRootProperty(page, "--design-color-action-ink", initial.action);
  const unreadable = await readPortfolioColors(page);
  expect(contrast(unreadable["action-ink"], unreadable.action)).toBeLessThan(4.5);
});
