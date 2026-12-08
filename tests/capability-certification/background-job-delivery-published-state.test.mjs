import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { Readable } from "node:stream";
import test from "node:test";
import { inspectPublishedQueue } from "../../scripts/background-job-delivery-published-state.mjs";

const accountId = "a".repeat(32);
const primaryQueueId = "b".repeat(32);
const deadLetterQueueId = "c".repeat(32);
const workerId = "d".repeat(32);
const versionId = "b98b9569-4fa4-42da-8752-49b204a77f61";
const deploymentId = "66372125-62db-4116-a3bb-b95ecf947412";
const origin = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
const script = "/workers/scripts/stateful-validation-staging";
const worker = `/workers/workers/${workerId}`;
const inventory = "/workers/workers?page=1&per_page=100";
const knownPrivate = "test-private-provider-value";
const consumerId = "e".repeat(32);
const consumerPath = "/queues/" + primaryQueueId + "/consumers/" + consumerId;
const fingerprint = (value) => createHash("sha256").update(value).digest("hex");
const input = {
  accountId, primaryQueueId, deadLetterQueueId, token: "synthetic-provider-credential",
  expectedWorker: fingerprint(workerId), expectedVersion: fingerprint(versionId),
};

function harness({ deploymentVersion = versionId, deploymentInfo, previousVersion } = {}) {
  const results = new Map([
    [inventory, [{ name: "stateful-validation-staging", id: workerId }]],
    [script + "/deployments", { deployments: [{
      id: deploymentId, strategy: "percentage", created_on: "2026-12-08T08:58:06.000Z",
      versions: [{ version_id: deploymentVersion, percentage: 100 }],
    }, ...(previousVersion ? [{
      id: "9db91a14-4479-4c76-a1d1-449a8f811c63", strategy: "percentage", created_on: "2026-12-08T08:50:00.000Z",
      versions: [{ version_id: previousVersion, percentage: 100 }],
    }] : [])] }],
    [script + "/settings", { bindings: [{ name: knownPrivate, type: "secret_text", text: knownPrivate }] }],
    [script + "/subdomain", { enabled: false, previews_enabled: false }],
    [script + "/secrets", []],
    [script + "/schedules", { schedules: [] }],
    [worker, { id: workerId, references: { queues: [] } }],
    [worker + "/versions/" + versionId, { id: versionId, bindings: [] }],
    ["/queues/" + primaryQueueId, { consumers: [ { dead_letter_queue: knownPrivate } ], producers: [] }],
    ["/queues/" + deadLetterQueueId, { consumers: [], producers: [] }],
  ]);
  const requests = [];
  const fetch = async (url, options) => {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.ok(url.startsWith(origin));
    const path = url.slice(origin.length);
    assert.ok(results.has(path), path);
    requests.push(path);
    const info = path === inventory ? { page: 1, count: 1, total_count: 1, per_page: 100 } :
      path === script + "/deployments" ? deploymentInfo : undefined;
    return Response.json({ success: true, errors: path.startsWith("/workers/workers") ? null : [],
      result: results.get(path), ...(info === undefined ? {} : { result_info: info }),
    });
  };
  return { fetch, requests };
}

test("published diagnostic binds both identities and reports only sanitized readback categories", async () => {
  const { fetch, requests } = harness();
  const report = await inspectPublishedQueue({ ...input, fetch });
  assert.deepEqual(report.identity, { worker: "matched", version: "matched" });
  assert.equal(report.workerGuard, "refused");
  assert.equal(report.queueGuard, "refused");
  assert.equal(report.observations.settings.bindingCount, 1);
  assert.equal(report.observations.primary.consumerCount, 1);
  assert.equal(report.observations.inventory.errors, "null");
  assert.equal(requests.length, 10);
  assert.equal(new Set(requests).size, 10);
  assert.doesNotMatch(JSON.stringify(report), new RegExp([knownPrivate, workerId, versionId, deploymentId, input.token].join("|"), "u"));
});

test("a pinned historical version cannot substitute for the current active one", async () => {
  const { fetch, requests } = harness({
    deploymentVersion: "140b79d4-5c34-4f82-9693-d735cf0f03b7", previousVersion: versionId,
  });
  const report = await inspectPublishedQueue({ ...input, fetch });
  assert.deepEqual(report.identity, { worker: "matched", version: "refused" });
  assert.deepEqual(requests, [inventory, script + "/deployments"]);
});

test("a different Worker fingerprint refuses before reading any deployment", async () => {
  const { fetch, requests } = harness();
  const report = await inspectPublishedQueue({ ...input, expectedWorker: "0".repeat(64), fetch });
  assert.deepEqual(report.identity, { worker: "refused", version: "not-read" });
  assert.deepEqual(requests, [inventory]);
});

test("a historical deployment page cannot qualify the current version", async () => {
  const { fetch, requests } = harness({ deploymentInfo: { page: 2, count: 1 } });
  const report = await inspectPublishedQueue({ ...input, fetch });
  assert.deepEqual(report.identity, { worker: "matched", version: "refused" });
  assert.deepEqual(requests, [inventory, script + "/deployments"]);
});

test("missing paired fingerprint stops before provider traffic", async () => {
  const { fetch, requests } = harness();
  await assert.rejects(inspectPublishedQueue({ ...input, expectedWorker: "", fetch }), /QUEUE_PUBLISHED_DIAGNOSTIC_INVALID/u);
  assert.deepEqual(requests, []);
});

function mockExactConsumer(context, reply = () => ({ status: 404 })) {
  const requests = [];
  context.mock.method(https, "request", (url, options, onResponse) => {
    const request = new EventEmitter();
    request.end = () => {
      requests.push({ url, options });
      const { status, headers = {}, bytes = [] } = reply();
      const response = Readable.from(bytes);
      response.statusCode = status;
      response.headersDistinct = headers;
      onResponse(response);
    };
    return request;
  });
  return requests;
}

function publishedHarness(replaceResponse) {
  const { fetch } = harness();
  const primary = "stateful-validation-jobs-staging";
  const deadLetter = "stateful-validation-jobs-staging-dead";
  const bindings = [
    { name: "ASSETS", type: "assets" }, { name: "CF_VERSION_METADATA", type: "version_metadata" },
    { name: "APPLICATION_ENVIRONMENT", type: "plain_text", text: "staging" },
    { name: "JOB_ENVIRONMENT", type: "plain_text", text: "staging" },
    { name: "JOB_QUEUE_NAME", type: "plain_text", text: primary },
    { name: "JOB_DEAD_LETTER_QUEUE_NAME", type: "plain_text", text: deadLetter },
    { name: "JOB_QUEUE", type: "queue", queue_name: primary },
    { name: "JOB_DEAD_LETTER_QUEUE", type: "queue", queue_name: deadLetter },
  ];
  const producer = { type: "worker", script: "stateful-validation-staging" };
  const settings = { message_retention_period: 86400, delivery_delay: 0 };
  const overrides = new Map([
    [script + "/settings", { bindings }],
    [worker, {
      id: workerId, name: "stateful-validation-staging", logpush: false, tail_consumers: [],
      deployed_on: "2026-12-08T08:58:06.000Z", subdomain: { enabled: false, previews_enabled: false },
      references: { dispatch_namespace_outbounds: [], domains: [], durable_objects: [], workers: [],
        queues: [{ queue_consumer_id: consumerId, queue_id: primaryQueueId, queue_name: primary }] },
    }],
    ["/queues/" + primaryQueueId, {
      queue_id: primaryQueueId, queue_name: primary, settings,
      producers_total_count: 1, consumers_total_count: 1, producers: [producer], consumers: [{
        consumer_id: consumerId, type: "worker", script_name: "stateful-validation-staging", queue_name: primary,
        dead_letter_queue: deadLetter, settings: { batch_size: 10, max_wait_time_ms: 5000, max_retries: 3, retry_delay: 5 },
      }],
    }],
    ["/queues/" + deadLetterQueueId, {
      queue_id: deadLetterQueueId, queue_name: deadLetter, settings,
      producers_total_count: 1, consumers_total_count: 0, producers: [producer],
    }],
  ]);
  return (url, options) => {
    const path = url.slice(origin.length);
    const value = overrides.get(path);
    const replacement = replaceResponse?.(path, value);
    if (replacement) return replacement;
    if (value === undefined) return fetch(url, options);
    assert.equal(options.method, "GET");
    return Response.json({ success: true, errors: [], result: value });
  };
}

test("the captured snapshots distinguish strict Queue admission from the retained post-resume semantics", async (context) => {
  mockExactConsumer(context);
  const report = await inspectPublishedQueue({ ...input, fetch: publishedHarness() });
  assert.equal(report.workerGuard, "accepted");
  assert.equal(report.queueGuard, "refused");
  assert.equal(report.postResumeQueueGuard, "accepted");
  assert.equal(report.postResumeConsumerCorrespondence, "matched");
  assert.equal(JSON.stringify(report).includes("e".repeat(32)), false);
});

test("unknown Queue fields identify their precise record without emitting their names", async (context) => {
  mockExactConsumer(context);
  const inspect = location => inspectPublishedQueue({ ...input, fetch: publishedHarness((path, value) => {
    if (path !== "/queues/" + primaryQueueId) return;
    value[location][knownPrivate] = true;
    return Response.json({ success: true, errors: [], result: value });
  }) });
  const settings = await inspect("settings");
  assert.equal(settings.postResumeQueueGuard, "refused");
  assert.equal(settings.observations.primary.settings.additionalFieldCount, 1);
  assert.equal(settings.observations.primary.consumerSettings.additionalFieldCount, 0);
  assert.equal(JSON.stringify(settings).includes(knownPrivate), false);

  const consumer = await inspectPublishedQueue({ ...input, fetch: publishedHarness((path, value) => {
    if (path !== "/queues/" + primaryQueueId) return;
    value.consumers[0].settings[knownPrivate] = true;
    return Response.json({ success: true, errors: [], result: value });
  }) });
  assert.equal(consumer.postResumeQueueGuard, "refused");
  assert.equal(consumer.observations.primary.settings.additionalFieldCount, 0);
  assert.equal(consumer.observations.primary.consumerSettings.additionalFieldCount, 1);
});

test("malformed binding names are reported as unknown without coercion or suppressed evidence", async (context) => {
  const requests = mockExactConsumer(context);
  const report = await inspectPublishedQueue({ ...input, fetch: publishedHarness((path, value) => {
    if (path !== script + "/settings") return;
    value.bindings[0].name = { toString: null, valueOf: null };
    return Response.json({ success: true, errors: [], result: value });
  }) });
  assert.equal(report.workerGuard, "refused");
  assert.equal(report.observations.settings.bindings[0].name, "unknown");
  assert.deepEqual(requests, []);
});

test("a provider envelope with an unrepresentable number cannot become a null-envelope proof in replay", async (context) => {
  const requests = mockExactConsumer(context);
  const report = await inspectPublishedQueue({ ...input, fetch: publishedHarness((path, value) => {
    if (path !== worker) return;
    const text = '{"success":true,"errors":1e999,"result":' + JSON.stringify(value) + '}';
    return new Response(text, { headers: { "Content-Type": "application/json" } });
  }) });
  assert.equal(report.observations.metadata.errors, "other");
  assert.equal(report.workerGuard, "refused");
  assert.deepEqual(requests, []);
});

test("two individually valid guards still report a changed consumer identity", async (context) => {
  const requests = mockExactConsumer(context);
  const report = await inspectPublishedQueue({ ...input, fetch: publishedHarness((path, value) => {
    if (path !== "/queues/" + primaryQueueId) return;
    value.consumers[0].consumer_id = "f".repeat(32);
    return Response.json({ success: true, errors: [], result: value });
  }) });
  assert.equal(report.workerGuard, "accepted");
  assert.equal(report.postResumeQueueGuard, "accepted");
  assert.equal(report.postResumeConsumerCorrespondence, "different");
  assert.deepEqual(requests, []);
});

test("Worker guard replay retains the original bounded byte length", async (context) => {
  mockExactConsumer(context);
  const report = await inspectPublishedQueue({ ...input, fetch: publishedHarness((path, value) => {
    if (path !== script + "/settings") return;
    const text = '{"success":true,"errors":[],"result":' + JSON.stringify(value) +
      ',"ignored":[' + Array(4000).fill("1e20").join(",") + ']}';
    assert.ok(Buffer.byteLength(text) < 65536);
    assert.ok(Buffer.byteLength(JSON.stringify(JSON.parse(text))) > 65536);
    return new Response(text, { headers: { "Content-Type": "application/json" } });
  }) });
  assert.equal(report.workerGuard, "accepted");
  assert.equal(report.postResumeConsumerCorrespondence, "matched");
  assert.equal(JSON.stringify(report).includes("ignored"), false);
});

test("the published diagnostic reads the jointly identified Consumer with one unpooled GET", async (context) => {
  const bytes = Buffer.from(JSON.stringify({ success: true, errors: [], result: {
    consumer_id: consumerId, type: "worker", script: "stateful-validation-staging",
    queue_id: primaryQueueId, worker_id: workerId, [knownPrivate]: knownPrivate,
  } }));
  const requests = mockExactConsumer(context, () => ({
    status: 200, headers: { "content-type": ["application/json"] }, bytes: [bytes],
  }));
  const fetched = [];
  const base = publishedHarness();
  const report = await inspectPublishedQueue({ ...input, fetch: (url, options) => {
    if (url.includes("/consumers/")) fetched.push(url);
    return base(url, options);
  } });
  assert.equal(requests.length, 1);
  assert.deepEqual(fetched, []);
  assert.equal(requests[0].url, origin + consumerPath);
  assert.equal(requests[0].options.method, "GET");
  assert.equal(requests[0].options.agent, false);
  assert.equal(requests[0].options.headers.Authorization, "Bearer " + input.token);
  assert.equal(requests[0].options.headers["Accept-Encoding"], "identity");
  assert.ok(requests[0].options.signal instanceof AbortSignal);
  assert.equal(report.observations.exactConsumer.consumer.idMatchesWorkerReference, true);
  assert.equal(report.observations.exactConsumer.consumer.workerLegacyName, "expected");
  assert.equal(report.observations.exactConsumer.consumer.queueId, "expected");
  assert.equal(report.observations.exactConsumer.consumer.workerId, "expected");
  assert.doesNotMatch(JSON.stringify(report), new RegExp([knownPrivate, consumerId, workerId, primaryQueueId].join("|"), "u"));
});

test("a different returned Consumer is reported as a mismatch after one exact lookup", async (context) => {
  const otherConsumer = "f".repeat(32);
  const bytes = Buffer.from(JSON.stringify({ success: true, errors: [], result: {
    consumer_id: otherConsumer, type: "worker",
  } }));
  const requests = mockExactConsumer(context, () => ({
    status: 200, headers: { "content-type": ["application/json"] }, bytes: [bytes],
  }));
  const report = await inspectPublishedQueue({ ...input, fetch: publishedHarness() });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, origin + consumerPath);
  assert.equal(report.observations.exactConsumer.outcome, "received");
  assert.equal(report.observations.exactConsumer.consumer.idValid, true);
  assert.equal(report.observations.exactConsumer.consumer.idMatchesWorkerReference, false);
  assert.doesNotMatch(JSON.stringify(report), new RegExp([otherConsumer, consumerId, input.token].join("|"), "u"));
});

test("the exact Consumer read records the first refusal without resending or following a redirect", async (context) => {
  let nextStatus = 421;
  const requests = mockExactConsumer(context, () => ({
    status: nextStatus, headers: { location: ["https://other.invalid/"] },
  }));
  for (const status of [421, 302]) {
    nextStatus = status;
    const sends = requests.length;
    const report = await inspectPublishedQueue({ ...input, fetch: publishedHarness() });
    assert.equal(requests.length, sends + 1);
    assert.equal(report.observations.exactConsumer.outcome, "response-refused");
    assert.equal(report.observations.exactConsumer.status, status);
    assert.equal(report.observations.exactConsumer.consumer.shape, "absent");
    assert.equal(JSON.stringify(report).includes("other.invalid"), false);
  }
});

test("the exact Consumer read refuses non-identity encoding and an oversized response", async (context) => {
  const bytes = Buffer.from(JSON.stringify({ success: true, errors: [], result: { consumer_id: consumerId } }));
  let headers = { "content-type": ["application/json"], "content-encoding": ["gzip"] };
  const requests = mockExactConsumer(context, () => ({ status: 200, headers, bytes: [bytes] }));
  for (const responseHeaders of [headers, { "content-type": ["application/json"], "content-length": ["65537"] }]) {
    headers = responseHeaders;
    const report = await inspectPublishedQueue({ ...input, fetch: publishedHarness() });
    assert.equal(report.observations.exactConsumer.outcome, "response-refused");
    assert.equal(report.observations.exactConsumer.consumer.shape, "absent");
  }
  assert.equal(requests.length, 2);
});

test("a different current Consumer refuses before exact Consumer lookup", async (context) => {
  const requests = mockExactConsumer(context);
  const fetched = [];
  const base = publishedHarness((path, value) => {
    if (path !== "/queues/" + primaryQueueId) return;
    value.consumers[0].consumer_id = "f".repeat(32);
    return Response.json({ success: true, errors: [], result: value });
  });
  const report = await inspectPublishedQueue({ ...input, fetch: (...args) => {
    if (args[0].includes("/consumers/")) fetched.push(args[0]);
    return base(...args);
  } });
  assert.deepEqual(requests, []);
  assert.deepEqual(fetched, []);
  assert.equal(report.observations.exactConsumer.outcome, "not-qualified");
  assert.equal(report.workerGuard, "accepted");
});
