import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { assertTransportDiagnostics, createApplicationTransport } from "./application-transport";

function readAllowedPaths(origin: string) {
  const receipt = JSON.parse(readFileSync(".open-next/prepared-artifact.json", "utf8")) as {
    schemaVersion?: number; target?: string; files?: { path: string }[];
  };
  if (receipt.schemaVersion !== 2 || receipt.target !== "staging" || !Array.isArray(receipt.files)) {
    throw new Error("DEPLOYMENT_BROWSER_ARTIFACT_INVALID");
  }
  const assetPrefix = ".open-next/assets/";
  const assetPaths: string[] = receipt.files.flatMap(({ path }) => {
    if (!path.startsWith(assetPrefix)) return [];
    const segments = path.slice(assetPrefix.length).split("/");
    if (segments.some(segment => !segment || segment === "." || segment === "..")) {
      throw new Error("DEPLOYMENT_BROWSER_ARTIFACT_INVALID");
    }
    return [new URL(`/${segments.map(encodeURIComponent).join("/")}`, origin).pathname];
  });
  if (!assetPaths.some(path => path.startsWith("/_next/static/"))) {
    throw new Error("DEPLOYMENT_BROWSER_ARTIFACT_INVALID");
  }
  return new Set(["/", ...assetPaths]);
}

test("renders the protected deployed home with read-only requests", async ({ baseURL, context, page, playwright }, testInfo) => {
  if (!baseURL) throw new Error("DEPLOYMENT_BROWSER_ORIGIN_INVALID");
  const allowedPaths = readAllowedPaths(baseURL);
  const transport = await createApplicationTransport(baseURL, process.env, playwright.request);
  const { origin } = transport.settings;
  let refused = false;

  try {
    assertTransportDiagnostics(transport.settings, testInfo.project.use);
    await transport.installBrowserProtection(context);
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      const exactOrigin = url.origin === origin && !url.username && !url.password && !url.search;
      if (exactOrigin && url.pathname === "/api/observability" && request.method() === "POST" &&
          request.resourceType() === "fetch" && request.headers()["content-type"] === "application/json") {
        // The fixture reports Web Vitals on load. Settle the response inside Chromium.
        await route.fulfill({ status: 204 });
      } else if (exactOrigin && allowedPaths.has(url.pathname) && ["GET", "HEAD"].includes(request.method())) {
        await route.fallback();
      } else {
        refused = true;
        await route.abort("blockedbyclient");
      }
    });
    const response = await page.goto(`${origin}/`, { waitUntil: "networkidle" });
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("main")).toBeVisible();
    await page.close();
  } finally {
    await transport.dispose();
  }
  expect(refused, "The application attempted a request outside the approved browser scope.").toBe(false);
  transport.assertBrowserRequests();
});
