import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse, stringify } from "yaml";

import {
  createFileSystemRepositoryReader,
  createApplicationEnvironmentRenderingContext,
  createPnpmGeneratedProjectVerifier,
  generateProject,
  inferRepository,
  readVerifiedProjectSnapshot,
} from "../dist/index.js";
import { derivePnpmToolEnvironment } from "../dist/generation/verify-generated-project.js";
import { serializeStateJson } from "../dist/state/codecs.js";
import { runDependencyAudit } from "../../../scripts/lib/dependency-audit.mjs";

const execFileAsync = promisify(execFile);
const projectOwnedUiSpec = "project-owned-ui.spec.ts";
const projectOwnedUiOverlay = new URL("../../../tests/client-journey/" + projectOwnedUiSpec, import.meta.url);
async function prepareObservabilityBrowserProof(app) {
  const reporterPath = join(app, "src/infrastructure/observability/browser-reporter.ts");
  const prefix = await readFile(reporterPath);
  const suffix = Buffer.from("\nexport { sendEnvelope as sendObservabilityEnvelopeForProof };\n");
  await writeFile(reporterPath, Buffer.concat([prefix, suffix]));
  const reporter = await readFile(reporterPath);
  assert.deepEqual(reporter.subarray(0, prefix.length), prefix);
  assert.deepEqual(reporter.subarray(prefix.length), suffix);
  await mkdir(join(app, "app/[locale]/browser-proof"), { recursive: true });
  await writeFile(join(app, "app/[locale]/browser-proof/page.tsx"), [
    '"use client";',
    'import { useEffect } from "react";',
    'import { reportCaughtBrowserError, reportWebVital, sendObservabilityEnvelopeForProof } from "@/src/infrastructure/observability/browser-reporter";',
    'import { submitContact } from "@/src/integrations/contact-form-web3forms/submit-contact";',
    'export default function Proof() {',
    '  useEffect(() => { Object.assign(window, { sendObservabilityEnvelopeForProof }); return () => { Reflect.deleteProperty(window, "sendObservabilityEnvelopeForProof"); }; }, []);',
    '  return <><button onClick={() => reportWebVital({ name: "LCP", value: 12, delta: 1, rating: "good", navigationType: "navigate" })}>Send vital</button>',
    '  <button onClick={() => reportCaughtBrowserError(new Error("Synthetic browser failure"), { operation: "proof-load" })}>Send error</button>',
    '  <button onClick={() => submitContact({ settings: { accessKey: "00000000-0000-4000-8000-000000000001" }, fields: { name: "Synthetic Example", email: "synthetic@example.test", message: "Synthetic test only" }, subject: "Synthetic example", captchaToken: "synthetic-token", signal: new AbortController().signal })}>Send contact</button></>;',
    '}',
  ].join("\n"));
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  return { reporterPrefix: digest(prefix), reporterSuffix: digest(suffix), reporter: digest(reporter), page: digest(await readFile(join(app, "app/[locale]/browser-proof/page.tsx"))) };
}

async function runObservabilityProofHarness() {
  const assert = (await import("node:assert/strict")).default;
  const { createHash } = await import("node:crypto");
  const { once } = await import("node:events");
  const { readFile, writeFile } = await import("node:fs/promises");
  const { createServer } = await import("node:http");
  const { createServer: createSecureServer } = await import("node:https");
  const { resolve } = await import("node:path");
  const { createTestHarness } = await import("wrangler");
  const { chromium } = await import("@playwright/test");
  const { createOperationalEvent, createOperationalErrorReport } = await import("@egeria-systems/observability");
  const { createBrowserErrorEnvelope } = await import("@egeria-systems/observability/browser");
  const target = process.env.APPLICATION_ENVIRONMENT;
  const origin = "https://" + target + ".observability.test:3443";
  const tls = { key: await readFile("observability-proof-key.pem"), cert: await readFile("observability-proof-cert.pem") };
  const screenshots = [];
  let browserIdentity;
  const generated = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  const configuration = { ...generated, main: resolve("observability-proof-worker.mjs"), assets: { ...generated.assets, directory: resolve(".open-next/assets") }, vars: { ...generated.vars, APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_APPLICATION_ENVIRONMENT: "contradictory", NEXT_PUBLIC_SITE_URL: "https://different.observability.test" } };
  delete configuration.env; delete configuration.$schema;
  const configPath = resolve(process.argv[1] + ".wrangler.json");
  await writeFile(configPath, JSON.stringify(configuration));
  const server = createTestHarness({ workers: [{ configPath }] });
  const pair = { BETTER_STACK_INGESTING_HOST: "s123.eu-nbg-2.betterstackdata.com", BETTER_STACK_SOURCE_TOKEN: "controlled-source-value-123456" };
  const outcomes = [];
  const browserOutcomes = [];
  const failures = [];
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  async function bounded(promise, operation) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out: " + operation)), 30_000); })]);
    } finally { clearTimeout(timer); }
  }
  function isControlledDiagnostic(body) {
    return body.type === "error-report" ? body.report.capture.operation === "proof-load" : body.type === "operational-event" && body.event.attributes.metric_name === "LCP" && body.event.attributes.value === 12;
  }
  async function forwardBrowserRequest(url, method, headers, body) {
    return server.fetch(url.pathname + url.search, { method, redirect: "manual", headers: { ...Object.fromEntries(new Headers(headers)), "x-observability-proof-url": url.href }, ...(body === null ? {} : { body }) });
  }
  function createNativeIngress(visibleOrigin, forward, diagnostics, redirectTo) {
    const authority = new URL(visibleOrigin).host;
    const address = new URL(visibleOrigin);
    const port = Number(address.port);
    assert.ok([3101, 3443, 3444].includes(port));
    assert.ok(["127.0.0.1", "localhost", "development.observability.test", "staging.observability.test", "production.observability.test", "alternate.observability.test"].includes(address.hostname));
    const documents = [];
    const failures = [];
    const completions = new Map();
    let automaticVitals = 0;
    const hopHeaders = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];
    const protectedMetadata = headers => Object.fromEntries([...headers].filter(([name]) => ["host", "origin", "cookie", "referer"].includes(name) || name.startsWith("sec-fetch-") || name.startsWith("content-")));
    const listen = address.protocol === "https:" ? createSecureServer : createServer;
    const listener = listen({ requestTimeout: 30_000, headersTimeout: 15_000, ...(address.protocol === "https:" ? tls : {}) }, async (incoming, outgoing) => {
      try {
        assert.equal(incoming.headers.host, authority, "Unexpected HTTP authority");
        assert.ok(incoming.url.startsWith("/") && !incoming.url.startsWith("//"), "Expected origin-form request target");
        const url = new URL(incoming.url, visibleOrigin);
        assert.equal(url.origin, visibleOrigin);
        assert.ok(!url.pathname.startsWith("/__proof"), "Browser ingress cannot access proof controls");
        const body = await bounded((async () => {
          const chunks = []; let bytes = 0;
          for await (const chunk of incoming) { bytes += chunk.length; assert.ok(bytes <= 8192, "Oversized ingress body"); chunks.push(chunk); }
          return Buffer.concat(chunks);
        })(), "native request body");
        const received = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) if (value !== undefined) received.set(name, Array.isArray(value) ? value.join(", ") : value);
        let entry;
        if (url.pathname === "/api/observability") {
          const envelope = JSON.parse(body.toString("utf8"));
          if (!isControlledDiagnostic(envelope)) {
            assert.equal(envelope.type, "operational-event"); assert.equal(envelope.event.name, "browser.web.vital");
            assert.equal(received.has("cookie"), target === "staging" && visibleOrigin === origin); assert.equal(received.has("referer"), false);
            automaticVitals += 1; outgoing.writeHead(202); outgoing.end(); return;
          }
          entry = { url: url.href, method: incoming.method, envelopeType: envelope.type, eventName: envelope.type === "error-report" ? envelope.report.event.name : envelope.event.name, received: protectedMetadata(received), cookie: received.has("cookie"), referrer: received.has("referer"), bodySha256: digest(body) };
          diagnostics.push(entry);
        } else if (url.pathname === "/en-CA/browser-proof") {
          documents.push({ url: url.href, cookieAvailable: received.get("cookie")?.includes("observability_session=synthetic-local-cookie") === true });
        }
        const headers = new Headers(received);
        const nominated = (headers.get("connection") ?? "").split(",").map(name => name.trim().toLowerCase()).filter(Boolean);
        for (const name of nominated) assert.ok(!Object.hasOwn(protectedMetadata(received), name) && !["host", "origin", "cookie", "referer"].includes(name) && !name.startsWith("sec-fetch-") && !name.startsWith("content-"), "Connection must not nominate protected metadata");
        const removed = [];
        for (const name of new Set([...hopHeaders, ...nominated])) if (headers.has(name)) { removed.push(name); headers.delete(name); }
        assert.deepEqual(protectedMetadata(headers), protectedMetadata(received));
        if (entry) entry.forwarding = { headers: protectedMetadata(headers), bodySha256: digest(body), removedHopByHopHeaders: removed };
        const redirect = entry ? redirectTo() : undefined;
        const response = redirect ? new Response(null, { status: 307, headers: { location: redirect } })
          : await bounded(forward(url, incoming.method, headers, body.length ? body : null), "native Worker response");
        if (entry) entry.responseSource = redirect ? "controlled-redirect" : "worker";
        const responseBody = Buffer.from(await bounded(response.arrayBuffer(), "native Worker body"));
        const responseHeaders = new Headers(response.headers);
        const responseNominations = (responseHeaders.get("connection") ?? "").split(",").map(name => name.trim().toLowerCase()).filter(Boolean);
        assert.ok(responseNominations.every(name => hopHeaders.includes(name)), "Response Connection must not nominate application headers");
        // Fetch supplies decoded bytes; this listener frames them for its own HTTP connection.
        for (const name of [...hopHeaders, "content-encoding", "content-length"]) responseHeaders.delete(name);
        for (const [name, value] of responseHeaders) outgoing.setHeader(name, value);
        outgoing.setHeader("content-length", String(responseBody.length));
        if (entry) {
          entry.workerResponse = { status: response.status, bodyBytes: responseBody.length };
          const finished = once(outgoing, "finish").then(() => { entry.nativeResponseFinished = true; });
          finished.catch(() => {}); completions.set(entry, finished);
        }
        outgoing.writeHead(response.status); outgoing.end(responseBody);
      } catch (error) {
        failures.push({ name: error.name, message: error.message });
        if (!outgoing.headersSent) outgoing.writeHead(500);
        outgoing.end();
        if (!incoming.complete) incoming.destroy();
      }
    });
    listener.on("error", error => failures.push({ name: error.name, code: error.code, message: error.message }));
    return {
      documents, failures, completions,
      get automaticVitals() { return automaticVitals; },
      async listen() {
        const listening = once(listener, "listening");
        listener.listen({ host: "127.0.0.1", port, exclusive: true });
        await bounded(listening, "native listener startup");
        assert.deepEqual(listener.address(), { address: "127.0.0.1", family: "IPv4", port });
      },
      async close() {
        if (!listener.listening) return;
        const closed = once(listener, "close");
        listener.close(); listener.closeAllConnections();
        await bounded(closed, "native listener closure");
      },
    };
  }
  const vital = { schemaVersion: "2.0.0", type: "operational-event", event: { schemaVersion: "2.0.0", name: "browser.web.vital", kind: "web.vital", runtime: "browser", severity: "info", occurredAt: "2026-09-27T00:00:00.000Z", context: { eventId: "controlled-vital", service: "web" }, attributes: { metric_name: "LCP", value: 12, delta: 1, rating: "good", navigation_type: "navigate" } } };
  const event = createOperationalEvent({ name: "browser.caught.error", kind: "application.error", runtime: "browser", severity: "error", context: { eventId: "controlled-error", service: "web" }, errorCategory: "unexpected", attributes: { capture_mechanism: "selected-catch", handled: true, operation: "proof-load" } }, { allowedAttributeNames: ["capture_mechanism", "handled", "operation"], clock: { now: () => new Date() } });
  assert.equal(event.ok, true);
  const report = createOperationalErrorReport(event.value, { name: "Error", message: "Synthetic example", stack: "Error: Synthetic example\n    at example (https://staging.observability.test/app.js:12:4)" }, { mechanism: "selected-catch", handled: true, operation: "proof-load" }, {});
  assert.equal(report.ok, true);
  const envelope = createBrowserErrorEnvelope(report.value);
  assert.equal(envelope.ok, true);
  async function control(overrides = {}, omissions = [], behavior = "accept") {
    assert.equal((await server.fetch("/__proof/control", { method: "POST", body: JSON.stringify({ overrides, omissions, behavior }) })).status, 200);
  }
  async function observed() {
    const value = await (await server.fetch("/__proof/observations")).json();
    assert.equal(value.unexpectedOutbound, 0); assert.equal(value.unsafeRecord, false);
    return value;
  }
  async function dispatch(path, body, headers = {}) {
    return server.fetch(path, { method: "POST", redirect: "manual", headers: { "x-observability-proof-url": origin + path, origin, "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  }
  let browser;
  let completed = false;
  try {
    await server.listen();
    const cases = [
      { name: "console-only", overrides: {}, calls: 0, records: 1 },
      { name: "matching-provider", overrides: pair, calls: 1, records: 1 },
      { name: "missing-target", overrides: pair, omissions: ["APPLICATION_ENVIRONMENT"], calls: 0, records: 0 },
      { name: "invalid-target", overrides: { ...pair, APPLICATION_ENVIRONMENT: "invalid" }, calls: 0, records: 0 },
      { name: "opposite-target", overrides: { ...pair, APPLICATION_ENVIRONMENT: target === "production" ? "staging" : "production" }, calls: 0, records: 0 },
      ...(target === "staging" ? [
        { name: "host-only", overrides: { BETTER_STACK_INGESTING_HOST: pair.BETTER_STACK_INGESTING_HOST }, calls: 0, records: 0 },
        { name: "token-only", overrides: { BETTER_STACK_SOURCE_TOKEN: pair.BETTER_STACK_SOURCE_TOKEN }, calls: 0, records: 0 },
        { name: "wrong-type", overrides: { ...pair, BETTER_STACK_SOURCE_TOKEN: 1 }, calls: 0, records: 0 },
        { name: "invalid-host", overrides: { ...pair, BETTER_STACK_INGESTING_HOST: "outside.example.test" }, calls: 0, records: 0 },
        { name: "invalid-token", overrides: { ...pair, BETTER_STACK_SOURCE_TOKEN: "short" }, calls: 0, records: 0 },
        { name: "provider-rejection", overrides: pair, behavior: "reject", calls: 1, records: 2 },
        { name: "provider-redirect", overrides: pair, behavior: "redirect", calls: 1, records: 2, reason: "provider-rejected" },
        { name: "provider-throw", overrides: pair, behavior: "throw", calls: 1, records: 2 },
        { name: "provider-timeout", overrides: pair, behavior: "timeout", calls: 1, records: 2 },
      ] : []),
      { name: "restored", overrides: pair, calls: 1, records: 1 },
    ];
    for (const scenario of cases) {
      await control(scenario.overrides, scenario.omissions, scenario.behavior);
      assert.equal((await dispatch("/api/observability-proof")).status, 204, scenario.name);
      const value = await observed();
      assert.equal(value.attempts, scenario.calls, scenario.name); assert.equal(value.records.length, scenario.records, scenario.name);
      if (scenario.reason !== undefined) assert.equal(value.records.at(-1).reason, scenario.reason, scenario.name);
      for (const record of value.records) assert.equal(record.environment, target);
      for (const label of value.providerEnvironments) assert.equal(label, target);
      outcomes.push({ name: scenario.name, ...value });
    }
    for (const [name, body, headers, status] of [
      ["browser-error", envelope.value, {}, 202], ["browser-vital", vital, {}, 202],
      ["malformed", { unexpected: true }, {}, 400], ["wrong-origin", vital, { origin: "https://other.observability.test" }, 403],
      ["wrong-media", vital, { "content-type": "text/plain" }, 415], ["oversized", "x".repeat(8193), {}, 413],
      ["forged-environment", { ...vital, event: { ...vital.event, context: { ...vital.event.context, environment: "production" } } }, {}, 400],
    ]) {
      await control(pair);
      assert.equal((await dispatch("/api/observability", body, headers)).status, status, name);
      const value = await observed(); assert.equal(value.attempts, status === 202 ? 1 : 0, name);
      if (status === 202) assert.equal(value.records[0].environment, target);
      outcomes.push({ name, status, ...value });
    }
    await control(pair);
    const oversizedStream = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode("x".repeat(4096)));
      controller.enqueue(new TextEncoder().encode("x".repeat(4097))); controller.close();
    } });
    assert.equal((await server.fetch("/api/observability", { method: "POST", redirect: "manual", duplex: "half", body: oversizedStream, headers: { "x-observability-proof-url": origin + "/api/observability", origin, "content-type": "application/json" } })).status, 413);
    outcomes.push({ name: "chunked-oversized", ...await observed() });
    assert.equal(outcomes.at(-1).attempts, 0); assert.equal(outcomes.at(-1).records.length, 0);
    await control({ ...pair, APPLICATION_ENVIRONMENT: "invalid" });
    assert.equal((await dispatch("/api/observability", envelope.value)).status, 202);
    assert.equal((await observed()).attempts, 0); assert.equal((await observed()).records.length, 0);
    for (const [name, overrides, records] of [["email-valid", {}, 1], ["email-refused", { APPLICATION_ENVIRONMENT: "invalid" }, 0], ["email-restored-independent", { BETTER_STACK_SOURCE_TOKEN: "partial" }, 1]]) {
      await control(overrides); assert.equal((await dispatch("/api/observability-proof?email")).status, 204);
      const value = await observed(); assert.equal(value.attempts, 0); assert.equal(value.records.length, records);
      if (records) assert.equal(value.records[0].environment, target);
      outcomes.push({ name, ...value });
    }
    browser = await chromium.launch({ headless: true, args: ["--host-resolver-rules=MAP *.observability.test 127.0.0.1", "--no-proxy-server"] });
    browserIdentity = { version: browser.version(), executable: chromium.executablePath(), sha256: digest(await readFile(chromium.executablePath())) };
    const origins = target === "staging" ? [origin, "https://alternate.observability.test:3443", "https://staging.observability.test:3444", "http://staging.observability.test:3101", "http://127.0.0.1:3101", "http://localhost:3101"] : [origin];
    for (const visibleOrigin of origins) {
      const browserContext = await browser.newContext({ serviceWorkers: "block", ignoreHTTPSErrors: true });
      const transportOnly = visibleOrigin === "http://staging.observability.test:3101";
      const pageErrors = [];
      const diagnostics = [];
      let redirect;
      const nativeIngress = createNativeIngress(visibleOrigin, forwardBrowserRequest, diagnostics, () => redirect);
      const contactRequests = [];
      const forbidden = [];
      try {
        await browserContext.addCookies([{ name: "observability_session", value: "synthetic-local-cookie", url: visibleOrigin, httpOnly: true, secure: visibleOrigin.startsWith("https:"), sameSite: "Lax" }]);
        await browserContext.addCookies([{ name: "contact_session", value: "synthetic-provider-cookie", url: "https://api.web3forms.com", httpOnly: true, secure: true, sameSite: "None" }]);
        await browserContext.route("**/*", async route => {
          const request = route.request(); const url = new URL(request.url());
          if (url.href === "https://api.web3forms.com/submit") {
            const headers = await request.allHeaders();
            if (request.method() === "POST") contactRequests.push({ cookie: Boolean(headers.cookie), referrer: Boolean(headers.referer) });
            await route.fulfill({ status: 200, headers: { "access-control-allow-origin": visibleOrigin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "content-type": "application/json" }, body: JSON.stringify({ success: true }) });
            return;
          }
          if (url.origin !== visibleOrigin || url.pathname === "/redirect-proof" || url.pathname.startsWith("/__proof")) {
            forbidden.push({ origin: url.origin, path: url.pathname }); await route.abort(); return;
          }
          await route.continue();
        });
        await nativeIngress?.listen();
        await control(pair);
        const page = await browserContext.newPage();
        page.on("pageerror", error => pageErrors.push({ name: error.name, message: error.message, stack: error.stack }));
        await page.goto(visibleOrigin + "/en-CA/browser-proof");
        await page.getByRole("button", { name: "Send vital" }).waitFor();
        if (nativeIngress) assert.deepEqual(nativeIngress.documents, [{ url: visibleOrigin + "/en-CA/browser-proof", cookieAvailable: true }]);
        const platform = await page.evaluate(() => ({ secureContext: isSecureContext, randomUUID: typeof crypto.randomUUID }));
        assert.deepEqual(platform, { secureContext: !transportOnly, randomUUID: transportOnly ? "undefined" : "function" });
        browserOutcomes.push({ origin: visibleOrigin, kind: "native-platform", ...platform, transportOnly });
        if (transportOnly) await page.waitForFunction(() => typeof window.sendObservabilityEnvelopeForProof === "function");
        async function send(name) {
          const finished = new Promise((resolve, reject) => {
            const timer = setTimeout(() => { cleanup(); reject(new Error("Controlled diagnostic did not settle")); }, 30_000);
            const cleanup = () => { clearTimeout(timer); page.off("requestfinished", settle); page.off("requestfailed", settle); };
            const settle = request => {
              if (new URL(request.url()).pathname !== "/api/observability" || !isControlledDiagnostic(request.postDataJSON())) return;
              cleanup(); resolve(request);
            };
            page.on("requestfinished", settle); page.on("requestfailed", settle);
          });
          if (transportOnly) {
            // Insecure HTTP lacks native UUID creation; exercise the exact sender with a bounded envelope.
            assert.equal(await page.evaluate(value => window.sendObservabilityEnvelopeForProof(value), name === "Send vital" ? vital : envelope.value), true);
          } else await page.getByRole("button", { name }).click();
          const request = await finished;
          assert.equal(diagnostics.length, 1);
          const entry = diagnostics[0];
          assert.ok(nativeIngress.completions.has(entry));
          await bounded(nativeIngress.completions.get(entry), "native response finish");
          assert.equal(entry.nativeResponseFinished, true);
          assert.equal(entry.url, request.url()); assert.equal(entry.method, "POST");
          assert.equal(entry.bodySha256, digest(request.postDataBuffer()));
          assert.equal(entry.forwarding.bodySha256, entry.bodySha256);
          assert.deepEqual(entry.forwarding.headers, entry.received);
          assert.equal(entry.received.host, new URL(visibleOrigin).host); assert.equal(entry.received.origin, visibleOrigin);
          // Fetch Metadata is sent only to potentially trustworthy URLs; non-loopback HTTP omits it.
          assert.equal(entry.received["sec-fetch-site"], transportOnly ? undefined : "same-origin");
          assert.equal(entry.received["sec-fetch-mode"], transportOnly ? undefined : "same-origin");
          assert.equal(entry.received["sec-fetch-dest"], transportOnly ? undefined : "empty");
          assert.equal(entry.envelopeType, name === "Send error" ? "error-report" : "operational-event");
          assert.equal(entry.eventName, name === "Send error" ? "browser.caught.error" : "browser.web.vital");
          if (redirect) assert.ok(request.failure(), "redirect:error must fail the browser fetch");
          else assert.equal((await request.response()).status(), entry.workerResponse.status);
          return entry.workerResponse.status;
        }
        for (const kind of ["Send vital", "Send error"]) {
          await bounded(control(pair), "controlled Worker setup"); diagnostics.length = 0;
          const status = await send(kind);
          assert.equal(status, 202);
          assert.equal(diagnostics.length, 1);
          assert.equal(diagnostics[0].cookie, target === "staging" && visibleOrigin === origin); assert.equal(diagnostics[0].referrer, false);
          const value = await bounded(observed(), "controlled Worker observations"); assert.equal(value.attempts, 1);
          assert.equal(value.records.length, 1);
          assert.equal(value.records[0].name, kind === "Send error" ? "browser.caught.error" : "browser.web.vital");
          assert.equal(value.records[0].environment, target);
          assert.deepEqual(value.providerEnvironments, [target]);
          assert.equal(value.restrictedReports, kind === "Send error" ? 1 : 0);
          browserOutcomes.push({ origin: visibleOrigin, kind, status, transportOnly, ...diagnostics[0], ...value });
        }
        if (target === "staging" && visibleOrigin === origin) {
          const contactFinished = page.waitForResponse("https://api.web3forms.com/submit");
          await page.getByRole("button", { name: "Send contact" }).click(); await contactFinished;
          assert.deepEqual(contactRequests, [{ cookie: false, referrer: false }]);
          browserOutcomes.push({ kind: "web3forms-credentials-omitted", ...contactRequests[0] });
          await page.evaluate(() => { const base = document.createElement("base"); base.href = "https://external.observability.test/"; document.head.prepend(base); });
          await control({ ...pair, APPLICATION_ENVIRONMENT: "production" }); diagnostics.length = 0;
          await send("Send vital"); assert.equal(diagnostics[0].cookie, true);
          assert.equal((await observed()).attempts, 0); assert.equal((await observed()).records.length, 0);
          for (const location of [origin + "/redirect-proof", "https://external.observability.test/redirect-proof"]) {
            redirect = location; diagnostics.length = 0; await send("Send error");
            assert.equal(diagnostics.length, 1); assert.equal(forbidden.length, 0);
            browserOutcomes.push({ kind: "redirect-refused", crossOrigin: !location.startsWith(origin + "/"), cookie: diagnostics[0].cookie });
          }
        }
        assert.equal(forbidden.length, 0);
        const screenshotPath = process.argv[2] + "." + digest(visibleOrigin).slice(0, 12) + ".png";
        const png = await page.screenshot({ path: screenshotPath });
        screenshots.push({ origin: visibleOrigin, path: screenshotPath, sha256: digest(png), bytes: png.length, purpose: "synthetic browser proof provenance; no visual acceptance claim" });
        browserOutcomes.push({ origin: visibleOrigin, kind: transportOnly ? "automatic-capture-unavailable" : "automatic-vitals-credential-check", count: nativeIngress.automaticVitals });
      } finally {
        const cleanup = await Promise.allSettled([bounded(browserContext.close(), "browser context closure"), nativeIngress?.close()]);
        for (const result of cleanup) if (result.status === "rejected") failures.push({ origin: visibleOrigin, scope: "browser-row-cleanup", name: result.reason.name, message: result.reason.message });
        for (const failure of nativeIngress?.failures ?? []) failures.push({ origin: visibleOrigin, scope: "native-ingress", ...failure });
        if (nativeIngress) browserOutcomes.push({ origin: visibleOrigin, kind: "native-ingress", documents: nativeIngress.documents, failures: nativeIngress.failures });
        browserOutcomes.push({ origin: visibleOrigin, kind: "page-errors", errors: pageErrors });
        assert.deepEqual(failures, []);
      }
      for (const error of pageErrors) {
        assert.equal(transportOnly, true, error.message);
        assert.equal(error.name, "TypeError");
        assert.match(error.message, /crypto\.randomUUID is not a function/u);
      }
    }
    completed = true;
  } finally {
    const cleanup = await Promise.allSettled([bounded(browser?.close(), "browser closure"), bounded(server.close(), "Worker closure")]);
    for (const result of cleanup) if (result.status === "rejected") failures.push({ scope: "harness-cleanup", name: result.reason.name, message: result.reason.message });
    await writeFile(process.argv[2], JSON.stringify({ target, completed: completed && failures.length === 0, outcomes, browserOutcomes, browserIdentity, screenshots, failures, providerTraffic: false, realAccessSession: false }, null, 2));
    assert.deepEqual(failures, []);
  }
}

function instrumentObservabilityWorker(worker) {
  let overrides = {};
  let omissions = [];
  let behavior = "accept";
  let observations;
  function reset() {
    observations = { attempts: 0, records: [], providerEnvironments: [], restrictedReports: 0, unsafeRecord: false, unexpectedOutbound: 0 };
  }
  reset();
  globalThis.fetch = async (input, options) => {
    const url = typeof input === "string" ? input : input.url ?? String(input);
    if (url !== "https://s123.eu-nbg-2.betterstackdata.com") {
      observations.unexpectedOutbound += 1;
      throw new Error("Unexpected outbound attempt");
    }
    observations.attempts += 1;
    const body = JSON.parse(String(options?.body));
    observations.providerEnvironments.push(body.environment);
    if (body["exception.fingerprint"]) observations.restrictedReports += 1;
    if (options?.redirect !== "manual") throw new Error("Redirect refusal missing");
    if (behavior === "reject") return new Response(null, { status: 403 });
    if (behavior === "redirect") return new Response(null, { status: 307, headers: { location: "https://redirect.example.test/" } });
    if (behavior === "throw") throw new Error("Controlled transport failure");
    if (behavior === "timeout") return new Promise((_, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("Controlled timeout")), { once: true });
    });
    return new Response(null, { status: 202 });
  };
  console.info = record => {
    if (!record || typeof record !== "object" || typeof record.event_name !== "string") return;
    observations.unsafeRecord ||= Object.keys(record).some(key => key.startsWith("exception.") || ["message", "stack", "cookie", "authorization"].includes(key));
    observations.records.push({ name: record.event_name, environment: record.environment, reason: record.attributes?.reason });
  };
  return { async fetch(incoming, env, context) {
    const path = new URL(incoming.url).pathname;
    if (path === "/__proof/control") {
      const input = await incoming.json();
      overrides = input.overrides ?? {}; omissions = input.omissions ?? []; behavior = input.behavior ?? "accept"; reset();
      return Response.json({ configured: true });
    }
    if (path === "/__proof/observations") return Response.json(observations);
    const runtime = { ...env, ...overrides };
    for (const key of omissions) delete runtime[key];
    const tasks = [];
    const url = new URL(incoming.headers.get("x-observability-proof-url") ?? incoming.url);
    const headers = new Headers(incoming.headers);
    headers.set("host", url.host); headers.set("x-forwarded-host", url.host); headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
    const request = new Request(url, { ...incoming, method: incoming.method, headers, body: incoming.body, redirect: "manual" });
    const response = await worker.fetch(request, runtime, {
      waitUntil(task) { tasks.push(Promise.resolve(task)); context.waitUntil(task); },
      passThroughOnException() { context.passThroughOnException(); },
    });
    await Promise.allSettled(tasks);
    return response;
  } };
}
test("environment observability generation preserves diagnostics isolation", { timeout: 90 * 60 * 1000 }, async context => {
  const owner = await realpath(await mkdtemp(join(tmpdir(), "egeria-environment-observability-")));
  context.diagnostic("Retained observability evidence: " + owner);
  const supportRoot = join(owner, "support");
  await mkdir(supportRoot);
  const support = await prepareLiveSupport(supportRoot);
  const environment = { ...support.environment, ...await derivePnpmToolEnvironment("pnpm"), NEXT_PUBLIC_SITE_URL: "https://environment.example.test", BUILD_SOURCE_REVISION: "a".repeat(40), WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: join(owner, "wrangler.log") };
  const commands = [];
  const receipts = [];
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  async function command(label, executable, arguments_, cwd = owner, additions = {}) {
    const stdoutPath = join(owner, label + ".stdout.log");
    const stderrPath = join(owner, label + ".stderr.log");
    const stdout = await open(stdoutPath, "wx");
    const stderr = await open(stderrPath, "wx");
    const started = Date.now();
    let timer;
    let child;
    let result;
    let timedOut = false;
    try {
      child = spawn(executable, arguments_, { cwd, env: { ...environment, ...additions }, stdio: ["ignore", stdout.fd, stderr.fd], shell: false });
      timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, 25 * 60 * 1000);
      result = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (exitCode, signal) => resolve({ exitCode, signal }));
      });
    } finally {
      clearTimeout(timer);
      await stdout.close(); await stderr.close();
      commands.push({ label, executable, arguments: arguments_, cwd, ...result, timedOut, elapsedMilliseconds: Date.now() - started, stdoutPath, stderrPath, captureStatus: "closed" });
      await writeFile(join(owner, "commands.json"), JSON.stringify(commands, null, 2));
    }
    assert.equal(result.exitCode, 0, `${label} failed; raw output: ${stdoutPath}, ${stderrPath}`);
    return readFile(stdoutPath, "utf8");
  }
  const cliUrl = new URL("../../../apps/cli/dist/run-cli.js", import.meta.url).href;
  const coreUrl = new URL("../dist/index.js", import.meta.url).href;
  async function cli(label, arguments_) {
    const source = "import { createCliRunner } from " + JSON.stringify(cliUrl) + ";\n" +
      "import { createPnpmGeneratedProjectVerifier } from " + JSON.stringify(coreUrl) + ";\n" +
      'const run = createCliRunner({ createVerifier: () => createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }) }, "2.0.0");\n' +
      "process.exitCode = await run(" + JSON.stringify(arguments_) + ", { write: value => process.stdout.write(value), writeError: value => process.stderr.write(value) });";
    return JSON.parse(await command(label, process.execPath, ["--input-type=module", "-e", source]));
  }
  async function record(label, root) {
    const state = JSON.parse(await readFile(join(root, ".egeria/state.json"), "utf8"));
    const versions = Object.fromEntries(state.installedCapabilities.map(({ identifier, version }) => [identifier, version]));
    assert.equal(versions.observability, "0.4.0");
    for (const operation of ["infer", "doctor"]) assert.equal((await cli(label + "-" + operation, [operation, "--directory", root])).ok, true);
    receipts.push({ label, root, versions, verification: state.lastSuccessfulVerification, stateSha256: digest(await readFile(join(root, ".egeria/state.json"))), lockSha256: digest(await readFile(join(root, "pnpm-lock.yaml"))) });
    await writeFile(join(owner, "generation-receipts.json"), JSON.stringify(receipts, null, 2));
  }
  const portfolio = join(owner, "portfolio");
  assert.equal((await cli("portfolio-create", ["create", "--profile", "portfolio", "--name", "observability-example", "--display-name", "Observability Example", "--directory", portfolio])).ok, true);
  await record("portfolio", portfolio);
  const primary = join(owner, "app-primary");
  assert.equal((await cli("app-create", ["create", "--profile", "app", "--name", "observability-example", "--display-name", "Observability Example", "--directory", primary, "--transactional-email-resend", "--application-persistence", "--contact-form-web3forms", "--booking-calendly", "--calendly-mode", "link", "--google-analytics-4", "--multilingual"])).ok, true);
  await record("app", primary);
  const reporterPath = "apps/web/src/infrastructure/observability/server-reporter.ts";
  const unitPath = "apps/web/tests/unit/observability-environment.test.ts";
  const sharedPaths = ["pnpm-lock.yaml", "docs/observability.md", reporterPath, unitPath, "apps/web/src/infrastructure/observability/browser-reporter.ts", "apps/web/src/infrastructure/cloudflare/observability-context.ts", "apps/web/src/configuration/application-database.ts", "apps/web/src/infrastructure/observability/transactional-email-events.ts"];
  const fresh = new Map(await Promise.all(sharedPaths.map(async path => [path, await readFile(join(primary, path))])));
  assert.match(fresh.get(reporterPath).toString("utf8"), /redirect: "manual"/u);
  await command("fixture-init", "git", ["init", "--initial-branch=main", primary]);
  await command("fixture-name", "git", ["config", "user.name", "Observability Integration Test"], primary);
  await command("fixture-email", "git", ["config", "user.email", "observability-test@example.test"], primary);
  await command("fixture-add", "git", ["add", "-A"], primary);
  await command("fixture-commit", "git", ["commit", "-m", "Preserve generated observability fixture"], primary);
  const linked = join(owner, "app-linked");
  await command("fixture-worktree", "git", ["worktree", "add", "-b", "observability-neighbor-check", linked], primary);
  const linkedStatePath = join(linked, ".egeria/state.json");
  const linkedState = JSON.parse(await readFile(linkedStatePath, "utf8"));
  for (const path of [reporterPath, unitPath]) {
    const bytes = await readFile(new URL(`../templates/common/application-environments/${path}`, import.meta.url));
    const surface = linkedState.managedSurfaces.find((surface) => surface.path === path);
    assert.equal(surface.ownership, "application-owned");
    surface.fingerprint = "sha256:" + digest(bytes);
    const installedBytes = path === reporterPath
      ? Buffer.concat([bytes, Buffer.from("\n// Maintained by the generated application.\n")])
      : bytes;
    await writeFile(join(linked, path), installedBytes);
  }
  await writeFile(linkedStatePath, serializeStateJson(linkedState));
  await command("retained-source-add", "git", ["add", "--", ".egeria/state.json", reporterPath, unitPath], linked);
  await command("retained-source-commit", "git", ["commit", "-m", "Restore installed observability source and application edit"], linked);
  await record("retained-app", linked);
  const preserved = new Map(await Promise.all(sharedPaths.map(async path => [path, await readFile(join(linked, path))])));
  for (const operation of ["remove", "add"]) {
    const arguments_ = ["--directory", linked, "--capability", "booking-calendly", ...(operation === "add" ? ["--calendly-mode", "link"] : [])];
    const envelope = await cli("booking-" + operation + "-plan", ["plan-" + operation, ...arguments_]);
    const plan = operation === "add" ? envelope.result : envelope.plan;
    const result = await cli("booking-" + operation + "-apply", ["apply-" + operation, ...arguments_, "--approved-plan", plan.planFingerprint]);
    assert.equal(result.ok, true);
    assert.equal(result.result.status, "verified-final-diff-approval-required");
    await record("booking-" + operation, linked);
    for (const [path, bytes] of preserved) assert.deepEqual(await readFile(join(linked, path)), bytes, path);
    await command("booking-" + operation + "-add", "git", ["add", "-A"], linked);
    await command("booking-" + operation + "-commit", "git", ["commit", "-m", "Verify booking " + operation + " preserves observability"], linked);
  }
  for (const [path, bytes] of fresh) assert.deepEqual(await readFile(join(primary, path)), bytes, path);
  const project = join(owner, "worker-browser-proof");
  await cp(primary, project, { recursive: true, filter: source => ![".git", "node_modules", ".next", ".open-next", ".wrangler"].includes(source.split("/").at(-1)) });
  const app = join(project, "apps/web");
  await mkdir(join(app, "app/api/observability-proof"));
  await writeFile(join(app, "app/api/observability-proof/route.ts"), [
    'import { reportCaughtServerError } from "@/src/infrastructure/observability/server-reporter";',
    'import { reportTransactionalEmailEvent } from "@/src/infrastructure/observability/transactional-email-events";',
    'export const dynamic = "force-dynamic";',
    'export async function POST(request: Request) {',
    '  if (new URL(request.url).searchParams.has("email")) await reportTransactionalEmailEvent({ outcome: "accepted" });',
    '  else await reportCaughtServerError(new Error("Synthetic server failure"), { operation: "proof-load" });',
    '  return new Response(null, { status: 204 });',
    '}',
  ].join("\n"));
  const browserInstrumentation = await prepareObservabilityBrowserProof(app);
  const wrapper = 'import worker from "./.open-next/worker.js";\nexport default (' + instrumentObservabilityWorker.toString() + ")(worker);\n";
  const harness = "(" + runObservabilityProofHarness.toString() + ")();\n";
  await writeFile(join(app, "observability-proof-worker.mjs"), wrapper);
  await writeFile(join(app, "observability-proof.mjs"), harness);
  await command("proof-install", "pnpm", ["install", "--frozen-lockfile", "--store-dir", support.store], project);
  await command("proof-browser-install", "pnpm", ["--dir", "apps/web", "run", "browser:install"], project);
  await command("generated-unit", "pnpm", ["--dir", "apps/web", "run", "test:unit"], project);
  await command("generated-component", "pnpm", ["--dir", "apps/web", "run", "test:component"], project);
  await command("proof-tls", "openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=observability.test", "-keyout", "observability-proof-key.pem", "-out", "observability-proof-cert.pem"], app);
  async function hashTree(root) {
    const paths = (await readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
    const hash = createHash("sha256");
    for (const path of paths) hash.update(path.slice(root.length)).update(await readFile(path));
    return { sha256: hash.digest("hex"), files: paths.length };
  }
  const sources = { tlsCertificateSha256: digest(await readFile(join(app, "observability-proof-cert.pem"))), browserInstrumentation, source: await hashTree(join(app, "src")), routes: await hashTree(join(app, "app")), wrapper: digest(Buffer.from(wrapper)), harness: digest(Buffer.from(harness)) };
  const artifacts = [];
  for (const target of ["development", "staging", "production"]) {
    const build = { APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_SITE_URL: "https://" + target + ".observability.test:3443", NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: "00000000-0000-4000-8000-000000000001", NEXT_PUBLIC_CALENDLY_URL: "https://calendly.com/egeria-synthetic-nonproduction/intro", NEXT_PUBLIC_ANALYTICS_ENABLED: "false", NEXT_PUBLIC_GA4_MEASUREMENT_ID: "G-TEST123456" };
    await command(target + "-next", "pnpm", ["--dir", "apps/web", "run", "build"], project, build);
    await command(target + "-opennext", "pnpm", ["--dir", "apps/web", "exec", "opennextjs-cloudflare", "build", "--skipNextBuild"], project, { ...build, ...(target === "development" ? {} : { CLOUDFLARE_ENV: target }) });
    const artifact = { target, ...sources, completeWorkerTree: await hashTree(join(app, ".open-next")), workerSha256: digest(await readFile(join(app, ".open-next/worker.js"))), static: await hashTree(join(app, ".open-next/assets")) };
    await command(target + "-runtime-browser", process.execPath, [join(app, "observability-proof.mjs"), join(owner, target + "-outcomes.json")], app, { APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_APPLICATION_ENVIRONMENT: "contradictory", NEXT_PUBLIC_SITE_URL: "https://different.observability.test" });
    assert.deepEqual(await hashTree(join(app, ".open-next")), artifact.completeWorkerTree);
    assert.deepEqual(await hashTree(join(app, "src")), sources.source);
    assert.deepEqual(await hashTree(join(app, "app")), sources.routes);
    assert.equal(digest(await readFile(join(app, "observability-proof-worker.mjs"))), sources.wrapper);
    assert.equal(digest(await readFile(join(app, "observability-proof.mjs"))), sources.harness);
    artifacts.push(artifact);
    await writeFile(join(owner, "artifact-evidence.json"), JSON.stringify(artifacts, null, 2));
  }
  context.diagnostic(JSON.stringify({ owner, receipts: receipts.length, targets: artifacts.map(({ target }) => target), providerTraffic: false, realAccessSession: false }));
});

const publicRegistry = "https://registry.npmjs.org/";
const packages = [
  {
    name: "@egeria-systems/standards",
    version: "0.3.0",
    integrity:
      "sha512-wdurVmN8WunwqqagFKhBYWBTU2HNEy4hYCsSKXRNkxGMqrUorn75hkgRFeHKszb6uI04s92LHKBpdYFDNGdahA==",
    directory: "packages/standards",
    hasAttestations: true,
  },
  {
    name: "@egeria-systems/observability",
    version: "0.3.0",
    integrity:
      "sha512-AnqIa6qn1aLYuntoQ1zo9A80ioiStR2mKJg5mq/v/NrKNAFQf" +
      "P" +
      "7InXojel9Azst3lLDUUdyDuEDFmCIgyWDwrA==",
    directory: "packages/observability",
    hasAttestations: true,
  },
];

function assertSuccess(result) {
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.value;
}

function createLiveEnvironment(supportRoot) {
  const environment = {
    CI: "true",
    NEXT_TELEMETRY_DISABLED: "1",
    HOME: join(supportRoot, "home"),
    USERPROFILE: join(supportRoot, "home"),
    TMPDIR: join(supportRoot, "temporary"),
    TMP: join(supportRoot, "temporary"),
    TEMP: join(supportRoot, "temporary"),
    NPM_CONFIG_REGISTRY: publicRegistry,
    NPM_CONFIG_USERCONFIG: join(supportRoot, ".npmrc"),
    pnpm_config_verify_deps_before_run: "error",
  };

  for (const key of ["PATH", "LANG", "SystemRoot", "ComSpec", "PATHEXT"]) {
    if (process.env[key] !== undefined) {
      environment[key] = process.env[key];
    }
  }

  return environment;
}

async function prepareLiveSupport(root) {
  const environment = createLiveEnvironment(root);
  await mkdir(environment.HOME, { recursive: true, mode: 0o700 });
  await mkdir(environment.TMPDIR, { mode: 0o700 });
  await mkdir(join(root, "store"), { mode: 0o700 });
  await writeFile(environment.NPM_CONFIG_USERCONFIG, "");
  return { environment, store: join(root, "store") };
}

async function runPnpm(arguments_, options) {
  return execFileAsync("pnpm", arguments_, {
    ...options,
    encoding: "utf8",
    maxBuffer: 5 * 1024 * 1024,
    shell: false,
    timeout: 15 * 60 * 1000,
    windowsHide: true,
  });
}

async function fetchPackageManifest(packageName, version) {
  const response = await fetch(
    `${publicRegistry}${encodeURIComponent(packageName)}/${version}`,
    { signal: AbortSignal.timeout(30_000) },
  );
  assert.equal(response.ok, true, `${packageName}: ${response.status}`);
  return response.json();
}

async function assertAbsent(path) {
  await assert.rejects(lstat(path), { code: "ENOENT" });
}

async function validatePublicGraph(owner, profile, destination) {
  const validationRoot = join(owner, `${profile}-audit-project`);
  const supportRoot = join(owner, `${profile}-audit-support`);
  await cp(destination, validationRoot, {
    recursive: true,
    force: false,
    errorOnExist: true,
    dereference: false,
  });
  await mkdir(supportRoot, { mode: 0o700 });
  const support = await prepareLiveSupport(supportRoot);

  await runPnpm(
    ["install", "--frozen-lockfile", "--store-dir", support.store],
    { cwd: validationRoot, env: support.environment },
  );
  const audit = await runDependencyAudit({
    executable: "pnpm", cwd: validationRoot, environment: support.environment,
    timeout: 15 * 60 * 1000,
  });
  process.stdout.write(`${JSON.stringify({ profile, dependencyAudit: audit })}\n`);
  await runPnpm(["audit", "signatures"], {
    cwd: validationRoot,
    env: support.environment,
  });
}

test("public portfolio and site projects install, build, audit, and infer", async (context) => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-public-generation-"));

  try {
    for (const expectedPackage of packages) {
      const manifest = await fetchPackageManifest(
        expectedPackage.name,
        expectedPackage.version,
      );
      assert.equal(manifest.name, expectedPackage.name);
      assert.equal(manifest.version, expectedPackage.version);
      assert.equal(manifest.license, "Apache-2.0");
      assert.deepEqual(manifest.repository, {
        type: "git",
        url: "git+https://github.com/Egeria-Systems/egeria-scaffold.git",
        directory: expectedPackage.directory,
      });
      assert.equal(manifest.dist.integrity, expectedPackage.integrity);
      assert.ok(manifest.dist.signatures.length > 0);
      assert.equal(
        manifest.dist.attestations !== undefined,
        expectedPackage.hasAttestations,
      );
    }

    const lockfileHashes = {};

    for (const profile of ["portfolio", "site"]) {
      const destination = join(owner, profile);
      const generated = assertSuccess(
        await generateProject({
          request: {
            profile,
            projectName: `public-${profile}`,
            displayName: `Public ${profile}`,
          },
          destination,
          verifier: createPnpmGeneratedProjectVerifier({
            pnpmExecutable: "pnpm",
          }),
        }),
      );
      assert.equal(
        generated.state.managedSurfaces.length,
        profile === "portfolio" ? 137 : 153,
      );

      const patchPath = "patches/glob-unbundled-entries.patch";
      const patchFingerprint = "sha256:d8cdccb9238222bf8cb2083d825d769be44e443b20c053fb38d44637ee6b9fca";
      const patchStat = await lstat(join(destination, patchPath));
      assert.equal(patchStat.isFile(), true);
      assert.equal(patchStat.mode & 0o111, 0);
      assert.equal("sha256:" + createHash("sha256").update(await readFile(join(destination, patchPath))).digest("hex"), patchFingerprint);
      assert.deepEqual(generated.state.managedSurfaces.filter(surface => surface.path === patchPath), [{
        identifier: "builder-glob-module-entries-patch", path: patchPath, owner: { kind: "builder-kernel" }, ownership: "managed",
        fingerprintTarget: { kind: "file" }, mergeStrategy: "replace-file", fingerprint: patchFingerprint,
      }]);
      const lockfile = await readFile(join(destination, "pnpm-lock.yaml"));
      const lockfileText = lockfile.toString("utf8");
      for (const expectedPackage of packages) {
        assert.ok(lockfileText.includes(expectedPackage.name));
        assert.ok(lockfileText.includes(expectedPackage.integrity));
      }
      lockfileHashes[profile] = createHash("sha256")
        .update(lockfile)
        .digest("hex");

      for (const path of [
        "node_modules",
        "apps/web/node_modules",
        "apps/web/.next",
        "apps/web/.open-next",
        "apps/web/.wrangler",
        ".pnpm-store",
      ]) {
        await assertAbsent(join(destination, path));
      }

      const snapshot = assertSuccess(await readVerifiedProjectSnapshot(
        createFileSystemRepositoryReader(generated.destination),
      ));
      const inference = await inferRepository({ reader: snapshot.reader, catalog: snapshot.catalog });
      assert.equal(inference.state.kind, "valid");
      assert.ok(
        inference.capabilities.every(
          ({ category }) => category === "confirmed",
        ),
      );
      assert.ok(
        inference.surfaces.every(({ status }) =>
          ["confirmed", "application-owned"].includes(status),
        ),
      );

      await validatePublicGraph(owner, profile, destination);
    }

    context.diagnostic(
      JSON.stringify({
        packageIntegrities: Object.fromEntries(
          packages.map(({ name, integrity }) => [name, integrity]),
        ),
        lockfileHashes,
      }),
    );
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("application environment generation validates real target builds and the same Worker across runtime configurations", { timeout: 30 * 60 * 1000 }, async (context) => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-application-environment-"));
  context.diagnostic(`Retained local evidence: ${owner}`);
  const commands = [];
  const renderingContext = createApplicationEnvironmentRenderingContext();
  const destination = join(owner, "generated");
  const generated = assertSuccess(await generateProject({
    request: { profile: "app", projectName: "environment-example", displayName: "Environment Example" },
    destination, renderingContext,
    verifier: createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
  }));
  assert.equal(generated.state.schemaVersion, "2.0.0");
  const snapshot = assertSuccess(await readVerifiedProjectSnapshot(createFileSystemRepositoryReader(destination), renderingContext));
  const inference = await inferRepository({ reader: snapshot.reader, catalog: snapshot.catalog, projectSchemaVersion: "2.0.0" });
  assert.equal(inference.state.kind, "valid");
  assert.ok(inference.capabilities.every(({ category }) => category === "confirmed"));
  assert.ok(inference.surfaces.every(({ status }) => status === "confirmed" || status === "application-owned"));
  await writeFile(join(owner, "generation-state.json"), JSON.stringify(generated.state, null, 2));

  const project = join(owner, "browser-proof");
  await cp(destination, project, { recursive: true, force: false, errorOnExist: true, dereference: false });
  const supportRoot = join(owner, "support");
  await mkdir(supportRoot);
  const support = await prepareLiveSupport(supportRoot);
  const environment = { ...support.environment, ...await derivePnpmToolEnvironment("pnpm"), BUILD_SOURCE_REVISION: "a".repeat(40), WRANGLER_SEND_METRICS: "false" };
  async function run(name, arguments_, additions = {}) {
    const command = { name, arguments: arguments_, applicationEnvironment: additions.APPLICATION_ENVIRONMENT ?? "loaded-by-next-or-default" };
    try {
      const result = await runPnpm(arguments_, { cwd: project, env: { ...environment, ...additions } });
      await writeFile(join(owner, `${name}.log`), result.stdout + result.stderr);
      commands.push({ ...command, exitCode: 0 });
    } catch (error) {
      await writeFile(join(owner, `${name}.log`), (error.stdout ?? "") + (error.stderr ?? ""));
      commands.push({ ...command, exitCode: error.code });
      throw error;
    } finally { await writeFile(join(owner, "commands.json"), JSON.stringify(commands, null, 2)); }
  }
  const app = join(project, "apps/web");
  await mkdir(join(app, "app/environment-proof"));
  await writeFile(join(app, "app/environment-proof/page.tsx"), `"use client";
import { readCompiledApplicationEnvironment } from "@/src/configuration/application-environment";
export default function EnvironmentProof() {
  const target = readCompiledApplicationEnvironment();
  return <output data-application-environment={target.ok ? target.value : "invalid"}>{process.env.NEXT_PUBLIC_SITE_URL}</output>;
}
`);
  await writeFile(join(app, "tests/integration/browser-environment.test.ts"), `
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createTestHarness } from "wrangler";

it("keeps the public build target and public values fixed when runtime configuration changes", async () => {
  const target = process.env.APPLICATION_ENVIRONMENT;
  if (target === undefined) throw new Error("Expected explicit proof target");
  const selected = "https://" + target + "-selected-public-sentinel.example";
  const forbidden = ["server-secret-sentinel", "runtime-secret-sentinel", "other-target-public-sentinel", "unloaded-staging-public-sentinel"];
  const workerBefore = await readFile(".open-next/worker.js");
  for (const runtime of [target, target === "production" ? "staging" : "production"]) {
    const server = createTestHarness({ workers: [{ configPath: "./wrangler.jsonc", vars: { APPLICATION_ENVIRONMENT: runtime }, secrets: { SERVER_ONLY_PROOF: "runtime-secret-sentinel" } }] });
    try {
      await server.listen();
      const response = await server.fetch("/environment-proof");
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('data-application-environment="' + target + '"');
      expect(body).toContain(selected);
      for (const sentinel of forbidden) expect(body).not.toContain(sentinel);
      const scripts = [...body.matchAll(/<script[^>]+src="([^"]+)"/g)].map(match => match[1]).filter((path): path is string => path !== undefined);
      expect(scripts.length).toBeGreaterThan(0);
      let browserCode = "";
      for (const path of scripts) {
        const script = await server.fetch(path);
        expect(script.status).toBe(200);
        browserCode += await script.text();
      }
      expect(browserCode).toContain(selected);
      for (const sentinel of forbidden) expect(browserCode).not.toContain(sentinel);
      expect(await readFile(".open-next/worker.js")).toEqual(workerBefore);
    } finally { await server.close(); }
  }
}, 120_000);
`);
  await run("install", ["install", "--frozen-lockfile", "--store-dir", support.store]);
  await run("typecheck", ["--dir", "apps/web", "run", "typecheck"]);
  await run("unit", ["--dir", "apps/web", "run", "test:unit"]);
  await run("component", ["--dir", "apps/web", "run", "test:component"]);
  for (const target of ["development", "staging", "production"]) {
    const selected = `https://${target}-selected-public-sentinel.example`;
    await writeFile(join(app, ".env.local"), `APPLICATION_ENVIRONMENT=${target === "production" ? "staging" : target}\nNEXT_PUBLIC_SITE_URL=${selected}\nSERVER_ONLY_PROOF=server-secret-sentinel\n`);
    await writeFile(join(app, ".env.production"), "NEXT_PUBLIC_SITE_URL=https://other-target-public-sentinel.example\n");
    await writeFile(join(app, ".env.staging"), "NEXT_PUBLIC_SITE_URL=https://unloaded-staging-public-sentinel.example\n");
    await run(`${target}-preflight`, ["--dir", "apps/web", "run", target === "development" ? "check:environment" : "check:environment:deployment"], { APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_SITE_URL: selected });
    const buildEnvironment = target === "production" ? { APPLICATION_ENVIRONMENT: target } : {};
    await run(`${target}-next`, ["--dir", "apps/web", "run", "build"], buildEnvironment);
    await run(`${target}-opennext`, ["--dir", "apps/web", "exec", "opennextjs-cloudflare", "build", "--skipNextBuild"], { APPLICATION_ENVIRONMENT: target });
    await run(`${target}-worker`, ["--dir", "apps/web", "run", "test:integration:cloudflare"], { APPLICATION_ENVIRONMENT: target });
    const staticRoot = join(app, ".open-next/assets/_next/static");
    const staticFiles = await readdir(staticRoot, { recursive: true, withFileTypes: true });
    const buffers = await Promise.all(staticFiles.filter(entry => entry.isFile()).map(entry => readFile(join(entry.parentPath, entry.name))));
    const browserBytes = Buffer.concat(buffers);
    assert.ok(browserBytes.includes(selected));
    for (const sentinel of ["server-secret-sentinel", "runtime-secret-sentinel", "other-target-public-sentinel", "unloaded-staging-public-sentinel"]) assert.equal(browserBytes.includes(sentinel), false, sentinel);
    await writeFile(join(owner, `${target}-artifact.json`), JSON.stringify({ target, syntheticClientConsumer: true, staticFiles: buffers.length, browserSha256: createHash("sha256").update(browserBytes).digest("hex"), workerSha256: createHash("sha256").update(await readFile(join(app, ".open-next/worker.js"))).digest("hex") }, null, 2));
  }
});


test("environment contact builds freeze selected public values in controlled browser journeys", { timeout: 45 * 60 * 1000 }, async (context) => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-environment-contact-"));
  context.diagnostic(`Retained contact evidence: ${owner}`);
  const renderingContext = createApplicationEnvironmentRenderingContext();
  const keyA = "00000000-0000-4000-8000-000000000001";
  const keyB = "00000000-0000-4000-8000-000000000002";
  const invalidKey = "invalid-contact-input-sentinel";
  const supportRoot = join(owner, "support");
  await mkdir(supportRoot);
  const support = await prepareLiveSupport(supportRoot);
  const environment = { ...support.environment, ...await derivePnpmToolEnvironment("pnpm"), NEXT_PUBLIC_SITE_URL: "https://environment.example.test", BUILD_SOURCE_REVISION: "a".repeat(40), WRANGLER_SEND_METRICS: "false" };
  const commands = [];
  const artifacts = [];
  const destination = join(owner, "generated");
  const generated = assertSuccess(await generateProject({
    request: { profile: "site", projectName: "contact-example", displayName: "Contact Example", multilingual: true, contactFormWeb3Forms: true },
    destination, renderingContext,
    verifier: createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
  }));
  assert.equal(generated.state.schemaVersion, "2.0.0");
  assert.equal(generated.state.installedCapabilities.find(value => value.identifier === "contact-form-web3forms")?.version, "0.2.0");
  await writeFile(join(owner, "generation-state.json"), JSON.stringify(generated.state, null, 2));
  const project = join(owner, "browser-proof");
  await cp(destination, project, { recursive: true, force: false, errorOnExist: true, dereference: false });
  const app = join(project, "apps/web");

  async function authorContactWording(root, locale, heading, unavailable) {
    const path = join(root, "apps/web/content", locale, "contact-form-web3forms.yaml");
    const source = await readFile(path, "utf8");
    const before = parse(source);
    const authored = source
      .replace(/^heading: ".*"$/mu, `heading: ${JSON.stringify(heading)}`)
      .replace(/^unavailable: ".*"$/mu, `unavailable: ${JSON.stringify(unavailable)}`);
    assert.notEqual(before.heading, heading);
    assert.notEqual(before.unavailable, unavailable);
    assert.deepEqual(parse(authored), { ...before, heading, unavailable });
    await writeFile(path, authored);
    assert.deepEqual(parse(await readFile(path, "utf8")), { ...before, heading, unavailable });
  }

  await authorContactWording(project, "en-CA", "Contact the studio", "This studio form is unavailable today.");
  await authorContactWording(project, "fr-CA", "Contacter l’atelier", "Le formulaire de l’atelier est indisponible aujourd’hui.");

  async function run(name, arguments_, additions = {}, succeeds = true, cwd = project) {
    let result;
    try {
      result = await runPnpm(arguments_, { cwd, env: { ...environment, ...additions } });
      commands.push({ name, arguments: arguments_, exitCode: 0 });
    } catch (error) {
      result = { stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
      commands.push({ name, arguments: arguments_, exitCode: error.code });
      if (succeeds) {
        await writeFile(join(owner, `${name}.log`), result.stdout + result.stderr);
        throw error;
      }
    } finally { await writeFile(join(owner, "commands.json"), JSON.stringify(commands, null, 2)); }
    await writeFile(join(owner, `${name}.log`), result.stdout + result.stderr);
    assert.equal(commands.at(-1).exitCode === 0, succeeds, name);
    return result;
  }

  async function sourceDigest() {
    const paths = await readdir(destination, { recursive: true, withFileTypes: true });
    const relativePaths = paths.filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name).slice(destination.length + 1)).sort();
    const digest = createHash("sha256");
    for (const path of relativePaths) {
      digest.update(path); digest.update(await readFile(join(project, path)));
    }
    return digest.digest("hex");
  }

  async function browser(name, mode, target, runtimeKey, expectedKey, cwd = project) {
    const reportPath = join(owner, `${name}.json`);
    await run(name, ["--dir", "apps/web", "run", `test:e2e:${mode}`, "--reporter=json", "web3forms-contact.spec.ts"], {
      APPLICATION_ENVIRONMENT: target,
      ...(mode === "dev" ? { WATCHPACK_POLLING: "true" } : {}),
      ...(mode === "preview" && target !== "development" ? { CLOUDFLARE_ENV: target } : {}),
      NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: runtimeKey,
      CONTACT_TEST_EXPECTED_ACCESS_KEY: expectedKey,
      PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
    }, true, cwd);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    assert.equal(report.stats.expected, expectedKey === "" ? 3 : 7, name);
    assert.equal(report.stats.unexpected, 0, name);
    assert.equal(report.stats.flaky, 0, name);
    return { executed: report.stats.expected, skipped: report.stats.skipped, expectedKey: expectedKey === "" ? "absent" : expectedKey === keyA ? "synthetic-A" : "synthetic-B" };
  }

  await run("install", ["install", "--frozen-lockfile", "--store-dir", support.store]);
  await run("browser-install", ["--dir", "apps/web", "run", "browser:install"]);
  // The state-last generator already ran actual lint, typecheck, unit/component and both builds in isolation.
  // These process checks exercise the selected preflight itself, without loading Next environment files.
  for (const target of ["development", "staging", "production"]) {
    for (const [label, key] of [["absent", ""], ["invalid", invalidKey], ["configured", keyA]]) {
      const succeeds = label === "configured" || (target === "development" && label === "absent");
      const result = await run(`${target}-${label}-preflight`, ["--dir", "apps/web", "run", target === "development" ? "check:environment" : "check:environment:deployment"], {
        APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: key,
      }, succeeds);
      if (!succeeds) assert.match(result.stderr, /"code":"CONTACT_CONFIGURATION_INVALID","field":"NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY","reason":"(?:missing|invalid)"/u);
      assert.equal((result.stdout + result.stderr).includes(invalidKey), false);
      if (target !== "development" && label !== "configured") {
        const failedBuild = await run(`${target}-${label}-build`, ["--dir", "apps/web", "run", "build"], {
          APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: key,
        }, false);
        assert.match(failedBuild.stderr, /CONTACT_CONFIGURATION_INVALID:NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY:(?:missing|invalid)/u);
        assert.equal((failedBuild.stdout + failedBuild.stderr).includes(invalidKey), false);
      }
    }
  }
  for (const command of ["check:environment", "build"]) {
    const conflict = await run(`target-conflict-${command.replace(":", "-")}`, ["--dir", "apps/web", "run", command], {
      APPLICATION_ENVIRONMENT: "staging", NEXT_PUBLIC_APPLICATION_ENVIRONMENT: "production", NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: invalidKey,
    }, false);
    assert.match(conflict.stderr, command === "build" ? /APPLICATION_BUILD_INVALID:NEXT_PUBLIC_APPLICATION_ENVIRONMENT:mismatch/u : /APPLICATION_ENVIRONMENT_INVALID/u);
    assert.doesNotMatch(conflict.stderr, /CONTACT_CONFIGURATION_INVALID|invalid-contact-input-sentinel/u);
  }
  await browser("development-absent", "dev", "development", "", "");
  await browser("development-configured", "dev", "development", keyA, keyA);
  const sourceHash = await sourceDigest();
  for (const [target, buildKey, runtimeKey] of [["development", "", keyB], ["staging", keyA, keyB], ["production", keyB, keyA]]) {
    assert.equal(await sourceDigest(), sourceHash);
    await run(`${target}-next`, ["--dir", "apps/web", "run", "build"], {
      APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: buildKey,
    });
    await run(`${target}-opennext`, ["--dir", "apps/web", "exec", "opennextjs-cloudflare", "build", "--skipNextBuild"], {
      APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: buildKey,
      ...(target === "development" ? {} : { CLOUDFLARE_ENV: target }),
    });
    const worker = await readFile(join(app, ".open-next/worker.js"));
    const staticRoot = join(app, ".open-next/assets/_next/static");
    const entries = await readdir(staticRoot, { recursive: true, withFileTypes: true });
    const assets = await Promise.all(entries.filter(entry => entry.isFile()).map(entry => readFile(join(entry.parentPath, entry.name))));
    const before = createHash("sha256").update(worker).update(Buffer.concat(assets)).digest("hex");
    const observed = await browser(`${target}-prepared`, "preview", target, runtimeKey, buildKey);
    assert.deepEqual(await readFile(join(app, ".open-next/worker.js")), worker);
    assert.equal(await sourceDigest(), sourceHash);
    artifacts.push({ target, sourceHash, artifactHash: before, buildKey: buildKey === "" ? "absent" : buildKey === keyA ? "synthetic-A" : "synthetic-B", runtimeKey: runtimeKey === keyA ? "synthetic-A" : "synthetic-B", ...observed });
    await writeFile(join(owner, "artifacts.json"), JSON.stringify(artifacts, null, 2));
  }

  const portfolio = join(owner, "portfolio");
  assertSuccess(await generateProject({ request: { profile: "portfolio", projectName: "contact-portfolio", displayName: "Contact Portfolio", contactFormWeb3Forms: true },
    destination: portfolio, renderingContext, verifier: createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
  }));
  await authorContactWording(portfolio, "en-CA", "Contact the workshop", "The workshop contact form is paused today.");
  await run("portfolio-install", ["install", "--frozen-lockfile", "--store-dir", support.store], {}, true, portfolio);
  await browser("portfolio-configured", "dev", "development", keyA, keyA, portfolio);
  context.diagnostic(JSON.stringify({ owner, artifacts, portfolio: "configured one-page home and fallback; all provider requests intercepted" }));
});

for (const [profile, bookingMode, contact, multilingual] of [
  ["portfolio", "link", false, false],
  ["app", "inline", true, false],
  ["site", "popup", true, true],
]) {
  test(`environment booking builds freeze ${profile} selected values in controlled browsers`, { timeout: 60 * 60 * 1000 }, async context => {
    const owner = await mkdtemp(join(tmpdir(), `egeria-environment-booking-${profile}-`));
    context.diagnostic(`Retained booking evidence: ${owner}`);
    const urlA = "https://www.calendly.com:443/egeria-synthetic-nonproduction/intro";
    const urlB = "https://calendly.com/egeria-synthetic-production/intro";
    const keyA = "00000000-0000-4000-8000-000000000001";
    const keyB = "00000000-0000-4000-8000-000000000002";
    const invalidUrl = "invalid-booking-input-sentinel";
    const supportRoot = join(owner, "support");
    await mkdir(supportRoot);
    const support = await prepareLiveSupport(supportRoot);
    const environment = { ...support.environment, ...await derivePnpmToolEnvironment("pnpm"), NEXT_PUBLIC_SITE_URL: "https://environment.example.test", BUILD_SOURCE_REVISION: "a".repeat(40), WRANGLER_SEND_METRICS: "false" };
    const commands = [];
    const artifacts = [];
    const destination = join(owner, "generated");
    const generated = assertSuccess(await generateProject({
      request: { profile, projectName: `booking-${profile}`, displayName: "Booking Example", bookingCalendly: { mode: bookingMode },
        ...(contact ? { contactFormWeb3Forms: true } : {}), ...(multilingual ? { multilingual: true } : {}),
      },
      destination, renderingContext: createApplicationEnvironmentRenderingContext(),
      verifier: createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
    }));
    assert.equal(generated.state.schemaVersion, "2.0.0");
    assert.equal(generated.state.installedCapabilities.find(value => value.identifier === "booking-calendly")?.version, "0.2.0");
    await writeFile(join(owner, "generation-state.json"), JSON.stringify(generated.state, null, 2));
    const project = join(owner, "browser-proof");
    await cp(destination, project, { recursive: true, force: false, errorOnExist: true, dereference: false });
    const app = join(project, "apps/web");
    const authoredCopy = [["en-CA", "Booking at this studio is paused for the season."],
      ...(multilingual ? [["fr-CA", "Les rendez-vous en ligne sont suspendus pour cet atelier !"]] : [])];
    const authoredCopyEvidence = [];
    for (const [locale, unavailable] of authoredCopy) {
      const path = `content/${locale}/booking-calendly.yaml`;
      const original = await readFile(join(app, path), "utf8");
      const expected = parse(original);
      const edited = original.replace(/^unavailable: [^\n]+$/mu, () => `unavailable: ${JSON.stringify(unavailable)}`);
      assert.notEqual(edited, original, path);
      await writeFile(join(app, path), edited);
      const readback = await readFile(join(app, path), "utf8");
      assert.deepEqual(parse(readback), { ...expected, unavailable }, path);
      authoredCopyEvidence.push({ locale, path, unavailable,
        originalDigest: createHash("sha256").update(original).digest("hex"),
        authoredDigest: createHash("sha256").update(readback).digest("hex") });
    }
    await writeFile(join(owner, "authored-booking-copy.json"), JSON.stringify(authoredCopyEvidence, null, 2));

    async function run(name, arguments_, additions = {}, succeeds = true) {
      let result;
      try {
        result = await runPnpm(arguments_, { cwd: project, env: { ...environment, ...additions } });
        commands.push({ name, arguments: arguments_, exitCode: 0 });
      } catch (error) {
        result = { stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
        commands.push({ name, arguments: arguments_, exitCode: error.code });
        if (succeeds) {
          await writeFile(join(owner, `${name}.log`), result.stdout + result.stderr);
          throw error;
        }
      } finally { await writeFile(join(owner, "commands.json"), JSON.stringify(commands, null, 2)); }
      await writeFile(join(owner, `${name}.log`), result.stdout + result.stderr);
      assert.equal(commands.at(-1).exitCode === 0, succeeds, name);
      return result;
    }

    const entries = await readdir(destination, { recursive: true, withFileTypes: true });
    const sourcePaths = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(destination.length + 1)).sort();
    async function sourceDigest() {
      const digest = createHash("sha256");
      for (const path of sourcePaths) { digest.update(path); digest.update(await readFile(join(project, path))); }
      return digest.digest("hex");
    }
    async function artifactDigest() {
      const staticRoot = join(app, ".open-next/assets");
      const entries = await readdir(staticRoot, { recursive: true, withFileTypes: true });
      const paths = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(staticRoot.length + 1)).sort();
      const digest = createHash("sha256");
      for (const path of paths) { digest.update(path); digest.update(await readFile(join(staticRoot, path))); }
      return { workerSha256: createHash("sha256").update(await readFile(join(app, ".open-next/worker.js"))).digest("hex"), staticSha256: digest.digest("hex"), staticFiles: paths.length };
    }
    async function browser(name, mode, target, runtimeUrl, expectedUrl, runtimeKey, expectedKey) {
      const reportPath = join(owner, `${name}.json`);
      await run(name, ["--dir", "apps/web", "run", `test:e2e:${mode}`, "--reporter=json", "--output", join(owner, `${name}-results`), "calendly-booking.spec.ts", ...(contact ? ["web3forms-contact.spec.ts"] : [])], {
        APPLICATION_ENVIRONMENT: target,
        ...(mode === "dev" ? { WATCHPACK_POLLING: "true" } : {}),
        ...(mode === "preview" && target !== "development" ? { CLOUDFLARE_ENV: target } : {}),
        NEXT_PUBLIC_CALENDLY_URL: runtimeUrl,
        NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: runtimeKey,
        BOOKING_TEST_EXPECTED_URL: expectedUrl,
        BOOKING_TEST_MODE: bookingMode,
        BOOKING_TEST_MULTILINGUAL: String(multilingual),
        CONTACT_TEST_EXPECTED_ACCESS_KEY: expectedKey,
        PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
      });
      const report = JSON.parse(await readFile(reportPath, "utf8"));
      const bookingCount = (expectedUrl === "" ? 2 : bookingMode === "link" ? 3 : 5) * (multilingual ? 2 : 1) + (expectedUrl === "" ? 0 : 1);
      assert.equal(report.stats.expected, bookingCount + (contact ? expectedKey === "" ? 3 : 7 : 0), name);
      assert.equal(report.stats.unexpected, 0, name);
      assert.equal(report.stats.flaky, 0, name);
      const label = value => value === "" ? "absent" : value === urlA || value === keyA ? "synthetic-A" : "synthetic-B";
      return { executed: report.stats.expected, skipped: report.stats.skipped, expectedUrl: label(expectedUrl), expectedKey: label(expectedKey), runtimeUrl: label(runtimeUrl), runtimeKey: label(runtimeKey) };
    }

    await run("install", ["install", "--frozen-lockfile", "--store-dir", support.store]);
    await run("browser-install", ["--dir", "apps/web", "run", "browser:install"]);
    for (const target of ["development", "staging", "production"]) {
      for (const [label, url] of [["absent", ""], ["invalid", invalidUrl], ["configured", urlA]]) {
        const succeeds = label === "configured" || (target === "development" && label === "absent");
        const inputs = { APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_CALENDLY_URL: url, NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: contact ? keyA : "" };
        const result = await run(`${target}-${label}-preflight`, ["--dir", "apps/web", "run", target === "development" ? "check:environment" : "check:environment:deployment"], inputs, succeeds);
        if (!succeeds) assert.match(result.stderr, /"code":"BOOKING_CONFIGURATION_INVALID","field":"NEXT_PUBLIC_CALENDLY_URL","reason":"(?:missing|invalid)"/u);
        assert.equal((result.stdout + result.stderr).includes(invalidUrl), false);
        if (!succeeds) {
          const failed = await run(`${target}-${label}-build`, ["--dir", "apps/web", "run", "build"], inputs, false);
          assert.match(failed.stderr, /BOOKING_CONFIGURATION_INVALID:NEXT_PUBLIC_CALENDLY_URL:(?:missing|invalid)/u);
          assert.equal((failed.stdout + failed.stderr).includes(invalidUrl), false);
          await assertAbsent(join(app, ".open-next/worker.js"));
        }
      }
    }
    for (const command of ["check:environment", "build"]) {
      const conflict = await run(`target-conflict-${command.replace(":", "-")}`, ["--dir", "apps/web", "run", command], {
        APPLICATION_ENVIRONMENT: "staging", NEXT_PUBLIC_APPLICATION_ENVIRONMENT: "production", NEXT_PUBLIC_CALENDLY_URL: invalidUrl, NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: "invalid-contact-input-sentinel",
      }, false);
      assert.match(conflict.stderr, command === "build" ? /APPLICATION_BUILD_INVALID:NEXT_PUBLIC_APPLICATION_ENVIRONMENT:mismatch/u : /APPLICATION_ENVIRONMENT_INVALID/u);
      assert.doesNotMatch(conflict.stderr, /BOOKING_CONFIGURATION_INVALID|CONTACT_CONFIGURATION_INVALID|invalid-booking-input-sentinel|invalid-contact-input-sentinel/u);
    }
    // This temporary copy is the app root Next actually reads; plain preflight must not load its local file.
    await writeFile(join(app, ".env.local"), `NEXT_PUBLIC_CALENDLY_URL=${invalidUrl}\n`);
    const localInputs = { APPLICATION_ENVIRONMENT: "development", NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: contact ? keyA : "" };
    await run("env-local-plain-preflight", ["--dir", "apps/web", "run", "check:environment"], localInputs);
    const localFileFailure = await run("env-local-next-build", ["--dir", "apps/web", "run", "build"], localInputs, false);
    assert.match(localFileFailure.stderr, /BOOKING_CONFIGURATION_INVALID:NEXT_PUBLIC_CALENDLY_URL:invalid/u);
    assert.equal((localFileFailure.stdout + localFileFailure.stderr).includes(invalidUrl), false);
    await rm(join(app, ".env.local"));

    const developments = multilingual ? [["neither", "", ""], ["booking-only", urlA, ""], ["contact-only", "", keyA], ["both", urlA, keyA]]
      : [["absent", "", ""], ["configured", urlA, contact ? keyA : ""]];
    for (const [label, url, key] of developments) await browser(`development-${label}`, "dev", "development", url, url, key, key);
    const sourceHash = await sourceDigest();
    for (const [target, buildUrl, runtimeUrl, buildKey, runtimeKey] of [
      ["development", "", urlB, "", contact ? keyB : ""],
      ["staging", urlA, urlB, contact ? keyA : "", contact ? keyB : ""],
      ["production", urlB, urlA, contact ? keyB : "", contact ? keyA : ""],
    ]) {
      assert.equal(await sourceDigest(), sourceHash);
      const inputs = { APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_CALENDLY_URL: buildUrl, NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: buildKey };
      await run(`${target}-next`, ["--dir", "apps/web", "run", "build"], inputs);
      await run(`${target}-opennext`, ["--dir", "apps/web", "exec", "opennextjs-cloudflare", "build", "--skipNextBuild"], {
        ...inputs, ...(target === "development" ? {} : { CLOUDFLARE_ENV: target }),
      });
      const before = await artifactDigest();
      const observed = await browser(`${target}-prepared`, "preview", target, runtimeUrl, buildUrl, runtimeKey, buildKey);
      assert.deepEqual(await artifactDigest(), before, "worker and sorted static assets must remain byte-identical after runtime challenge");
      assert.equal(await sourceDigest(), sourceHash);
      artifacts.push({ profile, bookingMode, target, sourceHash, ...before, ...observed });
      await writeFile(join(owner, "artifacts.json"), JSON.stringify(artifacts, null, 2));
    }
    context.diagnostic(JSON.stringify({ owner, artifacts, providers: "all third-party attempts intercepted before navigation" }));
  });
}

const environmentAnalyticsSelection = {
  consent: { policy: "explicit-opt-in" },
  providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
};

test("compiled projects verify authored analytics notices", { timeout: 45 * 60 * 1000 }, async context => {
  const authoredNotices = {
    "en-CA": "Analytics measurements are paused for this project.",
    "fr-CA": "La mesure d’audience est suspendue pour ce projet\u202f!",
  };
  const cli = fileURLToPath(new URL("../../../apps/cli/dist/index.js", import.meta.url));

  async function writeNotice(project, locale, notice) {
    const path = join(project, "apps/web/content", locale, "analytics.yaml");
    const content = await readFile(path, "utf8");
    const noticeEntry = /^collectionDisabledNotice: [^\n]*$/gmu;
    assert.equal([...content.matchAll(noticeEntry)].length, 1, path);
    const updated = content.replace(noticeEntry, () => `collectionDisabledNotice: ${JSON.stringify(notice)}`);
    assert.deepEqual(parse(updated), { ...parse(content), collectionDisabledNotice: notice });
    await writeFile(path, updated);
  }

  for (const profile of ["site", "app"]) {
    await context.test(profile, async row => {
      const owner = await realpath(await mkdtemp(join(tmpdir(), `egeria-authored-analytics-${profile}-`)));
      row.diagnostic(`Retained authored analytics evidence: ${owner}`);
      const project = join(owner, "project");
      const support = await prepareLiveSupport(join(owner, "support"));
      const { environment } = support;
      const generated = await execFileAsync(process.execPath, [
        cli, "create", "--profile", profile, "--name", `authored-analytics-${profile}`,
        "--display-name", "Authored Analytics Notices", "--directory", project, "--multilingual",
        "--cloudflare-web-analytics", "--google-analytics-4", "--microsoft-clarity",
        "--microsoft-clarity-audience", "not-directed-to-minors",
      ], { cwd: owner, env: environment, encoding: "utf8", timeout: 20 * 60 * 1000 });
      await writeFile(join(owner, "create.json"), generated.stdout);
      assert.equal(JSON.parse(generated.stdout).ok, true);
      const state = JSON.parse(await readFile(join(project, ".egeria/state.json"), "utf8"));
      assert.ok(state.lastSuccessfulVerification.checks.includes("component-tests"));
      if (profile === "app") assert.ok(state.lastSuccessfulVerification.checks.includes("worker-integration"));

      await runPnpm(["install", "--frozen-lockfile", "--store-dir", support.store], { cwd: project, env: environment });
      await writeFile(join(owner, "authored-notices.json"), JSON.stringify(authoredNotices, null, 2) + "\n");
      for (const [locale, notice] of Object.entries(authoredNotices)) await writeNotice(project, locale, notice);

      async function verifyComponents(label, selection = []) {
        const log = join(owner, `${label}.log`);
        const result = await runPnpm([
          "--dir", "apps/web", "run", "test:component", "--reporter=verbose", ...selection,
        ], { cwd: project, env: environment }).then(
          completed => ({ ...completed, code: 0 }),
          failed => ({ stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", code: failed.code }),
        );
        await writeFile(log, result.stdout + result.stderr);
        assert.equal(result.code, 0, `Generated ${profile} ${label} component check failed. See ${log}.`);
      }

      await verifyComponents("authored-notices");
      if (profile === "site") {
        const english = parse(await readFile(join(project, "apps/web/content/en-CA/analytics.yaml"), "utf8"));
        await writeNotice(project, "en-CA", english.summary);
        await verifyComponents("notice-matches-summary", ["--testNamePattern", "analytics collection availability"]);
      }
    });
  }
});

for (const [name, profile, contact, booking, multilingual, searchOnly] of [
  ["composed-site", "site", true, "popup", true, false],
  ["portfolio", "portfolio", false, undefined, false, false],
  ["application", "app", false, "inline", false, false],
  ["search-only", "site", false, undefined, false, true],
]) {
  test(`environment analytics builds freeze ${name} activation and destinations`, { timeout: 90 * 60 * 1000 }, async context => {
    const owner = await mkdtemp(join(tmpdir(), `egeria-environment-analytics-${name}-`));
    context.diagnostic(`Retained analytics evidence: ${owner}`);
    const supportRoot = join(owner, "support");
    await mkdir(supportRoot);
    const support = await prepareLiveSupport(supportRoot);
    const environment = { ...support.environment, ...await derivePnpmToolEnvironment("pnpm"), NEXT_PUBLIC_SITE_URL: "https://environment.example.test", BUILD_SOURCE_REVISION: "a".repeat(40), WRANGLER_SEND_METRICS: "false" };
    const commands = [];
    const artifacts = [];
    const identifiersA = {
      NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN: "0123456789abcdef0123456789abcdef",
      NEXT_PUBLIC_GA4_MEASUREMENT_ID: "G-TEST123456",
      NEXT_PUBLIC_CLARITY_PROJECT_ID: "qatest1234",
      NEXT_PUBLIC_SITE_URL: "https://qa.analytics-test.invalid",
      NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION: "synthetic-nonproduction-verification",
      NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: contact ? "00000000-0000-4000-8000-000000000001" : "",
      NEXT_PUBLIC_CALENDLY_URL: booking === undefined ? "" : "https://www.calendly.com:443/egeria-synthetic-nonproduction/intro",
    };
    const identifiersB = {
      NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN: "fedcba9876543210fedcba9876543210",
      NEXT_PUBLIC_GA4_MEASUREMENT_ID: "G-PROD123456",
      NEXT_PUBLIC_CLARITY_PROJECT_ID: "prodtest1234",
      NEXT_PUBLIC_SITE_URL: "https://www.analytics-live.invalid",
      NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION: "synthetic-production-verification",
      NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: contact ? "00000000-0000-4000-8000-000000000002" : "",
      NEXT_PUBLIC_CALENDLY_URL: booking === undefined ? "" : "https://calendly.com/egeria-synthetic-production/intro",
    };
    const analytics = searchOnly ? { consent: { policy: "explicit-opt-in" }, providers: {}, operationalIntegrations: { googleSearchConsole: true } } : environmentAnalyticsSelection;
    const destination = join(owner, "generated");
    const generated = assertSuccess(await generateProject({
      request: { profile, projectName: `analytics-${name}`, displayName: "Analytics Example", analytics,
        ...(contact ? { contactFormWeb3Forms: true } : {}), ...(booking === undefined ? {} : { bookingCalendly: { mode: booking } }), ...(multilingual ? { multilingual: true } : {}),
      }, destination, renderingContext: createApplicationEnvironmentRenderingContext(),
      verifier: createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
    }));
    assert.equal(generated.state.installedCapabilities.find(value => value.identifier === "analytics")?.version, "0.2.0");
    await writeFile(join(owner, "generation-state.json"), JSON.stringify(generated.state, null, 2));
    const project = join(owner, "browser-proof");
    await cp(destination, project, { recursive: true, force: false, errorOnExist: true, dereference: false });
    const app = join(project, "apps/web");
    const compositionPath = "apps/web/tests/e2e/environment-composition.spec.ts";
    if (name === "composed-site") {
      await writeFile(join(project, compositionPath), await readFile(new URL("../../../tests/client-journey/environment-composition.spec.ts", import.meta.url)), { flag: "wx" });
    }
    async function run(label, arguments_, additions = {}, succeeds = true) {
      let result;
      try {
        result = await runPnpm(arguments_, { cwd: project, env: { ...environment, ...additions } });
        commands.push({ label, arguments: arguments_, exitCode: 0 });
      } catch (error) {
        result = { stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
        commands.push({ label, arguments: arguments_, exitCode: error.code });
        if (succeeds) { await writeFile(join(owner, `${label}.log`), result.stdout + result.stderr); throw error; }
      } finally { await writeFile(join(owner, "commands.json"), JSON.stringify(commands, null, 2)); }
      await writeFile(join(owner, `${label}.log`), result.stdout + result.stderr);
      assert.equal(commands.at(-1).exitCode === 0, succeeds, label);
      return result;
    }
    const entries = await readdir(destination, { recursive: true, withFileTypes: true });
    const sourcePaths = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(destination.length + 1)).sort();
    if (name === "composed-site") sourcePaths.push(compositionPath);
    async function sourceDigest() {
      const hash = createHash("sha256");
      for (const path of sourcePaths) { hash.update(path); hash.update(await readFile(join(project, path))); }
      return hash.digest("hex");
    }
    async function artifactDigest() {
      const staticRoot = join(app, ".open-next/assets");
      const entries = await readdir(staticRoot, { recursive: true, withFileTypes: true });
      const paths = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(staticRoot.length + 1)).sort();
      const hash = createHash("sha256");
      for (const path of paths) { hash.update(path); hash.update(await readFile(join(staticRoot, path))); }
      return { workerSha256: createHash("sha256").update(await readFile(join(app, ".open-next/worker.js"))).digest("hex"), staticSha256: hash.digest("hex"), staticFiles: paths.length };
    }
    async function browser(label, mode, build, runtime, screenshotsOff = false) {
      const expectedOrigin = build.NEXT_PUBLIC_SITE_URL || "https://qa.analytics-test.invalid";
      const configPath = join(app, "playwright.analytics-acceptance.config.ts");
      const screenshotOverride = screenshotsOff ? ', screenshot: "off"' : "";
      await writeFile(configPath, `import config from "./playwright.${mode}.config";\nexport default { ...config, retries: 0, use: { ...config.use, baseURL: ${JSON.stringify(expectedOrigin)}${screenshotOverride} } };\n`);
      const warningJourney = "failed storage retains an honest incomplete choice in en-CA";
      const selection = screenshotsOff ? ["--grep", `${warningJourney}$`] :
        name === "composed-site" ? ["tests/e2e/environment-composition.spec.ts"] : [];
      const reportPath = join(owner, `${label}.json`);
      await run(label, ["--dir", "apps/web", "exec", "playwright", "test", "--config", configPath, "tests/e2e/analytics-consent.spec.ts", ...selection, "--reporter=json", "--output", join(owner, `${label}-results`)], {
        ...runtime,
        ...(mode === "dev" ? { WATCHPACK_POLLING: "true" } : {}),
        ...(mode === "preview" && build.APPLICATION_ENVIRONMENT !== "development" ? { CLOUDFLARE_ENV: build.APPLICATION_ENVIRONMENT } : {}),
        ANALYTICS_TEST_BUILD_FLAG: build.NEXT_PUBLIC_ANALYTICS_ENABLED,
        ANALYTICS_TEST_EXPECTED_CLOUDFLARE_TOKEN: searchOnly ? "" : build.NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN,
        ANALYTICS_TEST_EXPECTED_GA4_ID: searchOnly ? "" : build.NEXT_PUBLIC_GA4_MEASUREMENT_ID,
        ANALYTICS_TEST_EXPECTED_CLARITY_ID: searchOnly ? "" : build.NEXT_PUBLIC_CLARITY_PROJECT_ID,
        ANALYTICS_TEST_EXPECTED_SITE_ORIGIN: searchOnly ? "" : build.NEXT_PUBLIC_SITE_URL,
        ANALYTICS_TEST_EXPECTED_VERIFICATION: build.APPLICATION_ENVIRONMENT === "production" ? build.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION : "",
        ANALYTICS_TEST_TARGET: build.APPLICATION_ENVIRONMENT,
        CONTACT_TEST_EXPECTED_ACCESS_KEY: build.NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY,
        BOOKING_TEST_EXPECTED_URL: build.NEXT_PUBLIC_CALENDLY_URL,
        ...(booking === undefined ? {} : { BOOKING_TEST_MODE: booking }),
        PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
      });
      const report = JSON.parse(await readFile(reportPath, "utf8"));
      const active = build.NEXT_PUBLIC_ANALYTICS_ENABLED === "true" && build.NEXT_PUBLIC_GA4_MEASUREMENT_ID !== "";
      const storedDenialCaseCount = active && analytics.providers.googleAnalytics4 !== undefined && analytics.providers.cloudflareWebAnalytics !== undefined
        ? analytics.providers.microsoftClarity === undefined ? 1 : 2
        : 0;
      const expected = searchOnly ? 1 : 15 + (multilingual ? 2 : 1) * (active ? 2 : 1) + (active ? 1 : 0) + (contact || booking !== undefined ? 1 : 0) + storedDenialCaseCount;
      const composed = name === "composed-site" ? (build.NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY === "" ? 2 : 4) : 0;
      assert.equal(report.stats.expected, screenshotsOff ? 1 : expected + composed, label);
      assert.equal(report.stats.skipped, 0, label);
      assert.equal(report.stats.unexpected, 0, label);
      assert.equal(report.stats.flaky, 0, label);
      if (name === "composed-site" && build.APPLICATION_ENVIRONMENT === "staging") {
        const results = report.suites.flatMap(suite => suite.specs)
          .filter(spec => spec.title === warningJourney)
          .flatMap(spec => spec.tests.flatMap(testCase => testCase.results));
        assert.equal(results.length, 1, label);
        assert.equal(results[0].status, "passed", label);
        const images = results[0].attachments.filter(value => value.contentType === "image/png" || value.name === "incomplete-withdrawal");
        assert.deepEqual(images.map(value => [value.name, value.contentType]), screenshotsOff ? [] : [["incomplete-withdrawal", "image/png"]], label);
        if (!screenshotsOff) assert.equal(Buffer.from(images[0].body, "base64").subarray(0, 8).toString("hex"), "89504e470d0a1a0a", label);
      }
      return { executed: report.stats.expected, skipped: report.stats.skipped, report: reportPath };
    }
    await run("install", ["install", "--frozen-lockfile", "--store-dir", support.store]);
    await run("browser-install", ["--dir", "apps/web", "run", "browser:install"]);
    if (name === "composed-site") {
      for (const [label, overrides, pattern] of [
        ["missing-active", { NEXT_PUBLIC_GA4_MEASUREMENT_ID: "" }, /ANALYTICS_CONFIGURATION_INVALID.*NEXT_PUBLIC_GA4_MEASUREMENT_ID.*missing/u],
        ["invalid-off", { NEXT_PUBLIC_ANALYTICS_ENABLED: "false", NEXT_PUBLIC_GA4_MEASUREMENT_ID: "invalid-analytics-input-sentinel" }, /ANALYTICS_CONFIGURATION_INVALID.*NEXT_PUBLIC_GA4_MEASUREMENT_ID.*invalid/u],
        ["production-verification", { APPLICATION_ENVIRONMENT: "production", NEXT_PUBLIC_ANALYTICS_ENABLED: "false", NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION: "" }, /ANALYTICS_CONFIGURATION_INVALID.*NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION.*missing/u],
        ["target-conflict", { NEXT_PUBLIC_APPLICATION_ENVIRONMENT: "production", NEXT_PUBLIC_GA4_MEASUREMENT_ID: "invalid-analytics-input-sentinel" }, /APPLICATION_ENVIRONMENT_INVALID/u],
      ]) {
        for (const command of ["check:environment:deployment", "build"]) {
          const result = await run(`${label}-${command.replaceAll(":", "-")}`, ["--dir", "apps/web", "run", command], { ...identifiersA, APPLICATION_ENVIRONMENT: "staging", NEXT_PUBLIC_ANALYTICS_ENABLED: "true", ...overrides }, false);
          assert.match(result.stderr, label === "target-conflict" && command === "build" ? /APPLICATION_BUILD_INVALID:NEXT_PUBLIC_APPLICATION_ENVIRONMENT:mismatch/u : pattern);
          assert.doesNotMatch(result.stdout + result.stderr, /invalid-analytics-input-sentinel/u);
        }
      }
      await writeFile(join(app, ".env.local"), "NEXT_PUBLIC_GA4_MEASUREMENT_ID=invalid-local-input-sentinel\n");
      const local = { APPLICATION_ENVIRONMENT: "development", NEXT_PUBLIC_ANALYTICS_ENABLED: "false" };
      await run("env-local-process-only", ["--dir", "apps/web", "run", "check:environment"], local);
      const rejected = await run("env-local-next-load", ["--dir", "apps/web", "run", "build"], local, false);
      assert.match(rejected.stderr, /ANALYTICS_CONFIGURATION_INVALID:NEXT_PUBLIC_GA4_MEASUREMENT_ID:invalid/u);
      assert.doesNotMatch(rejected.stdout + rejected.stderr, /invalid-local-input-sentinel/u);
      await rm(join(app, ".env.local")); // this test's own deliberately invalid input
      const partial = { ...identifiersA, APPLICATION_ENVIRONMENT: "development", NEXT_PUBLIC_ANALYTICS_ENABLED: "true", NEXT_PUBLIC_GA4_MEASUREMENT_ID: "", NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: "", NEXT_PUBLIC_CALENDLY_URL: "", NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3100" };
      await browser("development-missing-local-inputs", "dev", partial, partial);
    }
    const sourceHash = await sourceDigest();
    const matrix = searchOnly ? [["development", "false", identifiersA, identifiersB], ["staging", "false", identifiersA, identifiersB], ["production", "false", identifiersB, identifiersA]] :
      name === "composed-site" ? [["development", "false", identifiersA, identifiersB], ["staging", "true", identifiersA, identifiersB], ["production", "true", identifiersB, identifiersA]] :
        [["development", "false", identifiersA, identifiersB], ["development", "true", identifiersA, identifiersB]];
    for (const [target, flag, identifiers, contradiction] of matrix) {
      assert.equal(await sourceDigest(), sourceHash);
      const label = `${target}-${flag}`;
      const build = { ...identifiers, APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_ANALYTICS_ENABLED: flag };
      const runtime = { ...contradiction, APPLICATION_ENVIRONMENT: target, NEXT_PUBLIC_ANALYTICS_ENABLED: flag === "true" ? "false" : "true" };
      await rm(join(app, ".open-next/prepared-artifact.json"), { force: true }); // this proof's prior target receipt was preserved below
      await run(`${label}-next`, ["--dir", "apps/web", "run", "build"], build);
      await run(`${label}-opennext`, ["--dir", "apps/web", "exec", "opennextjs-cloudflare", "build", "--skipNextBuild"], { ...build, ...(target === "development" ? {} : { CLOUDFLARE_ENV: target }) });
      const prepared = mode => ["--dir", "apps/web", "run", "check:prepared-artifact", mode, target, environment.BUILD_SOURCE_REVISION, "--local"];
      await run(`${label}-prepared-record`, prepared("record"), build);
      const preparedReceipt = await readFile(join(app, ".open-next/prepared-artifact.json"));
      await writeFile(join(owner, `${label}-prepared-artifact.json`), preparedReceipt, { flag: "wx" });
      await run(`${label}-prepared-before`, prepared("verify"), build);
      const before = await artifactDigest();
      const staticEntries = await readdir(join(app, ".open-next/assets"), { recursive: true, withFileTypes: true });
      const chunks = [];
      for (const entry of staticEntries) if (entry.isFile() && entry.name.endsWith(".js")) chunks.push(await readFile(join(entry.parentPath, entry.name), "utf8"));
      const browserBytes = chunks.join("\n");
      if (!searchOnly) {
        for (const key of ["NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN", "NEXT_PUBLIC_GA4_MEASUREMENT_ID", "NEXT_PUBLIC_CLARITY_PROJECT_ID"]) {
          assert.ok(browserBytes.includes(identifiers[key]), key);
          assert.equal(browserBytes.includes(contradiction[key]), false, key);
        }
      }
      assert.equal(browserBytes.includes(identifiersA.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION), false);
      if (target !== "production") assert.equal(browserBytes.includes(identifiersB.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION), false);
      const observed = await browser(`${label}-runtime-challenge`, "preview", build, runtime);
      if (name === "composed-site" && target === "staging") {
        await browser("staging-warning-screenshots-off", "preview", build, runtime, true);
      }
      await run(`${label}-prepared-after`, prepared("verify"), runtime);
      assert.deepEqual(await readFile(join(app, ".open-next/prepared-artifact.json")), preparedReceipt);
      assert.deepEqual(await artifactDigest(), before);
      assert.equal(await sourceDigest(), sourceHash);
      artifacts.push({ name, profile, target, sourceHash, rawBuildFlag: flag, build, runtime, ...before, ...observed });
      await writeFile(join(owner, "artifacts.json"), JSON.stringify(artifacts, null, 2));
      if (name === "composed-site" && flag === "false") {
        const reportPath = join(owner, "disabled-neighbor-browser.json");
        await run("disabled-neighbor-browser", ["--dir", "apps/web", "run", "test:e2e:preview", "--reporter=json", "--output", join(owner, "disabled-neighbor-results"), "web3forms-contact.spec.ts", "calendly-booking.spec.ts"], {
          ...runtime, CONTACT_TEST_EXPECTED_ACCESS_KEY: build.NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY, BOOKING_TEST_EXPECTED_URL: build.NEXT_PUBLIC_CALENDLY_URL,
          BOOKING_TEST_MODE: booking, BOOKING_TEST_MULTILINGUAL: String(multilingual), PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
        });
        const report = JSON.parse(await readFile(reportPath, "utf8"));
        assert.equal(report.stats.expected, 18); // eleven Booking and seven Contact cases
        assert.equal(report.stats.skipped, 6); // four unavailable/inline Booking cases and two unavailable Contact cases
        assert.equal(report.stats.unexpected, 0);
        assert.equal(report.stats.flaky, 0);
        await run(`${label}-prepared-neighbors`, prepared("verify"), runtime);
        assert.deepEqual(await readFile(join(app, ".open-next/prepared-artifact.json")), preparedReceipt);
        assert.deepEqual(await artifactDigest(), before);
      }
    }
    context.diagnostic(JSON.stringify({ owner, artifacts, providerBoundary: "synthetic intercepted requests only" }));
  });
}


test("environment persistence generation and lifecycle preserve target isolation", { timeout: 60 * 60 * 1000 }, async context => {
  const owner = await realpath(await mkdtemp(join(tmpdir(), "egeria-environment-persistence-")));
  context.diagnostic(`Retained local persistence evidence: ${owner}`);
  const primary = join(owner, "primary");
  const linked = join(owner, "linked");
  const commands = [];
  const cliUrl = new URL("../../../apps/cli/dist/run-cli.js", import.meta.url).href;
  const coreUrl = new URL("../dist/index.js", import.meta.url).href;
  async function command(label, executable, arguments_, cwd = owner) {
    try {
      const result = await execFileAsync(executable, arguments_, { cwd, encoding: "utf8", maxBuffer: 5 * 1024 * 1024, timeout: 20 * 60 * 1000, env: { PATH: process.env.PATH, LANG: process.env.LANG } });
      await writeFile(join(owner, `${label}.log`), result.stdout + result.stderr);
      commands.push({ label, executable, exitCode: 0 });
      return result.stdout;
    } catch (error) {
      await writeFile(join(owner, `${label}.log`), (error.stdout ?? "") + (error.stderr ?? ""));
      commands.push({ label, executable, exitCode: error.code });
      throw error;
    } finally { await writeFile(join(owner, "commands.json"), JSON.stringify(commands, null, 2)); }
  }
  async function cli(label, arguments_) {
    const source = `import { createCliRunner } from ${JSON.stringify(cliUrl)};
import { createPnpmGeneratedProjectVerifier } from ${JSON.stringify(coreUrl)};
const run = createCliRunner({ createVerifier: () => createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }) }, "2.0.0");
process.exitCode = await run(${JSON.stringify(arguments_)}, { write: value => process.stdout.write(value), writeError: value => process.stderr.write(value) });`;
    return JSON.parse(await command(label, process.execPath, ["--input-type=module", "-e", source]));
  }
  async function commitFixture(label, root) {
    await command(`${label}-add`, "git", ["add", "-A"], root);
    await command(`${label}-commit`, "git", ["commit", "-m", label], root);
  }
  const created = await cli("create", ["create", "--profile", "app", "--name", "persistence-example", "--display-name", "Persistence Example", "--directory", primary, "--application-persistence", "--multilingual", "--contact-form-web3forms", "--booking-calendly", "--calendly-mode", "link", "--google-analytics-4"]);
  assert.equal(created.ok, true);
  const initialState = JSON.parse(await readFile(join(primary, ".egeria/state.json"), "utf8"));
  assert.equal(initialState.schemaVersion, "2.0.0");
  for (const lane of ["cloudflare-types", "unit-tests", "next-build", "opennext-build", "worker-integration", "binding-integration"]) assert.ok(initialState.lastSuccessfulVerification.checks.includes(lane));
  const initialProject = await readFile(join(primary, ".egeria/project.yaml"));
  const initialLock = await readFile(join(primary, "pnpm-lock.yaml"));
  for (const operation of ["infer", "doctor"]) assert.equal((await cli(`initial-${operation}`, [operation, "--directory", primary])).ok, true);
  await command("fixture-init", "git", ["init", "--initial-branch=main", primary]);
  await command("fixture-name", "git", ["config", "user.name", "Persistence Integration Test"], primary);
  await command("fixture-email", "git", ["config", "user.email", "persistence-test@example.test"], primary);
  await commitFixture("generated-persistence", primary);
  await command("fixture-worktree", "git", ["worktree", "add", "-b", "persistence-lifecycle-test", linked], primary);

  // This evidence and its acceptances exercise only the synthetic source-removal contract.
  const inputPath = join(owner, "removal.json");
  const reviewPath = join(owner, "review.json");
  const databases = [{ environment: "local", databaseId: "local-test-database" }];
  const input = { databases, policy: { exportNotBefore: "2026-09-26T00:00:00Z", retainUntil: "2026-10-26T00:00:00Z", recoveryRequirements: [{ environment: "local", scope: "local" }], writeConsistency: "writes-paused" } };
  await writeFile(inputPath, JSON.stringify(input));
  const removalArguments = ["--directory", linked, "--capability", "application-persistence", "--persistence-removal", inputPath];
  const initialPlan = (await cli("removal-subject", ["plan-remove", ...removalArguments])).plan;
  const exportBytes = "synthetic local contract export\n";
  const recoveryBytes = "synthetic local contract recovery\n";
  const digest = bytes => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  await mkdir(join(linked, ".wrangler/removal-evidence"), { recursive: true });
  await writeFile(join(linked, ".wrangler/removal-evidence/export.sql"), exportBytes);
  await writeFile(join(linked, ".wrangler/removal-evidence/recovery.json"), recoveryBytes);
  input.evidence = { schemaVersion: "1.0.0", subject: { ...initialPlan.persistenceRemovalSubject, databases }, databases: [{ ...databases[0],
    export: { artifactReference: "local-export", digest: digest(exportBytes), completedAt: "2026-09-26T01:00:00Z", outcome: "passed" },
    recovery: { artifactReference: "local-recovery", digest: digest(recoveryBytes), exportDigest: digest(exportBytes), scope: "local", restoration: "passed", readback: "passed" },
    writeConsistency: { mode: "writes-paused", outcome: "passed" }, retention: { retainedUntil: "2026-10-26T00:00:00Z", outcome: "passed" },
  }] };
  input.localArtifacts = [{ reference: "local-export", path: ".wrangler/removal-evidence/export.sql" }, { reference: "local-recovery", path: ".wrangler/removal-evidence/recovery.json" }];
  await writeFile(inputPath, JSON.stringify(input));
  const removalPlan = (await cli("plan-remove", ["plan-remove", ...removalArguments])).plan;
  assert.equal(removalPlan.persistenceRemovalReport.recommendation, "ready-for-human-review");
  await writeFile(reviewPath, JSON.stringify({ reportFingerprint: removalPlan.persistenceRemovalReport.reportFingerprint, dispositions: removalPlan.persistenceRemovalReport.requiredReviewItems.map(({ identifier }) => ({ identifier, disposition: "accepted" })) }));
  const removed = await cli("apply-remove", ["apply-remove", ...removalArguments, "--persistence-human-review", reviewPath, "--approved-plan", removalPlan.planFingerprint]);
  assert.equal(removed.ok, true);
  assert.equal(removed.result.status, "verified-final-diff-approval-required");
  const removedState = JSON.parse(await readFile(join(linked, ".egeria/state.json"), "utf8"));
  assert.equal(removedState.installedCapabilities.find(({ identifier }) => identifier === "standards").version, "0.11.0");
  assert.equal(removedState.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version, "0.13.1");
  assert.equal(removedState.installedCapabilities.some(({ identifier }) => identifier === "application-persistence"), false);
  assert.equal(removedState.lastSuccessfulVerification.checks.includes("binding-integration"), false);
  await commitFixture("removed-persistence", linked);
  const additionArguments = ["--directory", linked, "--capability", "application-persistence"];
  const additionPlan = (await cli("plan-readd", ["plan-add", ...additionArguments])).result;
  const added = await cli("apply-readd", ["apply-add", ...additionArguments, "--approved-plan", additionPlan.planFingerprint]);
  assert.equal(added.ok, true);
  assert.equal(added.result.status, "verified-final-diff-approval-required");
  const finalState = JSON.parse(await readFile(join(linked, ".egeria/state.json"), "utf8"));
  assert.deepEqual(finalState.appliedMigrations, ["remove-application-persistence-0-2-0", "add-application-persistence-0-2-0"]);
  for (const [identifier, version] of [["application-persistence", "0.2.0"], ["standards", "0.12.0"], ["deployment-cloudflare", "0.14.1"], ["app-foundation", "0.3.0"]]) assert.equal(finalState.installedCapabilities.find(capability => capability.identifier === identifier).version, version);
  assert.ok(finalState.lastSuccessfulVerification.checks.includes("binding-integration"));
  assert.deepEqual(await readFile(join(linked, ".egeria/project.yaml")), initialProject);
  assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), initialLock);
  for (const operation of ["infer", "doctor"]) assert.equal((await cli(`final-${operation}`, [operation, "--directory", linked])).ok, true);
  await writeFile(join(owner, "verification-evidence.json"), JSON.stringify({ initial: initialState.lastSuccessfulVerification, removed: removedState.lastSuccessfulVerification, restored: finalState.lastSuccessfulVerification, localSyntheticOnly: true, providerAccess: false }, null, 2));
});

test("environment email generation and lifecycle preserve recipient isolation", { timeout: 90 * 60 * 1000 }, async context => {
  const owner = await realpath(await mkdtemp(join(tmpdir(), "egeria-environment-email-")));
  context.diagnostic(`Retained local email evidence: ${owner}`);
  const cliUrl = new URL("../../../apps/cli/dist/run-cli.js", import.meta.url).href;
  const coreUrl = new URL("../dist/index.js", import.meta.url).href;
  const commands = [];
  const receipts = [];
  const supportRoot = join(owner, "support");
  await mkdir(supportRoot);
  const support = await prepareLiveSupport(supportRoot);
  const environment = { ...support.environment, ...await derivePnpmToolEnvironment("pnpm"), NEXT_PUBLIC_SITE_URL: "https://environment.example.test", BUILD_SOURCE_REVISION: "a".repeat(40), WRANGLER_SEND_METRICS: "false" };
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  async function command(label, executable, arguments_, cwd = owner, additions = {}) {
    const startedAt = new Date().toISOString();
    const started = performance.now();
    try {
      const result = await execFileAsync(executable, arguments_, { cwd, encoding: "utf8", maxBuffer: 5 * 1024 * 1024, timeout: 20 * 60 * 1000, env: { ...environment, ...additions } });
      await writeFile(join(owner, `${label}.log`), result.stdout + result.stderr);
      commands.push({ label, executable, arguments: arguments_, cwd, startedAt, finishedAt: new Date().toISOString(), durationMilliseconds: performance.now() - started, exitCode: 0, captureStatus: "complete", log: join(owner, `${label}.log`) });
      return result.stdout;
    } catch (error) {
      await writeFile(join(owner, `${label}.log`), (error.stdout ?? "") + (error.stderr ?? ""));
      commands.push({ label, executable, arguments: arguments_, cwd, startedAt, finishedAt: new Date().toISOString(), durationMilliseconds: performance.now() - started, exitCode: error.code, signal: error.signal, captureStatus: "complete", log: join(owner, `${label}.log`) });
      throw error;
    } finally { await writeFile(join(owner, "commands.json"), JSON.stringify(commands, null, 2)); }
  }
  async function cli(label, arguments_) {
    const source = `import { createCliRunner } from ${JSON.stringify(cliUrl)};
import { createPnpmGeneratedProjectVerifier } from ${JSON.stringify(coreUrl)};
const run = createCliRunner({ createVerifier: () => createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }) }, "2.0.0");
process.exitCode = await run(${JSON.stringify(arguments_)}, { write: value => process.stdout.write(value), writeError: value => process.stderr.write(value) });`;
    return JSON.parse(await command(label, process.execPath, ["--input-type=module", "-e", source]));
  }
  async function record(label, root, email, persistence) {
    const state = JSON.parse(await readFile(join(root, ".egeria/state.json"), "utf8"));
    const versions = Object.fromEntries(state.installedCapabilities.map(({ identifier, version }) => [identifier, version]));
    assert.equal(versions["transactional-email-resend"], email ? "0.2.0" : undefined);
    assert.equal(versions["application-persistence"], persistence ? "0.2.0" : undefined);
    if (email || label.includes("remove")) assert.equal(versions["app-foundation"], "0.3.0");
    assert.equal(versions["site-routing"], state.origin.profile === "portfolio" ? undefined : "0.5.0");
    for (const operation of ["infer", "doctor"]) assert.equal((await cli(`${label}-${operation}`, [operation, "--directory", root])).ok, true);
    receipts.push({ label, root, versions, verification: state.lastSuccessfulVerification,
      projectSha256: digest(await readFile(join(root, ".egeria/project.yaml"))), lockSha256: digest(await readFile(join(root, "pnpm-lock.yaml"))) });
    await writeFile(join(owner, "verification-evidence.json"), JSON.stringify({ receipts, localSyntheticOnly: true, liveProviderAccess: false }, null, 2));
  }
  async function commitFixture(label, root) {
    await command(`${label}-add-files`, "git", ["add", "-A"], root);
    await command(`${label}-commit`, "git", ["commit", "-m", label], root);
  }
  const projects = new Map();
  for (const profile of ["portfolio", "site", "app"]) {
    const primary = join(owner, `${profile}-primary`);
    const selected = profile === "portfolio" ? [] : ["--transactional-email-resend"];
    const neighbors = profile === "app" ? ["--application-persistence", "--contact-form-web3forms", "--booking-calendly", "--calendly-mode", "link", "--google-analytics-4"] : [];
    const created = await cli(`${profile}-create`, ["create", "--profile", profile, "--name", "email-example", "--display-name", "Email Example", "--directory", primary, ...selected, ...neighbors]);
    assert.equal(created.ok, true);
    await record(`${profile}-create`, primary, profile !== "portfolio", profile === "app");
    if (profile === "site") { projects.set(profile, primary); continue; }
    await command(`${profile}-init`, "git", ["init", "--initial-branch=main", primary]);
    await command(`${profile}-name`, "git", ["config", "user.name", "Email Integration Test"], primary);
    await command(`${profile}-identity`, "git", ["config", "user.email", "email-test@example.test"], primary);
    await commitFixture(`${profile}-generated`, primary);
    const primaryProject = await readFile(join(primary, ".egeria/project.yaml"));
    const primaryLock = await readFile(join(primary, "pnpm-lock.yaml"));
    const linked = join(owner, `${profile}-linked`);
    await command(`${profile}-worktree`, "git", ["worktree", "add", "-b", `${profile}-email-lifecycle-test`, linked], primary);
    const neighborPaths = profile === "app" ? ["apps/web/src/configuration/application-database.ts", "apps/web/src/integrations/contact-form-web3forms/contact-settings.ts", "apps/web/src/integrations/booking-calendly/booking-settings.ts", "apps/web/src/integrations/analytics/analytics-configuration.ts"] : [];
    const neighborBytes = new Map(await Promise.all(neighborPaths.map(async path => [path, await readFile(join(linked, path))])));
    for (const [index, operation] of (profile === "portfolio" ? ["add", "remove", "add"] : ["remove", "add"]).entries()) {
      const label = `${profile}-${index}-${operation}`;
      const arguments_ = ["--directory", linked, "--capability", "transactional-email-resend"];
      const envelope = await cli(`${label}-plan`, [`plan-${operation}`, ...arguments_]);
      const plan = operation === "add" ? envelope.result : envelope.plan;
      assert.equal(plan.capability.version, "0.2.0");
      const executed = await cli(`${label}-apply`, [`apply-${operation}`, ...arguments_, "--approved-plan", plan.planFingerprint]);
      assert.equal(executed.ok, true);
      assert.equal(executed.result.status, "verified-final-diff-approval-required");
      await record(label, linked, operation === "add", profile === "app");
      for (const [path, bytes] of neighborBytes) assert.deepEqual(await readFile(join(linked, path)), bytes);
      if (profile === "app") assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), primaryLock);
      await commitFixture(label, linked);
    }
    assert.deepEqual(await readFile(join(primary, ".egeria/project.yaml")), primaryProject);
    assert.deepEqual(await readFile(join(primary, "pnpm-lock.yaml")), primaryLock);
    projects.set(profile, linked);
  }

  const workerProject = join(owner, "intercepted-worker");
  await cp(projects.get("portfolio"), workerProject, { recursive: true, filter: source => ![".git", "node_modules", ".next", ".open-next", ".wrangler"].includes(source.split("/").at(-1)) });
  const app = join(workerProject, "apps/web");
  await mkdir(join(app, "app/email-proof"));
  await writeFile(join(app, "app/email-proof/route.ts"), `import { Cause, Effect, Exit } from "effect";
import { TransactionalEmailSender } from "@/src/application/transactional-email-sender";
import { serverTransactionalEmailLayer } from "@/src/composition/server-transactional-email";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  let attemptedCalls = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async input => {
    if (input !== "https://api.resend.com/emails") throw new Error("Unexpected transport");
    attemptedCalls += 1;
    return Response.json({ id: "synthetic-acceptance" });
  };
  try {
    const recipient = new URL(request.url).searchParams.has("unauthorized") ? "different@example.test" : "allowed@example.test";
    const program = Effect.gen(function* () {
      const sender = yield* TransactionalEmailSender;
      return yield* sender.send({ to: recipient, subject: "Synthetic example", text: "Synthetic message", idempotencyKey: "worker-example-001" });
    }).pipe(Effect.provide(serverTransactionalEmailLayer));
    const result = await Effect.runPromiseExit(program);
    const reason = Exit.isFailure(result) ? result.cause.reasons.find(Cause.isFailReason) : undefined;
    return Response.json({ outcome: Exit.isSuccess(result) ? "accepted" : reason?.error.code ?? "unexpected-failure", attemptedCalls });
  } finally { globalThis.fetch = previous; }
}
`);
  const harnessPath = join(app, "email-proof.mjs");
  await writeFile(harnessPath, `import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createTestHarness } from "wrangler";
const target = process.env.APPLICATION_ENVIRONMENT;
const generated = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
const base = { ...generated, main: resolve(".open-next/worker.js"), assets: { ...generated.assets, directory: resolve(".open-next/assets") } };
delete base.env; delete base.$schema;
const valid = { ...base.vars, APPLICATION_ENVIRONMENT: target, RESEND_API_KEY: "re_controlled_test_credential", TRANSACTIONAL_EMAIL_FROM: "sender@example.test", TRANSACTIONAL_EMAIL_DOMAIN: "example.test", ...(target === "production" ? {} : { TRANSACTIONAL_EMAIL_ALLOWED_RECIPIENTS: "allowed@example.test,second@example.test" }) };
const cases = [
  { name: "matching", values: valid, outcome: "accepted", calls: 1 },
  { name: "missing-target", values: { ...valid, APPLICATION_ENVIRONMENT: undefined }, outcome: "transactional-email-configuration", calls: 0 },
  { name: "invalid-target", values: { ...valid, APPLICATION_ENVIRONMENT: "invalid" }, outcome: "transactional-email-configuration", calls: 0 },
  { name: "opposite-target", values: { ...valid, APPLICATION_ENVIRONMENT: target === "production" ? "staging" : "production" }, outcome: "transactional-email-configuration", calls: 0 },
  { name: "invalid-key", values: { ...valid, RESEND_API_KEY: "invalid" }, outcome: "transactional-email-configuration", calls: 0 },
  { name: "invalid-sender", values: { ...valid, TRANSACTIONAL_EMAIL_FROM: "invalid" }, outcome: "transactional-email-configuration", calls: 0 },
  ...(target === "production" ? [{ name: "ignored-list", values: { ...valid, TRANSACTIONAL_EMAIL_ALLOWED_RECIPIENTS: "invalid" }, outcome: "accepted", calls: 1 }] : [
    { name: "missing-list", values: { ...valid, TRANSACTIONAL_EMAIL_ALLOWED_RECIPIENTS: undefined }, outcome: "transactional-email-configuration", calls: 0 },
    { name: "malformed-list", values: { ...valid, TRANSACTIONAL_EMAIL_ALLOWED_RECIPIENTS: "allowed@example.test," }, outcome: "transactional-email-configuration", calls: 0 },
    { name: "unauthorized", values: valid, query: "?unauthorized", outcome: "transactional-email-authorization", calls: 0 },
  ]),
  { name: "restored", values: valid, outcome: "accepted", calls: 1 },
];
const outcomes = [];
for (const scenario of cases) {
  const configPath = resolve("email-proof.wrangler.json");
  await writeFile(configPath, JSON.stringify({ ...base, vars: scenario.values }));
  const server = createTestHarness({ workers: [{ configPath }] });
  try {
    await server.listen();
    const response = await server.fetch("/email-proof" + (scenario.query ?? ""), { method: "POST" });
    assert.equal(response.status, 200, scenario.name);
    const result = await response.json();
    assert.deepEqual(result, { outcome: scenario.outcome, attemptedCalls: scenario.calls }, scenario.name);
    outcomes.push({ name: scenario.name, ...result });
  } finally { await server.close(); }
}
await writeFile(process.argv[2], JSON.stringify({ target, outcomes }, null, 2));
`);
  await command("worker-install", "pnpm", ["install", "--frozen-lockfile", "--store-dir", support.store], workerProject);
  await command("worker-consumer-typecheck", "pnpm", ["--dir", "apps/web", "run", "typecheck"], workerProject);
  async function hashTree(root) {
    const paths = (await readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
    const hash = createHash("sha256");
    for (const path of paths) hash.update(path.slice(root.length)).update(await readFile(path));
    return { sha256: hash.digest("hex"), files: paths.length };
  }
  const sourceBefore = await hashTree(join(app, "src"));
  const consumerBefore = await readFile(join(app, "app/email-proof/route.ts"));
  const artifactEvidence = [];
  for (const target of ["development", "staging", "production"]) {
    await command(`${target}-build`, "pnpm", ["--dir", "apps/web", "run", "build:cloudflare"], workerProject, { APPLICATION_ENVIRONMENT: target });
    const artifact = { target, worker: await hashTree(join(app, ".open-next")), source: sourceBefore, consumerSha256: digest(consumerBefore) };
    await command(`${target}-challenges`, process.execPath, [harnessPath, join(owner, `${target}-outcomes.json`)], app, { APPLICATION_ENVIRONMENT: target });
    assert.deepEqual(await hashTree(join(app, ".open-next")), artifact.worker);
    assert.deepEqual(await hashTree(join(app, "src")), sourceBefore);
    assert.deepEqual(await readFile(join(app, "app/email-proof/route.ts")), consumerBefore);
    artifactEvidence.push(artifact);
    await writeFile(join(owner, "worker-artifacts.json"), JSON.stringify(artifactEvidence, null, 2));
  }

  // These temporary consumers use existing jobs contracts without candidate admission or a product job flow.
  const jobsRoot = new URL("../templates/background-job-delivery/apps/web/", import.meta.url);
  for (const path of ["src/application/job-delivery.ts", "src/application/job-handlers.ts", "src/composition/server-jobs.ts", "src/infrastructure/cloudflare/job-delivery.ts", "src/infrastructure/memory/job-delivery.ts", "tests/unit/job-delivery.test.ts"]) {
    await mkdir(join(app, path, ".."), { recursive: true });
    await writeFile(join(app, path), await readFile(new URL(path, jobsRoot)));
  }
  await writeFile(join(app, "tests/unit/independent-email-jobs.test.ts"), `import { Effect, Exit } from "effect";
import { expect, it, vi } from "vitest";
import { JobDispatcher, type JobEnvelope } from "@/src/application/job-delivery";
import { createCloudflareJobDispatcherLayer } from "@/src/infrastructure/cloudflare/job-delivery";
it("optional absence and invalid independent queue configuration cause no external work", async () => {
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  try {
    expect(await Effect.runPromise(Effect.succeed("email-absent"))).toBe("email-absent");
    for (const target of ["local", "staging", "production"] as const) {
      for (const invalid of ["environment", "binding", "envelope"] as const) {
        const send = vi.fn();
        const configuration = { JOB_ENVIRONMENT: invalid === "environment" ? undefined : target, JOB_QUEUE_NAME: "jobs-" + target, JOB_DEAD_LETTER_QUEUE_NAME: "jobs-" + target + "-dead", JOB_QUEUE: invalid === "binding" ? undefined : { send }, JOB_DEAD_LETTER_QUEUE: { send } };
        const layer = createCloudflareJobDispatcherLayer({ configuration: Effect.succeed(configuration), handlers: [{ type: "synthetic", version: 1, repeatSafety: "monotonic", validate: () => true, handle: () => Effect.void }] });
        const envelope: JobEnvelope = { version: 1, environment: invalid === "envelope" ? target === "production" ? "local" : "production" : target, operationId: "00000000-0000-4000-8000-000000000001", jobType: "synthetic", jobVersion: 1, payload: {} };
        const result = await Effect.runPromiseExit(Effect.flatMap(JobDispatcher, dispatcher => dispatcher.dispatch(envelope)).pipe(Effect.provide(layer)));
        expect(Exit.isFailure(result)).toBe(true);
        expect(send).not.toHaveBeenCalled();
      }
    }
    expect(request).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});
`);
  await command("independent-consumers", "pnpm", ["--dir", "apps/web", "run", "test:unit", "job-delivery.test.ts", "independent-email-jobs.test.ts"], workerProject);
  context.diagnostic(JSON.stringify({ owner, generationReceipts: receipts.length, builtTargets: artifactEvidence.length, transport: "intercepted-only", persistenceBindingChecks: "app generation and lifecycle receipts", jobsCandidateAdmitted: false }));
});


for (const [profile, selection] of [
  ["portfolio", {}],
  ["site", { multilingual: true, contactFormWeb3Forms: true, bookingCalendly: { mode: "popup" }, analytics: {
    consent: { policy: "explicit-opt-in" }, providers: { googleAnalytics4: true }, operationalIntegrations: {},
  } }],
  ["app", { applicationPersistence: true, transactionalEmailResend: true }],
]) {
  test(`${profile} environment metadata and prepared artifacts retain identity across all targets`, { timeout: 90 * 60 * 1000 }, async context => {
    const owner = await mkdtemp(join(tmpdir(), "egeria-environment-prepared-generation-"));
    context.diagnostic(`Retained prepared target evidence: ${owner}`);
    const result = assertSuccess(await generateProject({
      request: { profile, projectName: `prepared-${profile}`, displayName: `Prepared ${profile}`, ...selection },
      destination: join(owner, "project"), renderingContext: createApplicationEnvironmentRenderingContext(selection.applicationPersistence === true),
      verifier: createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
    }));
    const { syntheticApplicationEnvironment, verifyApplicationEnvironmentProject } = await import("../../../scripts/verify-generated-skeletons.mjs");
    if (profile === "site") {
      const browserProject = join(owner, "development-metadata-project");
      await cp(result.destination, browserProject, { recursive: true, force: false, errorOnExist: true, dereference: false });
      const supportRoot = join(owner, "development-metadata-support");
      await mkdir(supportRoot);
      const support = await prepareLiveSupport(supportRoot);
      const explicitOrigin = "https://development.metadata-test.invalid";
      const environment = {
        ...support.environment,
        ...await derivePnpmToolEnvironment("pnpm"),
        ...syntheticApplicationEnvironment(
          result.state.installedCapabilities.map(({ identifier }) => identifier),
          { analytics: selection.analytics, "booking-calendly": selection.bookingCalendly },
          "development", explicitOrigin,
        ),
      };
      const commands = [];
      async function runDevelopmentMetadataCommand(label, arguments_, commandEnvironment = environment) {
        const startedAt = new Date().toISOString();
        let result;
        let failure;
        try {
          result = await runPnpm(arguments_, { cwd: browserProject, env: commandEnvironment });
        } catch (error) {
          result = error;
          failure = error;
        }
        await writeFile(join(owner, `development-origin-${label}.stdout`), result.stdout ?? "", { flag: "wx" });
        await writeFile(join(owner, `development-origin-${label}.stderr`), result.stderr ?? "", { flag: "wx" });
        commands.push({
          label, arguments: arguments_, startedAt, completedAt: new Date().toISOString(),
          nativeExit: failure === undefined ? 0 : typeof failure.code === "number" ? failure.code : null,
          signal: failure?.signal ?? null, captureExit: 0,
        });
        await writeFile(join(owner, "development-origin-commands.json"), JSON.stringify(commands, null, 2));
        if (failure !== undefined) throw failure;
      }
      await runDevelopmentMetadataCommand("install", ["install", "--frozen-lockfile", "--store-dir", support.store]);
      await runDevelopmentMetadataCommand("browser-install", ["--dir", "apps/web", "run", "browser:install"]);
      for (const [label, origin] of [["explicit", explicitOrigin], ["unset", undefined], ["empty", ""]]) {
        const reportPath = join(owner, `development-origin-${label}.json`);
        const browserEnvironment = { ...environment, PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath, WATCHPACK_POLLING: "true" };
        if (origin === undefined) delete browserEnvironment.NEXT_PUBLIC_SITE_URL;
        else browserEnvironment.NEXT_PUBLIC_SITE_URL = origin;
        await runDevelopmentMetadataCommand(label, [
          "--dir", "apps/web", "exec", "playwright", "test", "--config", "playwright.dev.config.ts",
          "tests/e2e/site-quality.spec.ts", "--grep", "uses the configured origin and target for every emitted page metadata$",
          "--retries=0", "--reporter=json", "--output", join(owner, `development-origin-${label}-results`),
        ], browserEnvironment);
        const report = JSON.parse(await readFile(reportPath, "utf8"));
        assert.equal(report.stats.expected, 1, label);
        assert.equal(report.stats.skipped, 0, label);
        assert.equal(report.stats.unexpected, 0, label);
        assert.equal(report.stats.flaky, 0, label);
      }
    }
    const verification = await verifyApplicationEnvironmentProject(result.destination);
    assert.deepEqual(verification.targets.map(({ target }) => target), ["development", "staging", "production"]);
    assert.equal(new Set(verification.targets.map(({ receiptSha256 }) => receiptSha256)).size, 3);
    await writeFile(join(owner, "prepared-target-evidence.json"), JSON.stringify(verification, null, 2));
  });
}


test("compiled portfolios keep project-owned presentation independent", { timeout: 45 * 60 * 1000 }, async context => {
  const owner = await realpath(await mkdtemp(join(tmpdir(), "egeria-project-presentation-")));
  context.diagnostic("Retained matched Portfolio evidence: " + owner);
  const supportRoot = join(owner, "support");
  const support = await prepareLiveSupport(supportRoot);
  const environment = {
    ...support.environment, ...await derivePnpmToolEnvironment("pnpm"),
    APPLICATION_ENVIRONMENT: "development", NEXT_PUBLIC_SITE_URL: "http://localhost:3101",
    BUILD_SOURCE_REVISION: "a".repeat(40), WRANGLER_SEND_METRICS: "false",
    PLAYWRIGHT_BROWSERS_PATH: join(supportRoot, "chromium"),
  };
  const cli = fileURLToPath(new URL("../../../apps/cli/dist/index.js", import.meta.url));
  const stock = join(owner, "stock");
  const branded = join(owner, "branded");
  const style = "apps/web/app/globals.css";
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const record = (name, value) => writeFile(join(owner, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  const sampleCards = {
    "en-CA": {
      title: "Designing a neighbourhood service that makes everyday requests easier to understand and complete",
      summary: "A case study in clear steps and predictable support.",
    },
    "fr-CA": {
      title: "Conception d’un service de quartier qui rend les démarches courantes plus simples à comprendre et à réaliser",
      summary: "Une étude de cas sur des étapes claires et un accompagnement prévisible.",
    },
  };
  const overlay = await readFile(projectOwnedUiOverlay);
  for (const project of [stock, branded]) {
    const creation = await execFileAsync(process.execPath, [
      cli, "create", "--profile", "portfolio", "--multilingual", "--name", "project-presentation",
      "--display-name", "Project Presentation", "--directory", project,
    ], { cwd: owner, env: environment, encoding: "utf8", timeout: 15 * 60 * 1000 });
    assert.equal(creation.stderr, "");
    const result = JSON.parse(creation.stdout);
    assert.equal(result.ok, true);
    assert.equal(result.destination, project);
    for (const [locale, card] of Object.entries(sampleCards)) {
      const path = join(project, "apps/web/content", locale, "localized-content.yaml");
      const copy = parse(await readFile(path, "utf8"));
      const list = copy.pages.home.sections.find(({ id }) => id === "selected-work");
      assert.equal(list.content.projects.length, 1);
      list.content.projects.push({ ...card, href: "https://example.com/work/community-service" });
      await writeFile(path, stringify(copy));
    }
    const layout = join(project, "apps/web/app/layout.tsx");
    const original = await readFile(layout, "utf8");
    const children = "        {children}";
    assert.equal(original.split(children).length, 2);
    await writeFile(layout, original.replace(children, children + '\n        <div hidden style={{ fontFamily: "monospace" }}>\n          <span className="font-sans" data-project-font-probe />\n        </div>'));
    await writeFile(join(project, "apps/web/tests/e2e", projectOwnedUiSpec), overlay, { flag: "wx" });
  }
  const sourceFiles = (await readdir(stock, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath.slice(stock.length + 1), entry.name)).sort();
  const sourceHashes = project => Promise.all(sourceFiles.map(async path => hash(await readFile(join(project, path)))));
  const before = await sourceHashes(stock);
  assert.deepEqual(await sourceHashes(branded), before);

  async function build(project, label) {
    await runPnpm(["install", "--frozen-lockfile", "--store-dir", support.store],
      { cwd: project, env: { ...environment, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" } });
    const web = ["--dir", "apps/web"];
    const pnpm = arguments_ => runPnpm([...web, ...arguments_], { cwd: project, env: environment });
    if (project === stock) await pnpm(["run", "browser:install"]);
    for (const [stage, arguments_] of [
      ["next", ["run", "build"]],
      ["opennext", ["exec", "opennextjs-cloudflare", "build", "--skipNextBuild"]],
      ["prepared", ["run", "check:prepared-artifact", "record", "development", environment.BUILD_SOURCE_REVISION, "--local"]],
    ]) {
      const result = await pnpm(arguments_);
      await writeFile(join(owner, label + "-" + stage + ".log"), result.stdout + result.stderr, { flag: "wx", mode: 0o600 });
    }
    return readFile(join(project, "apps/web/.open-next/prepared-artifact.json"));
  }

  async function preview(project, label, titles, prepared) {
    const reportPath = join(owner, label + "-browser.json");
    const web = ["--dir", "apps/web"];
    const pnpm = (arguments_, additional = {}) => runPnpm([...web, ...arguments_], { cwd: project, env: { ...environment, ...additional } });
    await pnpm(["run", "test:e2e:preview", projectOwnedUiSpec, "--grep", titles.join("|"),
      "--retries=0", "--workers=1", "--trace=off", "--output", join(owner, label + "-browser"), "--reporter=json"],
    { PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath });
    const { stats, errors, suites } = JSON.parse(await readFile(reportPath, "utf8"));
    const cases = suites.flatMap(suite => suite.specs);
    assert.deepEqual(cases.map(({ title }) => title).sort(), titles.toSorted());
    assert.deepEqual([stats.expected, stats.unexpected, stats.flaky, stats.skipped], [titles.length, 0, 0, 0]);
    assert.deepEqual(errors, []);
    for (const entry of cases) {
      assert.equal(entry.tests.length, 1);
      const [test] = entry.tests;
      assert.equal(test.projectName, "chromium");
      assert.equal(test.results.length, 1);
      assert.equal(test.results[0].status, "passed");
    }
    const verified = await pnpm(["run", "check:prepared-artifact", "verify", "development", environment.BUILD_SOURCE_REVISION, "--local"]);
    await writeFile(join(owner, label + "-prepared-verify.log"), verified.stdout, { flag: "wx", mode: 0o600 });
    assert.deepEqual(await readFile(join(project, "apps/web/.open-next/prepared-artifact.json")), prepared);
  }

  const stockPrepared = await build(stock, "stock");
  const stockColors = "the stock portfolio renders the project-owned palette and headings";
  await preview(stock, "stock-before", [stockColors, "the stock portfolio reflows and retains keyboard cues"], stockPrepared);

  const brandedStyle = join(branded, style);
  await writeFile(brandedStyle, await readFile(brandedStyle, "utf8") + [
    "", ":root {", "  --design-font-heading: Georgia, serif;",
    "  --design-color-link: #3d328e;", "  --design-color-link-hover: #24195c;",
    "  --design-color-panel: #23334c;", "  --design-color-action: #ffdf85;",
    "  --design-color-action-ink: #352309;", "  --design-color-action-hover: #fff3ce;",
    "  --design-color-action-ink-hover: #352309;", "}", "",
  ].join("\n"));
  const brandedInputs = await sourceHashes(branded);
  assert.deepEqual(sourceFiles.filter((_, index) => brandedInputs[index] !== before[index]), [style]);
  const brandedPrepared = await build(branded, "branded");
  await preview(branded, "branded", [
    "the branded portfolio renders the project-owned palette and headings",
    "the branded portfolio reflows and retains keyboard cues",
    "the portfolio colour roles can be edited independently",
    "the home action uses the project stylesheet override",
  ], brandedPrepared);

  await preview(stock, "stock-after", [stockColors], stockPrepared);
  const after = await sourceHashes(stock);
  assert.deepEqual(after, before);
  assert.deepEqual(await sourceHashes(branded), brandedInputs);
  await record("source-comparison.json", {
    sources: sourceFiles.map((path, index) => ({ path, stockBefore: before[index], stockAfter: after[index], branded: brandedInputs[index] })),
    prepared: { stock: hash(stockPrepared), branded: hash(brandedPrepared) },
  });
});

test("compiled site verifies authored public integrations and routing together", { timeout: 90 * 60 * 1000 }, async (context) => {
  const owner = await realpath(await mkdtemp(join(tmpdir(), "egeria-authored-public-site-")));
  context.diagnostic("Retained authored public Site evidence: " + owner);
  const project = join(owner, "project");
  const app = join(project, "apps/web");
  const supportRoot = join(owner, "support");
  const support = await prepareLiveSupport(supportRoot);
  const globalNpmrc = join(supportRoot, "global-npmrc");
  await writeFile(globalNpmrc, "", { flag: "wx", mode: 0o600 });
  const environment = {
    ...support.environment,
    ...await derivePnpmToolEnvironment("pnpm"),
    NPM_CONFIG_GLOBALCONFIG: globalNpmrc,
    PLAYWRIGHT_BROWSERS_PATH: join(supportRoot, "chromium"),
    pnpm_config_strict_peer_dependencies: "true",
    pnpm_config_verify_store_integrity: "true",
    BUILD_SOURCE_REVISION: "a".repeat(40),
    WRANGLER_SEND_METRICS: "false",
  };
  const cli = fileURLToPath(new URL("../../../apps/cli/dist/index.js", import.meta.url));
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const record = (name, value) => writeFile(join(owner, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  const commands = [];
  async function observe(label, action) {
    const started = new Date().toISOString();
    try {
      const output = await action();
      commands.push({ label, started, ended: new Date().toISOString(), exitCode: 0 });
      return { ...output, exitCode: 0 };
    } catch (error) {
      const exitCode = Number.isInteger(error.code) ? error.code : null;
      commands.push({ label, started, ended: new Date().toISOString(), exitCode, signal: error.signal ?? null });
      return { exitCode };
    } finally {
      await writeFile(join(owner, "command-statuses.json"), JSON.stringify(commands, null, 2) + "\n", { mode: 0o600 });
    }
  }

  async function pnpm(label, args, additions = {}) {
    const result = await observe(label, () => runPnpm(["--dir", "apps/web", ...args], { cwd: project, env: { ...environment, ...additions } }));
    assert.equal(result.exitCode, 0, label);
    return result.stdout;
  }

  const created = await observe("create-authored-site", () => execFileAsync(process.execPath, [
    cli, "create", "--profile", "site", "--name", "authored-public-site", "--display-name", "Authored public site",
    "--directory", project, "--multilingual", "--booking-calendly", "--calendly-mode", "popup",
    "--contact-form-web3forms", "--google-analytics-4", "--google-search-console",
  ], { cwd: owner, env: environment, encoding: "utf8", timeout: 20 * 60 * 1000 }));
  assert.equal(created.exitCode, 0, "create-authored-site");
  const createResult = JSON.parse(created.stdout);
  assert.equal(createResult.ok, true);
  assert.equal(createResult.destination, project);
  assert.equal(createResult.profile, "site");
  const configuration = parse(await readFile(join(project, ".egeria/project.yaml"), "utf8"));
  assert.deepEqual(configuration.selectedCapabilities, [
    "standards", "content-files", "section-composition", "deployment-cloudflare", "observability",
    "site-routing", "contact-form-web3forms", "analytics", "booking-calendly", "multilingual",
  ]);
  assert.deepEqual(configuration.capabilitySettings.analytics, {
    consent: { policy: "explicit-opt-in" },
    providers: { googleAnalytics4: true },
    operationalIntegrations: { googleSearchConsole: true },
  });
  assert.deepEqual(configuration.capabilitySettings["booking-calendly"], { mode: "popup" });
  const stateBytes = await readFile(join(project, ".egeria/state.json"));
  const state = JSON.parse(stateBytes);
  assert.ok(state.lastSuccessfulVerification.checks.includes("component-tests"));
  assert.deepEqual(state.installedCapabilities.map(({ identifier }) => identifier), configuration.selectedCapabilities);

  const paths = (await readdir(project, { recursive: true, withFileTypes: true })).map(entry => {
    assert.ok(entry.isFile() || entry.isDirectory(), "Generated source must contain ordinary files and directories");
    return entry.isFile() ? join(entry.parentPath, entry.name) : undefined;
  }).filter(Boolean).sort();
  const sourceHashes = async () => Object.fromEntries(await Promise.all(paths.map(async path => [
    path.slice(project.length + 1).replaceAll("\\", "/"), hash(await readFile(path)),
  ])));
  const initial = await sourceHashes();

  const installed = await observe("install-authored-site", () => runPnpm([
    "install", "--frozen-lockfile", "--strict-peer-dependencies", "--store-dir", support.store,
  ], { cwd: project, env: { ...environment, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" } }));
  assert.equal(installed.exitCode, 0, "install-authored-site");
  await pnpm("install-chromium", ["run", "browser:install"]);
  const browserPackage = JSON.parse(await readFile(join(app, "node_modules/@playwright/test/package.json"), "utf8"));
  const appManifest = JSON.parse(await readFile(join(app, "package.json"), "utf8"));
  assert.equal(browserPackage.version, appManifest.devDependencies["@playwright/test"]);
  await record("project-inputs.json", {
    create: createResult,
    project: configuration,
    state: hash(stateBytes),
    lock: initial["pnpm-lock.yaml"],
    workspace: initial["pnpm-workspace.yaml"],
    playwright: browserPackage.version,
  });

  const authored = {
    "en-CA": {
      notice: "Audience measurement is paused at this studio.",
      work: "Studio work",
      home: "Studio home",
      bookingUnavailable: "Studio appointments are paused for the season.",
      heading: "Contact the studio",
      unavailable: "This studio form is unavailable today.",
    },
    "fr-CA": {
      notice: "La mesure d’audience de cet atelier est suspendue.",
      work: "Travaux de l’atelier",
      home: "Accueil de l’atelier",
      bookingUnavailable: "Les rendez-vous de l’atelier sont suspendus pour la saison.",
      heading: "Contacter l’atelier",
      unavailable: "Le formulaire de l’atelier est indisponible aujourd’hui.",
    },
  };
  const editedPaths = [];
  async function edit(locale, name, changeText, expectedData) {
    const relative = "apps/web/content/" + locale + "/" + name + ".yaml";
    const path = join(project, relative);
    const before = await readFile(path, "utf8");
    const after = changeText(before);
    assert.notEqual(after, before, relative);
    assert.deepEqual(parse(after), expectedData(parse(before)), relative);
    await writeFile(path, after);
    editedPaths.push(relative);
  }
  function replaceOnce(text, pattern, replacement) {
    assert.equal([...text.matchAll(pattern)].length, 1);
    return text.replace(pattern, () => replacement);
  }
  function editField(locale, file, key, value) {
    return edit(locale, file,
      text => replaceOnce(text, new RegExp("^" + key + ": .+$", "gmu"), key + ": " + JSON.stringify(value)),
      old => ({ ...old, [key]: value }));
  }
  for (const [locale, values] of Object.entries(authored)) {
    const navigation = [
      { href: "/" + locale + "/work/featured", label: values.work },
      { href: "/" + locale, label: values.home },
    ];
    await editField(locale, "analytics", "collectionDisabledNotice", values.notice);
    const menuYaml = "navigation:\n" + navigation.map(({ href, label }) =>
      "  - href: " + href + "\n    label: " + JSON.stringify(label) + "\n").join("");
    await edit(locale, "localized-content",
      text => replaceOnce(text, /^navigation:\n(?: {2,}.+\n)+/gmu, menuYaml),
      old => {
        assert.deepEqual(old.navigation.map(item => item.href), ["/" + locale, "/" + locale + "/about", "/" + locale + "/work/featured"]);
        return { ...old, navigation };
      });
    await editField(locale, "booking-calendly", "unavailable", values.bookingUnavailable);
    await edit(locale, "contact-form-web3forms",
      text => replaceOnce(
        replaceOnce(text, /^heading: .+$/gmu, "heading: " + JSON.stringify(values.heading)),
        /^unavailable: .+$/gmu, "unavailable: " + JSON.stringify(values.unavailable),
      ),
      old => ({ ...old, heading: values.heading, unavailable: values.unavailable }));
  }
  const finalSources = await sourceHashes();
  assert.deepEqual(Object.keys(initial).filter(path => initial[path] !== finalSources[path]).sort(), editedPaths.sort());
  assert.equal(editedPaths.length, 8);
  await record("authored-inputs.json", { authored, before: initial, after: finalSources, editedPaths });

  const componentOutput = await pnpm("authored-component-suite", ["run", "test:component", "--reporter=verbose"]);
  for (const locale of Object.keys(authored)) {
    assert.ok(componentOutput.includes("keeps " + locale + " choices usable while the compiled collection flag is off"));
    assert.ok(componentOutput.includes("omits the " + locale + " disabled notice when enabled inputs are complete"));
  }
  await writeFile(join(owner, "authored-components.stdout"), componentOutput, { flag: "wx", mode: 0o600 });

  const specs = [
    "site-routing.spec.ts", "calendly-booking.spec.ts", "web3forms-contact.spec.ts",
    "analytics-consent.spec.ts", "environment-composition.spec.ts",
  ];
  const compositionPath = join(app, "tests/e2e/environment-composition.spec.ts");
  const compositionSource = new URL("../../../tests/client-journey/environment-composition.spec.ts", import.meta.url);
  const presentationCase = "the authored site action edit leaves adjacent controls unchanged";
  const presentationPath = join(app, "tests/e2e", projectOwnedUiSpec);
  const synthetic = {
    ga4: "G-TEST123456",
    contact: "00000000-0000-4000-8000-000000000001",
    booking: "https://calendly.com/egeria-synthetic-nonproduction/intro",
  };
  function inputs(mode, configured) {
    const origin = mode === "dev" ? "http://127.0.0.1:3100" : "http://localhost:3101";
    const flag = configured ? "true" : "false";
    const build = {
      APPLICATION_ENVIRONMENT: "development",
      NEXT_PUBLIC_SITE_URL: origin,
      NEXT_PUBLIC_ANALYTICS_ENABLED: flag,
      NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN: "",
      NEXT_PUBLIC_GA4_MEASUREMENT_ID: configured ? synthetic.ga4 : "",
      NEXT_PUBLIC_CLARITY_PROJECT_ID: "",
      NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION: "synthetic-nonproduction-verification",
      NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: configured ? synthetic.contact : "",
      NEXT_PUBLIC_CALENDLY_URL: configured ? synthetic.booking : "",
    };
    const expected = {
      ANALYTICS_TEST_TARGET: "development",
      ANALYTICS_TEST_BUILD_FLAG: flag,
      ANALYTICS_TEST_EXPECTED_SITE_ORIGIN: origin,
      ANALYTICS_TEST_EXPECTED_CLOUDFLARE_TOKEN: "",
      ANALYTICS_TEST_EXPECTED_GA4_ID: configured ? "G-TEST123456" : "",
      ANALYTICS_TEST_EXPECTED_CLARITY_ID: "",
      ANALYTICS_TEST_EXPECTED_VERIFICATION: "",
      CONTACT_TEST_EXPECTED_ACCESS_KEY: configured ? "00000000-0000-4000-8000-000000000001" : "",
      BOOKING_TEST_EXPECTED_URL: configured ? "https://calendly.com/egeria-synthetic-nonproduction/intro" : "",
      BOOKING_TEST_MODE: "popup",
      BOOKING_TEST_MULTILINGUAL: "true",
    };
    return { origin, flag, build, expected };
  }

  function collectCases(report, files = specs, results = [], group = []) {
    for (const spec of report.specs ?? []) {
      const file = spec.file.split(/[\\/]/u).at(-1);
      for (const test of spec.tests) {
        const result = test.results[0];
        assert.ok(files.includes(file));
        assert.equal(test.results.length, 1, spec.title);
        assert.equal(result.retry, 0, spec.title);
        assert.equal(test.projectName, "chromium");
        const evidence = { file, group, project: test.projectName, title: spec.title, status: result.status, duration: result.duration };
        const audits = result.attachments.filter(attachment => attachment.name === "composition-provider-audit");
        if (audits.length === 1) {
          const audit = JSON.parse(Buffer.from(audits[0].body, "base64").toString("utf8"));
          assert.ok(["en-CA", "fr-CA"].includes(audit.locale));
          for (const key of ["analytics", "challenge", "booking", "preflightCount", "postCount", "earlyPostCount", "unexpectedCount"]) {
            assert.ok(Number.isInteger(audit[key]) && audit[key] >= 0);
          }
          assert.ok(audit.submissions.every(submission => ["recipientMatches", "tokenMatches", "sixFieldShapeMatches"].every(key => typeof submission[key] === "boolean")));
          evidence.composition = {
            locale: audit.locale,
            analytics: audit.analytics,
            challenge: audit.challenge,
            booking: audit.booking,
            preflightCount: audit.preflightCount,
            postCount: audit.postCount,
            earlyPostCount: audit.earlyPostCount,
            unexpectedCount: audit.unexpectedCount,
            submissions: audit.submissions.map(({ recipientMatches, tokenMatches, sixFieldShapeMatches }) =>
              ({ recipientMatches, tokenMatches, sixFieldShapeMatches })),
          };
        } else {
          assert.equal(audits.length, 0);
        }
        if (file === "web3forms-contact.spec.ts") {
          const contactAudits = result.attachments.filter(attachment => attachment.name === "provider-request-audit");
          assert.ok(contactAudits.length <= 1);
          if (contactAudits.length === 1) {
            const audit = JSON.parse(Buffer.from(contactAudits[0].body, "base64").toString("utf8"));
            const { postCount, preflightCount, earlySubmitAttempts, unexpected, submissions } = audit;
            for (const count of [postCount, preflightCount, earlySubmitAttempts]) assert.ok(Number.isInteger(count) && count >= 0);
            assert.ok(Array.isArray(unexpected) && Array.isArray(submissions));
            evidence.contact = {
              postCount, preflightCount, earlySubmitAttempts, unexpectedCount: unexpected.length,
              submissions: submissions.map(({ recipientMatches, tokenMatches, sixFieldShapeMatches }) => {
                assert.ok([recipientMatches, tokenMatches, sixFieldShapeMatches].every(value => typeof value === "boolean"));
                return { recipientMatches, tokenMatches, sixFieldShapeMatches };
              }),
            };
          }
        }
        results.push(evidence);
      }
    }
    for (const suite of report.suites ?? []) {
      collectCases(suite, files, results, group.length > 0 || report.file !== undefined ? [...group, suite.title] : []);
    }
    return results;
  }

  const transient = await mkdtemp(join(owner, "browser-raw-"));
  const transientIdentity = await lstat(transient, { bigint: true });
  let activeStage = "composition-copy";
  let retainTransient = false;
  async function readBrowserReport(reportName, result, rawReport) {
    retainTransient = true;
    let bytes;
    try {
      const before = await lstat(rawReport, { bigint: true });
      assert.ok(before.isFile() && before.size <= 64n * 1024n * 1024n && await realpath(rawReport) === rawReport);
      bytes = await readFile(rawReport);
      const after = await lstat(rawReport, { bigint: true });
      assert.ok(before.dev === after.dev && before.ino === after.ino && before.mtimeNs === after.mtimeNs &&
        before.size === after.size && BigInt(bytes.length) === after.size);
    } catch {
      await record(reportName + "-raw-report-hold.json", { exitCode: result.exitCode, reason: "raw-report-unavailable-or-unbound" });
      throw new Error("COMBINED_BROWSER_REPORT_CUSTODY");
    }
    await record(reportName + "-raw-report-receipt.json", { exitCode: result.exitCode, bytes: bytes.length, sha256: hash(bytes) });
    retainTransient = false;
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new Error("COMBINED_BROWSER_REPORT_JSON");
    }
  }
  async function browser(mode, configured, presentationOnly = false) {
    const reportName = mode + (configured ? "-configured" : "-disabled") + (presentationOnly ? "-presentation" : "");
    const selection = presentationOnly ? [projectOwnedUiSpec, "--grep", presentationCase] : specs;
    const { origin, flag, build, expected } = inputs(mode, configured);
    const rawReport = join(transient, reportName + ".json");
    const result = await observe(reportName, () => runPnpm([
      "--dir", "apps/web", "run", "test:e2e:" + mode, "--retries=0", "--workers=1", "--reporter=json",
      "--trace", "off", "--output", join(transient, reportName), ...selection,
    ], { cwd: project, env: { ...environment, ...build, ...expected, PLAYWRIGHT_JSON_OUTPUT_FILE: rawReport } }));
    const report = await readBrowserReport(reportName, result, rawReport);
    return { report, origin, flag, result };
  }

  try {
    await writeFile(compositionPath, await readFile(compositionSource), { flag: "wx", mode: 0o644 });
    const compositionHash = hash(await readFile(compositionPath));
    await record("composition-source.json", { sha256: compositionHash });
    await writeFile(presentationPath, await readFile(projectOwnedUiOverlay), { flag: "wx", mode: 0o644 });
    const presentationHash = hash(await readFile(presentationPath));
    await record("presentation-source.json", { sha256: presentationHash, case: presentationCase });
    for (const mode of ["dev", "preview"]) {
      for (const configured of [false, true]) {
        const label = mode + (configured ? "-configured" : "-disabled");
        activeStage = label + "-preparation";
        const { build } = inputs(mode, configured);
        const receiptPath = join(app, ".open-next/prepared-artifact.json");
        const prepared = operation => [
          "run", "check:prepared-artifact", operation, "development", environment.BUILD_SOURCE_REVISION, "--local",
        ];
        let receipt;
        if (mode === "preview") {
          await assertAbsent(receiptPath);
          await pnpm(label + "-next", ["run", "build"], build);
          await pnpm(label + "-opennext", ["exec", "opennextjs-cloudflare", "build", "--skipNextBuild"], build);
          await pnpm(label + "-prepared-record", prepared("record"), build);
          await pnpm(label + "-prepared-before", prepared("verify"), build);
          receipt = await readFile(receiptPath);
          await record(label + "-prepared.json", JSON.parse(receipt.toString("utf8")));
        }

        activeStage = label + "-browser-report";
        const { report, origin, flag, result } = await browser(mode, configured);
        activeStage = label + "-case-qualification";
        const cases = collectCases(report);
        await record(label + "-safe-report.json", {
          origin, flag, configured, exitCode: result.exitCode, stats: report.stats, cases,
          deliberatelyOmitted: ["raw requests and attachments", "raw browser stdout and stderr", "traces and failure images"],
        });
        assert.equal(result.exitCode, 0, label);
        assert.equal(report.stats.unexpected, 0, label);
        assert.equal(report.stats.flaky, 0, label);
        const expectedByFile = configured ? [[2, 0], [11, 4], [7, 2], [18, 0], [4, 0]] : [[2, 0], [4, 11], [3, 6], [16, 0], [2, 0]];
        for (const [index, file] of specs.entries()) {
          const actual = cases.filter(item => item.file === file);
          const totals = ["passed", "skipped"].map(status => actual.filter(item => item.status === status).length);
          assert.deepEqual(totals, expectedByFile[index], label + " " + file);
          assert.equal(actual.length, totals[0] + totals[1], label + " " + file);
        }
        const contact = cases.filter(item => item.file === "web3forms-contact.spec.ts" && item.status === "passed");
        for (const item of contact) {
          assert.ok(item.contact, item.title);
          assert.equal(item.contact.earlySubmitAttempts, 0, item.title);
          assert.equal(item.contact.unexpectedCount, 0, item.title);
          assert.equal(item.contact.submissions.length, item.contact.postCount, item.title);
          assert.ok(item.contact.submissions.every(values => Object.values(values).every(Boolean)), item.title);
        }
        const composition = cases.filter(item => item.file === "environment-composition.spec.ts");
        for (const item of composition) {
          assert.ok(item.composition, item.title);
          assert.equal(item.composition.postCount, configured ? 1 : 0, item.title);
          assert.equal(item.composition.earlyPostCount, 0, item.title);
          assert.equal(item.composition.unexpectedCount, 0, item.title);
          if (configured) assert.deepEqual(item.composition.submissions, [{ recipientMatches: true, tokenMatches: true, sixFieldShapeMatches: true }], item.title);
        }
        if (mode === "preview" && configured) {
          activeStage = "preview-configured-presentation";
          const presentation = await browser(mode, configured, true);
          const cases = collectCases(presentation.report, [projectOwnedUiSpec]);
          const { expected, unexpected, flaky, skipped } = presentation.report.stats;
          await record(activeStage + "-safe-report.json", {
            exitCode: presentation.result.exitCode, expected, unexpected, flaky, skipped, cases,
          });
          assert.equal(presentation.result.exitCode, 0);
          assert.deepEqual({ expected, unexpected, flaky, skipped }, { expected: 1, unexpected: 0, flaky: 0, skipped: 0 });
          assert.deepEqual(presentation.report.errors, []);
          assert.equal(cases.length, 1);
          assert.equal(cases[0].title, presentationCase);
          assert.equal(cases[0].status, "passed");
          assert.equal(hash(await readFile(presentationPath)), presentationHash);
        }
        assert.deepEqual(await sourceHashes(), finalSources);
        assert.equal(hash(await readFile(compositionPath)), compositionHash);
        if (mode === "preview") {
          await pnpm(label + "-prepared-after", prepared("verify"), build);
          assert.deepEqual(await readFile(receiptPath), receipt);
          if (!configured) {
            activeStage = "preview-disabled-closed-artifact-retention";
            const { rename } = await import("node:fs/promises");
            const retained = join(owner, "preview-disabled-artifacts");
            await mkdir(retained, { mode: 0o700 });
            const directoryIdentities = {};
            for (const name of [".next", ".open-next"]) {
              const beforePath = join(app, name);
              const afterPath = join(retained, name);
              const before = await lstat(beforePath, { bigint: true });
              assert.ok(before.isDirectory() && before.dev === (await lstat(retained, { bigint: true })).dev);
              assert.equal(await realpath(beforePath), beforePath);
              await assertAbsent(afterPath);
              await rename(beforePath, afterPath);
              const after = await lstat(afterPath, { bigint: true });
              assert.ok(after.isDirectory() && after.dev === before.dev && after.ino === before.ino);
              directoryIdentities[name] = { device: String(after.dev), inode: String(after.ino) };
            }
            const artifact = JSON.parse(receipt.toString("utf8"));
            assert.deepEqual(await readFile(join(retained, ".open-next/prepared-artifact.json")), receipt);
            assert.equal((await readFile(join(retained, ".next/BUILD_ID"), "utf8")).trim(), artifact.buildId);
            const movedFiles = artifact.files.filter(file => file.path.startsWith(".open-next/") || file.path.startsWith(".next/"));
            for (const file of movedFiles) {
              assert.ok(file.path.split("/").every(segment => segment !== "." && segment !== ".."));
              assert.equal(hash(await readFile(join(retained, file.path))), file.sha256, file.path);
            }
            assert.ok(movedFiles.some(file => file.path === ".open-next/worker.js"));
            assert.ok(movedFiles.some(file => file.path === ".open-next/assets/BUILD_ID"));
            await record("first-preview-retained.json", { directoryIdentities, preparedSha256: hash(receipt), buildId: artifact.buildId,
              matchedArtifactFiles: movedFiles.length });
          }
        }
      }
    }
  } catch {
    try {
      await record("bounded-runtime-hold.json", { stage: activeStage, reason: "required-proof-check-failed", rawRetained: retainTransient });
    } catch {
      retainTransient = true;
    }
    throw new Error("COMBINED_SITE_PROOF_HELD at " + activeStage);
  } finally {
    const current = await lstat(transient, { bigint: true });
    assert.ok(current.isDirectory() && current.dev === transientIdentity.dev && current.ino === transientIdentity.ino);
    assert.equal(await realpath(transient), transient);
    if (!retainTransient) await rm(transient, { recursive: true });
  }
});
