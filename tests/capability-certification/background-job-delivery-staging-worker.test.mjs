import assert from "node:assert/strict";
import test from "node:test";
import { createQueueStagingWorker } from "../../scripts/background-job-delivery-staging-worker.mjs";

const accountId = "1".repeat(32);
const workerName = "stateful-validation-staging";
const token = "synthetic-worker-token";
const versionId = "00000000-0000-4000-8000-000000000121";
const deploymentId = "00000000-0000-4000-8000-000000000122";
const inertVersionId = "00000000-0000-4000-8000-000000000131";
const inertDeploymentId = "00000000-0000-4000-8000-000000000132";
const tailId = "2".repeat(32);
const otherTailId = "3".repeat(32);
const time = Date.parse("2026-12-07T20:00:00Z");
const now = () => time;
const privateCanary = "synthetic-value-never-returned";
const scriptsUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts`;
const scriptUrl = `${scriptsUrl}/${workerName}`;
const workersUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/workers`;
const workersListUrl = `${workersUrl}?page=1&per_page=100`;
const metadataWorkerId = "4".repeat(32);
const primaryQueueId = "5".repeat(32);
const consumerId = "6".repeat(32);
const metadataPath = `workers/${metadataWorkerId}`;
const expectedDetachedWorker = {
  workerName, workerId: metadataWorkerId, versionId, deploymentId, workersDevEnabled: false, previewsEnabled: false,
  secretCount: 0, scheduleCount: 0, tailConsumerCount: 0, bindingCount: 8, incomingReferenceCount: 0,
};
const expectedWorker = { ...expectedDetachedWorker, consumerId, incomingReferenceCount: 1 };
const tail = {
  id: tailId, url: `wss://tail.developers.workers.dev/${tailId}`, expires_at: "2026-12-07T20:05:00.000Z",
};
const bindings = [
  { name: "ASSETS", type: "assets" },
  { name: "CF_VERSION_METADATA", type: "version_metadata" },
  { name: "APPLICATION_ENVIRONMENT", type: "plain_text", text: "staging" },
  { name: "JOB_ENVIRONMENT", type: "plain_text", text: "staging" },
  { name: "JOB_QUEUE_NAME", type: "plain_text", text: "stateful-validation-jobs-staging" },
  { name: "JOB_DEAD_LETTER_QUEUE_NAME", type: "plain_text", text: "stateful-validation-jobs-staging-dead" },
  { name: "JOB_QUEUE", type: "queue", queue_name: "stateful-validation-jobs-staging" },
  { name: "JOB_DEAD_LETTER_QUEUE", type: "queue", queue_name: "stateful-validation-jobs-staging-dead" },
];

function ok(result, extras = {}) {
  return Response.json({ success: true, errors: [], result, messages: [privateCanary], ...extras });
}

function workersPage(workers) {
  return ok(workers, {
    result_info: { page: 1, count: workers.length, total_count: workers.length, per_page: 100, total_pages: 1 },
  });
}

function deployment(version = versionId, id = deploymentId) {
  return {
    id, created_on: "2026-12-07T19:58:00Z", source: "api", strategy: "percentage",
    versions: [{ version_id: version, percentage: 100 }],
  };
}

function current(version = versionId, id = deploymentId) {
  return ok({ deployments: [deployment(version, id)] });
}

function deployedWorkerMetadata(phase = "active") {
  const metadata = closedWorkerMetadata();
  metadata.deployed_on = "2026-12-07T19:58:00Z";
  if (phase === "active") {
    metadata.references.queues = [{
      queue_consumer_id: consumerId, queue_id: primaryQueueId, queue_name: "stateful-validation-jobs-staging",
    }];
  }
  return metadata;
}

function readbacks({ version = versionId, id = deploymentId, phase = "active" } = {}) {
  return new Map([
    ["deployments", [current(version, id), current(version, id)]],
    ["subdomain", [ok({ enabled: false, previews_enabled: false })]],
    ["settings", [ok({ bindings: phase === "inert" ? [] : bindings, tail_consumers: [] })]],
    ["secrets", [ok([])]],
    ["schedules", [ok({ schedules: [] })]],
    [metadataPath, [ok(deployedWorkerMetadata(phase))]],
  ]);
}

function setup(replies, overrides = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, ...options, body: options.body === undefined ? undefined : JSON.parse(options.body) });
    assert.ok([scriptsUrl, workersUrl, workersListUrl].includes(url) ||
      url.startsWith(scriptUrl + "/") || url.startsWith(workersUrl + "/"));
    let endpoint = url.slice(scriptUrl.length + 1);
    if (url === scriptsUrl) endpoint = "scripts";
    if (url === workersListUrl) endpoint = "workers-list";
    else if (url.startsWith(workersUrl)) endpoint = url.slice(workersUrl.length - "workers".length);
    const response = replies.get(endpoint)?.shift();
    assert.ok(response, "unexpected Worker request");
    return typeof response === "function" ? response() : response;
  };
  return { worker: createQueueStagingWorker({ accountId, primaryQueueId, token, fetch, now, ...overrides }), calls };
}

function methods(calls) {
  return calls.map(({ method }) => method);
}

function error(reason) {
  const code = `QUEUE_STAGING_WORKER_${reason}`;
  return { name: "Error", code, message: code };
}

test("requires exact well-formed account credentials and injected transport", () => {
  for (const override of [
    { accountId: [accountId] }, { accountId: `${accountId}/workers` },
    { primaryQueueId: undefined }, { primaryQueueId: `${primaryQueueId}/queues` },
    { token: "fake\r\ncopy" }, { fetch: undefined }, { now: false },
  ]) assert.throws(() => setup(new Map(), override), error("INPUT_INVALID"));
});

test("accepts absence only from the complete authenticated unfiltered script list", async () => {
  const { worker, calls } = setup(new Map([["workers-list", [workersPage([{ id: "a".repeat(32), name: "unrelated-worker", tag: privateCanary }])]]]));
  assert.deepEqual(await worker.requireAbsentWorker(), { workerName, absent: true });
  assert.deepEqual(calls.map((call) => call.url), [workersListUrl]);
  assert.deepEqual(methods(calls), ["GET"]);
  assert.equal(new Headers(calls[0].headers).get("authorization"), `Bearer ${token}`);
  assert.equal(calls[0].redirect, "error");
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test("refuses presence, bad statuses, partial list evidence and entries that cannot exclude the staging Worker", async () => {
  const linked = new Response(JSON.stringify({ success: true, result: [] }), {
    headers: { "content-type": "application/json", link: "<https://unrelated.invalid/>; rel=next" },
  });
  for (const reply of [
    workersPage([closedWorkerMetadata()]), workersPage([{}]),
    workersPage([{ id: "a".repeat(32), name: "x" }, { id: "a".repeat(32), name: "y" }]),
    ok(null), ok({ scripts: [] }), ok([]), ok([], { result_info: { page: 1, total_count: 1, total_pages: 2, count: 0 } }),
    workersPage(Array.from({ length: 100 }, (_, index) => ({ id: index.toString(16).padStart(32, "0"), name: `worker-${index}` }))),
    linked,
    Response.json({ success: false, errors: [{ message: privateCanary }] }, { status: 404 }),
    () => { throw new Error(privateCanary); },
  ]) {
    const { worker, calls } = setup(new Map([["workers-list", [reply]]]));
    await assert.rejects(worker.requireAbsentWorker(), error("ABSENCE_UNCONFIRMED"));
    assert.equal(calls.length, 1);
  }
});

test("refuses Worker absence when an otherwise complete page fills its reported capacity", async () => {
  const item = { id: metadataWorkerId, name: "synthetic-unrelated-worker" };
  const fullPage = () => ok([item], { result_info: { count: 1, page: 1, per_page: 1, total_count: 1, total_pages: 1 } });
  const { worker, calls } = setup(new Map([["workers-list", [fullPage, fullPage]]]));
  await assert.rejects(worker.requireAbsentWorker(), error("ABSENCE_UNCONFIRMED"));
  const report = await worker.inspectAbsentWorker();
  assert.equal(report.matchesAbsentWorker, false);
  assert.equal(report.outcome, "collection-refused");
  assert.deepEqual(report.fields.pagination, {
    shape: "object", count: "expected", page: "expected", perPage: "different", totalCount: "expected",
    totalPages: "expected", unknownFieldCount: 0,
  });
  assert.deepEqual(calls.map(({ url, method }) => [method, url]), [["GET", workersListUrl], ["GET", workersListUrl]]);
});

test("observes the same bounded Worker inventory request and absence decision as the protected guard", async () => {
  const items = [{ id: "a".repeat(32), name: "synthetic-unrelated-worker", annotation: privateCanary }];
  const { worker, calls } = setup(new Map([["workers-list", [workersPage(items), workersPage(items)]]]));

  const report = await worker.inspectAbsentWorker();
  assert.deepEqual(report, {
    schemaVersion: 1, matchesAbsentWorker: true, outcome: "received", status: 200, linkPresent: false,
    fields: {
      result: "array", resultCount: 1,
      pagination: { shape: "object", count: "expected", page: "expected", perPage: "expected", totalCount: "expected",
        totalPages: "expected", unknownFieldCount: 0 },
      identities: { invalidNameCount: 0, invalidIdCount: 0, duplicateNameCount: 0, duplicateIdCount: 0, exactWorkerPresent: false },
    },
  });
  assert.deepEqual(await worker.requireAbsentWorker(), { workerName, absent: true });
  assert.deepEqual(calls.map(({ url, signal, ...options }) => {
    assert.ok(signal instanceof AbortSignal);
    return { url, ...options };
  }), Array.from({ length: 2 }, () => ({
    url: workersListUrl, method: "GET", redirect: "error", body: undefined,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  })));
});

test("confirms Worker absence with literal null errors and a complete tenant inventory that omits total pages", async () => {
  const items = Array.from({ length: 5 }, (_, index) => ({
    id: (index + 1).toString(16).padStart(32, "0"), name: `synthetic-other-worker-${index}`,
  }));
  const reply = () => ok(items, { errors: null, result_info: { count: 5, page: 1, per_page: 100, total_count: 5 } });
  const { worker, calls } = setup(new Map([["workers-list", [reply, reply]]]));

  assert.deepEqual(await worker.inspectAbsentWorker(), {
    schemaVersion: 1, matchesAbsentWorker: true, outcome: "received", status: 200, linkPresent: false, envelope: { errors: "null" },
    fields: {
      result: "array", resultCount: 5,
      pagination: { shape: "object", count: "expected", page: "expected", perPage: "expected", totalCount: "expected",
        totalPages: "absent", unknownFieldCount: 0 },
      identities: { invalidNameCount: 0, invalidIdCount: 0, duplicateNameCount: 0, duplicateIdCount: 0, exactWorkerPresent: false },
    },
  });
  assert.deepEqual(await worker.requireAbsentWorker(), { workerName, absent: true });
  assert.deepEqual(calls.map(({ method, url, body, redirect }) => ({ method, url, body, redirect })), [
    { method: "GET", url: workersListUrl, body: undefined, redirect: "error" },
    { method: "GET", url: workersListUrl, body: undefined, redirect: "error" },
  ]);
});

test("refuses a Worker bootstrap when a metadata envelope with null errors cannot prove exact absence", async () => {
  const item = { id: metadataWorkerId, name: "synthetic-other-worker" };
  const listInfo = { count: 1, page: 1, per_page: 100, total_count: 1 };
  const twoItemsInfo = { ...listInfo, count: 2, total_count: 2 };
  const unconfirmed = [
    [[item], { ...listInfo, count: 0 }],
    [[item], { ...listInfo, page: 2 }],
    [[item], { ...listInfo, total_count: 2 }],
    [[item], { ...listInfo, total_pages: 0 }],
    [[item], { ...listInfo, total_pages: 2 }],
    [[item], { ...listInfo, total_pages: null }],
    [[item], { ...listInfo, per_page: undefined }],
    [[item], { ...listInfo, per_page: 0 }],
    [[item], { ...listInfo, per_page: 1 }],
    [[item], { ...listInfo, per_page: 101 }],
    [[item], { ...listInfo, [privateCanary]: true }],
    [[item], undefined],
    [[item, { ...item, name: "synthetic-another-worker" }], twoItemsInfo],
    [[item, { ...item, id: "d".repeat(32) }], twoItemsInfo],
    [[{ ...item, name: workerName }], listInfo],
  ];

  for (const [result, resultInfo] of unconfirmed) {
    const reply = () => ok(result, { errors: null, result_info: resultInfo });
    const { worker, calls } = setup(new Map([["workers-list", [reply, reply]]]));
    await assert.rejects(worker.createClosedWorker(), error("ABSENCE_UNCONFIRMED"));
    const report = await worker.inspectAbsentWorker();
    assert.equal(report.matchesAbsentWorker, false);
    assert.equal(report.outcome, "collection-refused");
    assert.deepEqual(calls.map(({ method, url }) => [method, url]), [["GET", workersListUrl], ["GET", workersListUrl]]);
  }
});

test("reports only fixed outcomes for unreachable, unreadable, linked or rejected Worker responses", async () => {
  const cases = [
    [() => { throw new Error(privateCanary); }, { outcome: "transport-unconfirmed" }],
    [() => Response.json({ secret: privateCanary }, { status: 403 }),
      { outcome: "response-refused", status: 403, linkPresent: false }],
    [() => new Response(privateCanary, { headers: { "Content-Type": "application/json" } }),
      { outcome: "response-refused", status: 200, linkPresent: false }],
    [() => new Response(JSON.stringify({ privateCanary }), { headers: {
      "Content-Type": "application/json", "Content-Length": "65537",
    } }), { outcome: "response-refused", status: 200, linkPresent: false }],
    [() => new Response(JSON.stringify({ value: privateCanary.repeat(4000) }), { headers: {
      "Content-Type": "application/json", "Content-Length": "16",
    } }), { outcome: "response-refused", status: 200, linkPresent: false }],
    [() => new Response(JSON.stringify({ success: true, result: [] }), { headers: {
      "Content-Type": "application/json", Link: `<https://example.invalid/${privateCanary}>; rel=next`,
    } }), { outcome: "response-refused", status: 200, linkPresent: true }],
    [() => Response.json({ success: true, errors: [{ message: privateCanary }] }),
      {
        outcome: "envelope-refused", status: 200, linkPresent: false,
        envelope: {
          shape: "object", success: "true", errors: "nonempty", unknownFieldCount: 0,
          members: { result: false, resultInfo: false, workers: false, data: false, pagination: false },
        },
      }],
  ];
  for (const [reply, expected] of cases) {
    const { worker, calls } = setup(new Map([["workers-list", [reply, reply]]]));
    assert.deepEqual(await worker.inspectAbsentWorker(), {
      schemaVersion: 1, matchesAbsentWorker: false, ...expected,
    });
    await assert.rejects(worker.requireAbsentWorker(), error("ABSENCE_UNCONFIRMED"));
    assert.deepEqual(calls.map(({ url, method }) => [method, url]), [["GET", workersListUrl], ["GET", workersListUrl]]);
  }
});

test("classifies only bounded structure from a refused Worker envelope and preserves the live rejection", async () => {
  const items = [{ id: metadataWorkerId, name: workerName, note: privateCanary }];
  const unrelatedItems = [{ ...items[0], name: "synthetic-unrelated-worker" }];
  const fullBareInventory = [
    ...Array.from({ length: 99 }, (_, index) => ({
      id: (index + 1).toString(16).padStart(32, "0"),
      name: `synthetic-worker-${index + 1}`,
    })),
    ...items,
  ];
  const resultInfo = { count: 1, page: 1, per_page: 100, total_count: 1, total_pages: 1 };
  const identities = {
    invalidNameCount: 0, invalidIdCount: 0, duplicateNameCount: 0, duplicateIdCount: 0, exactWorkerPresent: true,
  };
  const emptyMembers = { result: false, resultInfo: false, workers: false, data: false, pagination: false };
  const cases = [
    [
      { success: true, errors: { detail: privateCanary }, result: unrelatedItems, result_info: resultInfo },
      {
        shape: "object", success: "true", errors: "object", members: { ...emptyMembers, result: true, resultInfo: true },
        unknownFieldCount: 0,
        inventory: {
          result: "array", resultCount: 1, identities: { ...identities, exactWorkerPresent: false },
          pagination: { shape: "object", count: "expected", page: "expected", perPage: "expected", totalCount: "expected",
            totalPages: "expected", unknownFieldCount: 0 },
        },
      },
    ],
    [
      { errors: [], workers: items, [privateCanary]: privateCanary },
      {
        shape: "object", success: "absent", errors: "empty",
        members: { ...emptyMembers, workers: true }, unknownFieldCount: 1,
      },
    ],
    [
      { data: { list: items } },
      {
        shape: "object", success: "absent", errors: "absent",
        members: { ...emptyMembers, data: true }, unknownFieldCount: 0,
      },
    ],
    [
      { pagination: resultInfo },
      {
        shape: "object", success: "absent", errors: "absent",
        members: { ...emptyMembers, pagination: true }, unknownFieldCount: 0,
      },
    ],
    [
      { success: false, result: { workers: items }, result_info: resultInfo },
      {
        shape: "object", success: "false", errors: "absent",
        members: { ...emptyMembers, result: true, resultInfo: true }, unknownFieldCount: 0,
        inventory: { result: "invalid", pagination: { shape: "absent" } },
      },
    ],
    [
      { success: privateCanary, errors: privateCanary, result_info: resultInfo },
      {
        shape: "object", success: "invalid", errors: "string", members: { ...emptyMembers, resultInfo: true },
        unknownFieldCount: 0,
      },
    ],
    [items, { shape: "array", inventory: { result: "array", resultCount: 1, identities, pagination: { shape: "absent" } } }],
    [fullBareInventory, { shape: "array", inventory: { result: "array", resultCount: 100, identities, pagination: { shape: "absent" } } }],
    [Array(101).fill(privateCanary), { shape: "array", inventory: { result: "over-limit", pagination: { shape: "absent" } } }],
    [null, { shape: "null" }],
    [privateCanary, { shape: "primitive" }],
  ];
  for (const [body, envelope] of cases) {
    const reply = () => Response.json(body);
    const { worker, calls } = setup(new Map([["workers-list", [reply, reply]]]));
    await assert.rejects(worker.requireAbsentWorker(), error("ABSENCE_UNCONFIRMED"));
    const report = await worker.inspectAbsentWorker();
    assert.deepEqual(report, {
      schemaVersion: 1, matchesAbsentWorker: false, outcome: "envelope-refused", status: 200, linkPresent: false,
      envelope,
    });
    assert.deepEqual(calls.map(({ url, method }) => [method, url]), [["GET", workersListUrl], ["GET", workersListUrl]]);
    for (const secret of [metadataWorkerId, workerName, privateCanary]) {
      assert.equal(JSON.stringify(report).includes(secret), false);
    }
  }
});

test("preserves HTTP and success checks and reports fixed metadata error subtypes while refusing them", async () => {
  const result = [{ id: metadataWorkerId, name: "synthetic-other-worker" }];
  const body = { success: true, errors: null, result, result_info: { count: 1, page: 1, per_page: 100, total_count: 1 } };
  const refused = [
    [{ ...body, success: false }, 200, "null"],
    [{ ...body, errors: [privateCanary] }, 200, "nonempty"],
    [{ ...body, errors: false }, 200, "boolean"],
    [{ ...body, errors: 0 }, 200, "number"],
    [body, 206, undefined],
  ];
  for (const [envelope, status, errors] of refused) {
    const reply = () => Response.json(envelope, { status });
    const { worker, calls } = setup(new Map([["workers-list", [reply, reply]]]));
    await assert.rejects(worker.requireAbsentWorker(), error("ABSENCE_UNCONFIRMED"));
    const report = await worker.inspectAbsentWorker();
    assert.equal(report.matchesAbsentWorker, false);
    assert.equal(report.status, status);
    assert.equal(report.outcome, status === 200 ? "envelope-refused" : "response-refused");
    assert.equal(report.envelope?.errors, errors);
    assert.equal(JSON.stringify(report).includes(privateCanary), false);
    assert.deepEqual(calls.map(({ method, url }) => [method, url]), [["GET", workersListUrl], ["GET", workersListUrl]]);
  }
});

test("classifies rejected Worker pagination and identities without reporting values or weakening absence", async () => {
  const items = [
    { id: metadataWorkerId, name: workerName, annotation: privateCanary },
    { id: metadataWorkerId, name: workerName },
    { id: privateCanary, name: ` ${privateCanary}` },
  ];
  const cases = [
    [
      () => ok(items, { result_info: { count: 17, page: 1, per_page: null, total_pages: 2, [privateCanary]: privateCanary } }),
      {
        result: "array", resultCount: 3,
        pagination: { shape: "object", count: "different", page: "expected", perPage: "invalid", totalCount: "absent",
          totalPages: "different", unknownFieldCount: 1 },
        identities: { invalidNameCount: 1, invalidIdCount: 1, duplicateNameCount: 1, duplicateIdCount: 1, exactWorkerPresent: true },
      },
    ],
    [
      () => ok(Array(101).fill(privateCanary), { result_info: [] }),
      { result: "over-limit", pagination: { shape: "invalid" } },
    ],
    [() => ok(undefined), { result: "absent", pagination: { shape: "absent" } }],
  ];
  for (const [reply, fields] of cases) {
    const { worker, calls } = setup(new Map([["workers-list", [reply, reply]]]));
    const report = await worker.inspectAbsentWorker();
    assert.deepEqual(report, {
      schemaVersion: 1, matchesAbsentWorker: false, outcome: "collection-refused", status: 200, linkPresent: false,
      fields,
    });
    await assert.rejects(worker.requireAbsentWorker(), error("ABSENCE_UNCONFIRMED"));
    assert.deepEqual(methods(calls), ["GET", "GET"]);
    for (const secret of [privateCanary, metadataWorkerId, workerName]) {
      assert.equal(JSON.stringify(report).includes(secret), false);
    }
  }
});

test("attests the exact native bindings and closed controls on one unchanged active deployment", async () => {
  const replies = readbacks();
  replies.set("settings", [ok({ bindings: [...bindings].reverse(), tail_consumers: [], annotations: { privateCanary } })]);
  replies.set(metadataPath, [ok(deployedWorkerMetadata(), { errors: null })]);
  const { worker, calls } = setup(replies);
  assert.deepEqual(await worker.readActiveWorker(metadataWorkerId, versionId, deploymentId), expectedWorker);
  assert.deepEqual(calls.map(({ url }) => url), [
    `${scriptUrl}/deployments`, `${scriptUrl}/subdomain`, `${scriptUrl}/settings`, `${scriptUrl}/secrets`,
    `${scriptUrl}/schedules`, `${workersUrl}/${metadataWorkerId}`, `${scriptUrl}/deployments`,
  ]);
  assert.deepEqual(methods(calls), ["GET", "GET", "GET", "GET", "GET", "GET", "GET"]);
});

test("retains strict envelopes and supplied pagination for the separate Worker script APIs", async () => {
  const incomplete = { count: 0, page: 1, per_page: 100, total_count: 0 };
  const refused = [
    ["deployments", ok({ deployments: [deployment()] }, { errors: null })],
    ["subdomain", ok({ enabled: false, previews_enabled: false }, { errors: null })],
    ["settings", ok({ bindings, tail_consumers: [] }, { errors: null })],
    ["secrets", ok([], { errors: null })],
    ["schedules", ok({ schedules: [] }, { errors: null })],
    ["secrets", ok([], { result_info: incomplete })],
    ["schedules", ok({ schedules: [] }, { result_info: incomplete })],
  ];
  for (const [path, response] of refused) {
    const replies = readbacks();
    replies.get(path)[0] = response;
    const { worker, calls } = setup(replies);
    await assert.rejects(worker.readActiveWorker(metadataWorkerId, versionId, deploymentId), error("WORKER_UNCONFIRMED"));
    assert.ok(calls.some(({ method, url }) => method === "GET" && url === `${scriptUrl}/${path}`));
    assert.equal(calls.some(({ url }) => url === `${workersUrl}/${metadataWorkerId}`), false);
  }
});

test("accepts omitted optional script tail settings only with exact closed Worker metadata", async () => {
  const replies = readbacks();
  replies.set("settings", [ok({ bindings })]);
  assert.deepEqual(await setup(replies).worker.readActiveWorker(metadataWorkerId, versionId, deploymentId), expectedWorker);

  for (const tail_consumers of [undefined, [{ name: "unrelated-worker" }]]) {
    const contradictory = readbacks();
    contradictory.set("settings", [ok({ bindings })]);
    contradictory.set(metadataPath, [ok({ ...deployedWorkerMetadata(), tail_consumers })]);
    await assert.rejects(setup(contradictory).worker.readActiveWorker(metadataWorkerId, versionId, deploymentId), error("WORKER_UNCONFIRMED"));
  }
});

test("refuses incomplete or contradictory closure, bindings and active deployment evidence", async () => {
  const inconsistent = [
    ["subdomain", ok({ enabled: false })],
    ["subdomain", ok({ enabled: true, previews_enabled: false })],
    ["subdomain", ok({ enabled: false, previews_enabled: true })],
    ["secrets", ok([{ name: privateCanary, type: "secret_text" }])],
    ["schedules", ok({ schedules: [{ cron: "* * * * *" }] })],
    ["settings", ok({ bindings, tail_consumers: null })],
    ["settings", ok({ bindings, tail_consumers: [{ service: "other-worker" }] })],
    ["settings", ok({ bindings: [...bindings, { name: "SECRET", type: "secret_text", text: privateCanary }], tail_consumers: [] })],
    ["settings", ok({ bindings: [...bindings.slice(0, -1), bindings[0]], tail_consumers: [] })],
    ["settings", ok({ bindings: [...bindings.slice(0, -1), { ...bindings.at(-1), queue_name: "wrong" }], tail_consumers: [] })],
    ["settings", ok({ bindings: [...bindings.slice(0, 2), { ...bindings[2], text: "production" }, ...bindings.slice(3)], tail_consumers: [] })],
    ["settings", ok({ bindings: [{ ...bindings[0], unexpected: true }, ...bindings.slice(1)], tail_consumers: [] })],
    ["deployments", ok({ deployments: [{ ...deployment(), versions: [{ version_id: versionId, percentage: 50 }, { version_id: inertVersionId, percentage: 50 }] }] })],
    ["deployments", current(inertVersionId, inertDeploymentId)],
  ];
  for (const [path, reply] of inconsistent) {
    const replies = readbacks();
    replies.get(path)[0] = reply;
    const { worker, calls } = setup(replies);
    await assert.rejects(worker.readActiveWorker(metadataWorkerId, versionId, deploymentId), error("WORKER_UNCONFIRMED"));
    assert.ok(calls.every(({ method }) => method === "GET"));
  }

  const replies = readbacks();
  replies.get("deployments")[1] = current(versionId, inertDeploymentId);
  const { worker } = setup(replies);
  await assert.rejects(worker.readActiveWorker(metadataWorkerId, versionId), error("WORKER_UNCONFIRMED"));
});

test("requires inert readback on a new version and deployment with zero explicit bindings", async () => {
  const inert = { version: inertVersionId, id: inertDeploymentId, phase: "inert" };
  const { worker } = setup(readbacks(inert));
  assert.deepEqual(await worker.readInertWorker(inertVersionId, expectedWorker), {
    ...expectedDetachedWorker, versionId: inertVersionId, deploymentId: inertDeploymentId, bindingCount: 0,
  });

  const sameDeployment = setup(readbacks({ ...inert, id: deploymentId }));
  await assert.rejects(sameDeployment.worker.readInertWorker(inertVersionId, expectedWorker), error("WORKER_UNCONFIRMED"));
  const stillBound = setup(readbacks({ ...inert, phase: "detached" }));
  await assert.rejects(stillBound.worker.readInertWorker(inertVersionId, expectedWorker), error("WORKER_UNCONFIRMED"));
  const replaced = readbacks(inert);
  replaced.set(metadataPath, [ok({ ...deployedWorkerMetadata("inert"), id: "a".repeat(32) })]);
  await assert.rejects(setup(replaced).worker.readInertWorker(inertVersionId, expectedWorker), error("WORKER_UNCONFIRMED"));
  const sameVersion = setup(new Map());
  await assert.rejects(sameVersion.worker.readInertWorker(versionId, expectedWorker), error("WORKER_UNCONFIRMED"));
  assert.deepEqual(sameVersion.calls, []);
});

test("attests zero inert bindings from one exact version read when script settings omit bindings", async () => {
  const versionPath = `${metadataPath}/versions/${inertVersionId}`;
  const inert = { version: inertVersionId, id: inertDeploymentId, phase: "inert" };
  const responses = [
    { version: { id: inertVersionId, bindings: [] }, accepted: true },
    { version: { id: inertVersionId, env: {} }, accepted: true },
    { version: { id: inertVersionId }, accepted: false },
    { version: { id: versionId, bindings: [] }, accepted: false },
    { version: { id: inertVersionId, bindings, env: {} }, accepted: false },
    { version: { id: inertVersionId, bindings: [], env: { APP_DB: { type: "d1" } } }, accepted: false },
  ];
  for (const { version, accepted } of responses) {
    const replies = readbacks(inert);
    replies.set("settings", [ok({ tail_consumers: [] })]);
    replies.set(versionPath, [ok(version, { errors: null })]);
    const { worker, calls } = setup(replies);
    const closure = worker.readInertWorker(inertVersionId, expectedWorker);
    if (accepted) assert.equal((await closure).bindingCount, 0);
    else await assert.rejects(closure, error("WORKER_UNCONFIRMED"));

    assert.equal(calls.filter(({ url }) => url.endsWith(versionPath)).length, 1);
    if (accepted) assert.equal(calls.at(-1).url, `${scriptUrl}/deployments`);
    assert.ok(calls.every(({ method }) => method === "GET"));
  }
});

test("retained Queue closure can prove omitted Beta bindings on the same immutable script version", async () => {
  const inert = { version: inertVersionId, id: inertDeploymentId, phase: "inert" };
  const betaVersion = `${metadataPath}/versions/${inertVersionId}`;
  const scriptVersion = `versions/${inertVersionId}`;
  for (const { beta, stable, continuation, accepted, readsScript } of [
    { beta: { id: inertVersionId }, stable: { id: inertVersionId, resources: { bindings: [] } }, continuation: true,
      accepted: true, readsScript: true },
    { beta: { id: inertVersionId }, stable: { id: versionId, resources: { bindings: [] } }, continuation: true,
      accepted: false, readsScript: true },
    { beta: { id: inertVersionId }, stable: { id: inertVersionId, resources: {} }, continuation: true,
      accepted: false, readsScript: true },
    { beta: { id: inertVersionId }, stable: { id: inertVersionId, resources: { bindings } }, continuation: true,
      accepted: false, readsScript: true },
    { beta: { id: inertVersionId, bindings: null }, continuation: true, accepted: false, readsScript: false },
    { beta: { id: versionId }, continuation: true, accepted: false, readsScript: false },
    { beta: { id: inertVersionId }, continuation: false, accepted: false, readsScript: false },
  ]) {
    const replies = readbacks(inert);
    replies.set("settings", [ok({ tail_consumers: [] })]);
    replies.set(betaVersion, [ok(beta)]);
    if (stable) replies.set(scriptVersion, [ok(stable)]);
    const { worker, calls } = setup(replies, { publishedContinuation: continuation });
    const closure = worker.readInertWorker(inertVersionId, expectedWorker);
    if (accepted) assert.equal((await closure).bindingCount, 0);
    else await assert.rejects(closure, error("WORKER_UNCONFIRMED"));
    assert.equal(calls.filter(({ url }) => url === `${scriptUrl}/${scriptVersion}`).length, Number(readsScript));
  }
});

test("starts one private Tail after the fresh active identity and closes only that session", async () => {
  const replies = readbacks();
  for (const [key, next] of readbacks()) replies.get(key).push(...next);
  replies.set("tails", [ok(tail)]);
  replies.set(`tails/${tailId}`, [ok(undefined)]);
  const { worker, calls } = setup(replies);
  assert.deepEqual(await worker.startTail(expectedWorker), tail);
  await assert.rejects(worker.startTail(expectedWorker), error("TAIL_START_ALREADY_ATTEMPTED"));
  await assert.rejects(worker.closeTail(otherTailId), error("TAIL_CLOSE_REFUSED"));
  assert.deepEqual(await worker.closeTail(tailId), { tailClosed: true });
  await assert.rejects(worker.closeTail(tailId), error("TAIL_CLOSE_ALREADY_ATTEMPTED"));
  assert.deepEqual(calls.filter(({ method }) => method !== "GET").map(({ method, url, body }) => ({ method, url, body })), [
    { method: "POST", url: `${scriptUrl}/tails`, body: { filters: [] } },
    { method: "DELETE", url: `${scriptUrl}/tails/${tailId}`, body: undefined },
  ]);
  for (const [index, call] of calls.entries()) {
    if (call.method !== "GET") {
      assert.equal(calls[index - 2].url, `${workersUrl}/${metadataWorkerId}`);
      assert.equal(calls[index - 1].url, `${scriptUrl}/deployments`);
    }
  }
  assert.equal(calls.at(-1).url, `${scriptUrl}/tails/${tailId}`);
});

test("refuses a Tail write when current deployment changed during readback", async () => {
  const replies = readbacks();
  replies.get("deployments")[1] = current(inertVersionId, inertDeploymentId);
  const { worker, calls } = setup(replies);
  await assert.rejects(worker.startTail(expectedWorker), error("TAIL_START_REFUSED"));
  assert.ok(calls.every(({ method }) => method === "GET"));
});

test("the final continuation check can refuse Tail after the native Worker reread", async () => {
  const { worker, calls } = setup(readbacks(), { publishedContinuation: true });
  let checked = false;
  await assert.rejects(worker.startTail(expectedWorker, async () => {
    assert.equal(calls.at(-1).url, `${scriptUrl}/deployments`);
    checked = true;
    throw new Error("main advanced after native Worker preflight");
  }), { message: "main advanced after native Worker preflight" });
  assert.equal(checked, true);
  assert.ok(calls.every(({ method }) => method === "GET"));
});

test("refuses to open a Tail when the deployment changes while metadata is being read", async () => {
  const replies = readbacks();
  let metadataRead = false;
  replies.set(metadataPath, [() => {
    metadataRead = true;
    return ok(deployedWorkerMetadata());
  }]);
  replies.get("deployments")[1] = () => metadataRead ? current(inertVersionId, inertDeploymentId) : current();
  replies.set("tails", [ok(tail)]);
  const { worker, calls } = setup(replies);

  await assert.rejects(worker.startTail(expectedWorker), error("TAIL_START_REFUSED"));
  assert.equal(metadataRead, true);
  assert.ok(calls.every(({ method }) => method === "GET"));
});

test("retains the Tail identity for equivalent RFC 3339 offset expiry values", async () => {
  for (const expires_at of [
    "2026-12-07T20:05:00.000+00:00", "2026-12-08T01:35:00+05:30", "2026-12-07T17:05:00-03:00",
  ]) {
    const replies = readbacks();
    for (const [key, next] of readbacks()) replies.get(key).push(...next);
    replies.set("tails", [ok({ ...tail, expires_at })]);
    replies.set(`tails/${tailId}`, [ok(undefined)]);
    const { worker, calls } = setup(replies);

    assert.equal(Date.parse((await worker.startTail(expectedWorker)).expires_at), Date.parse(tail.expires_at));
    assert.deepEqual(await worker.closeTail(tailId), { tailClosed: true });
    assert.equal(calls.at(-1).url, `${scriptUrl}/tails/${tailId}`);
  }
});

test("retains an unconfirmed Tail start without retrying or deleting by a guessed ID", async () => {
  const malformedResults = [
    null, { ...tail, extra: privateCanary }, { ...tail, id: `${tailId}/other` },
    { ...tail, url: "https://tail.invalid/socket" },
    { ...tail, url: "wss://someone:private@tail.invalid/socket" },
    { ...tail, url: "wss://tail.invalid:8443/socket" },
    { ...tail, url: "wss://tail.invalid/socket#credential" },
    { ...tail, expires_at: "2026-02-30T19:55:00Z" },
    { ...tail, expires_at: "2026-02-30T19:55:00+01:00" },
    { ...tail, expires_at: "2026-12-07T20:05:00+24:00" },
  ];
  for (const response of [...malformedResults.map(result => ok(result)), ok(tail, { errors: null })]) {
    const replies = readbacks();
    replies.set("tails", [response]);
    const { worker, calls } = setup(replies);
    await assert.rejects(worker.startTail(expectedWorker), error("TAIL_START_UNCONFIRMED"));
    await assert.rejects(worker.startTail(expectedWorker), error("TAIL_START_ALREADY_ATTEMPTED"));
    await assert.rejects(worker.closeTail(), error("TAIL_CLOSE_REFUSED"));
    await assert.rejects(worker.closeTail(tailId), error("TAIL_CLOSE_REFUSED"));
    assert.deepEqual(methods(calls).filter((method) => method !== "GET"), ["POST"]);
  }
});

test("requires the exact authenticated Tail DELETE acknowledgement and refuses ambiguous responses", async () => {
  for (const response of [
    ok({ id: tailId }),
    Response.json({ success: true }, { status: 201 }),
    new Response(null, { status: 204 }),
    Response.json({ success: false, errors: [] }),
    Response.json({ success: true, errors: null }),
    Response.json({ success: true, errors: [{ message: privateCanary }] }),
    () => { throw new Error(privateCanary); },
  ]) {
    const replies = readbacks();
    for (const [key, next] of readbacks()) replies.get(key).push(...next);
    replies.set("tails", [ok(tail)]);
    replies.set(`tails/${tailId}`, [response]);
    const { worker, calls } = setup(replies);
    await worker.startTail(expectedWorker);
    await assert.rejects(worker.closeTail(tailId), error("TAIL_CLOSE_UNCONFIRMED"));
    await assert.rejects(worker.closeTail(tailId), error("TAIL_CLOSE_ALREADY_ATTEMPTED"));
    assert.deepEqual(methods(calls).filter((method) => method !== "GET"), ["POST", "DELETE"]);
  }
});

function closedWorkerMetadata() {
  return {
    id: metadataWorkerId, name: workerName, deployed_on: null, logpush: false,
    subdomain: {
      enabled: false, previews_enabled: false,
      url: "https://stateful-validation-staging.test-account.workers.dev",
      preview_url_suffix: "-stateful-validation-staging.test-account.workers.dev",
    },
    references: { dispatch_namespace_outbounds: [], domains: [], durable_objects: [], queues: [], workers: [] },
    tail_consumers: [],
  };
}

const closedEmptyReceipt = {
  workerName, workerId: metadataWorkerId, deployed: false, workersDevEnabled: false,
  previewsEnabled: false, incomingReferenceCount: 0, tailConsumerCount: 0,
};

test("creates only closed Worker metadata after fresh exact absence, then verifies it independently by immutable ID", async () => {
  const absentInventory = ok([{ id: "e".repeat(32), name: "synthetic-existing-worker" }], {
    errors: null,
    result_info: { page: 1, count: 1, total_count: 1, per_page: 100 },
  });
  const replies = new Map([
    ["workers-list", [absentInventory]],
    ["workers", [ok(closedWorkerMetadata(), { errors: null })]],
    [`workers/${metadataWorkerId}`, [ok(closedWorkerMetadata(), { errors: null })]],
  ]);
  const { worker, calls } = setup(replies);
  assert.deepEqual(await worker.createClosedWorker(), { workerId: metadataWorkerId });
  assert.deepEqual(await worker.requireClosedEmptyWorker(metadataWorkerId), closedEmptyReceipt);
  assert.deepEqual(calls.map(({ method, url, body }) => ({ method, url, body })), [
    { method: "GET", url: workersListUrl, body: undefined },
    {
      method: "POST", url: workersUrl,
      body: { name: workerName, subdomain: { enabled: false, previews_enabled: false } },
    },
    { method: "GET", url: `${workersUrl}/${metadataWorkerId}`, body: undefined },
  ]);
  await assert.rejects(worker.createClosedWorker(), error("BOOTSTRAP_ALREADY_ATTEMPTED"));
});

test("refuses a bootstrap write when absence fails and never retries ambiguous Worker creation", async () => {
  const existing = setup(new Map([
    ["scripts", [ok([])]],
    ["workers-list", [workersPage([closedWorkerMetadata()])]],
    ["workers", [ok(closedWorkerMetadata())]],
  ]));
  await assert.rejects(existing.worker.createClosedWorker(), error("ABSENCE_UNCONFIRMED"));
  assert.deepEqual(methods(existing.calls), ["GET"]);

  for (const response of [
    () => { throw new Error(privateCanary); },
    ok({ ...closedWorkerMetadata(), id: null }, { errors: null }),
    ok({ ...closedWorkerMetadata(), subdomain: { enabled: true, previews_enabled: false } }, { errors: null }),
    ok({ ...closedWorkerMetadata(), deployed_on: undefined }, { errors: null }),
  ]) {
    const { worker, calls } = setup(new Map([["workers-list", [workersPage([])]], ["workers", [response]]]));
    await assert.rejects(worker.createClosedWorker(), error("BOOTSTRAP_UNCONFIRMED"));
    await assert.rejects(worker.createClosedWorker(), error("BOOTSTRAP_ALREADY_ATTEMPTED"));
    assert.deepEqual(methods(calls), ["GET", "POST"]);
  }
});

test("reconciles a known closed-empty Worker using only its recorded immutable provider ID", async () => {
  const { worker, calls } = setup(new Map([[`workers/${metadataWorkerId}`, [ok(closedWorkerMetadata())]]]));
  await assert.rejects(worker.requireClosedEmptyWorker(workerName), error("BOOTSTRAP_UNCONFIRMED"));
  assert.deepEqual(calls, []);
  assert.deepEqual(await worker.requireClosedEmptyWorker(metadataWorkerId), closedEmptyReceipt);
  assert.deepEqual(methods(calls), ["GET"]);
});

test("refuses Worker recovery on wrong identity, published state, an open URL or incomplete incoming references", async () => {
  for (const contradict of [
    result => { result.id = "a".repeat(32); },
    result => { result.name = "unrelated-worker"; },
    result => { result.deployed_on = "2026-12-07T19:58:00Z"; },
    result => { result.subdomain.previews_enabled = true; },
    result => { delete result.subdomain.enabled; },
    result => { delete result.references.workers; },
    result => { result.references.extra = []; },
    result => { result.references.queues.push({ queue_id: "a".repeat(32) }); },
    result => { result.references.domains.push({ hostname: "unrelated.invalid" }); },
    result => { result.references.durable_objects.push({ worker_name: privateCanary }); },
    result => { result.references.dispatch_namespace_outbounds.push({ namespace_id: privateCanary }); },
    result => { result.tail_consumers.push({ name: privateCanary }); },
  ]) {
    const result = closedWorkerMetadata();
    contradict(result);
    const { worker, calls } = setup(new Map([[`workers/${metadataWorkerId}`, [ok(result, { errors: null })]]]));
    await assert.rejects(worker.requireClosedEmptyWorker(metadataWorkerId), error("BOOTSTRAP_UNCONFIRMED"));
    assert.deepEqual(methods(calls), ["GET"]);
  }
});

test("refuses Tail deletion if the Worker changed after the known Tail was created", async () => {
  const replies = readbacks();
  replies.get("deployments").push(current(inertVersionId, inertDeploymentId));
  replies.set("tails", [ok(tail)]);
  const { worker, calls } = setup(replies);
  await worker.startTail(expectedWorker);
  await assert.rejects(worker.closeTail(tailId), error("TAIL_CLOSE_REFUSED"));
  assert.deepEqual(methods(calls).filter((method) => method !== "GET"), ["POST"]);
});

test("redacts clock failures but permits cleanup of the positively identified Tail session", async () => {
  for (const readClock of [() => { throw new Error(privateCanary); }, () => NaN, () => Date.parse(tail.expires_at) + 1]) {
    const replies = readbacks();
    for (const [key, next] of readbacks()) replies.get(key).push(...next);
    replies.set("tails", [ok(tail)]);
    replies.set(`tails/${tailId}`, [ok(undefined)]);
    const { worker, calls } = setup(replies, { now: readClock });
    await assert.rejects(worker.startTail(expectedWorker), error("TAIL_START_UNCONFIRMED"));
    await assert.rejects(worker.closeTail(otherTailId), error("TAIL_CLOSE_REFUSED"));
    assert.deepEqual(await worker.closeTail(), { tailClosed: true });
    assert.deepEqual(methods(calls).filter((method) => method !== "GET"), ["POST", "DELETE"]);
    assert.equal(calls.at(-1).url, `${scriptUrl}/tails/${tailId}`);
  }
});

test("refuses immutable Worker mismatches and unexpected incoming reference shapes", async () => {
  for (const contradict of [
    metadata => { metadata.id = "a".repeat(32); },
    metadata => { metadata.name = "unrelated-worker"; },
    metadata => { metadata.deployed_on = null; },
    metadata => { metadata.subdomain.enabled = true; },
    metadata => { delete metadata.subdomain.previews_enabled; },
    metadata => { metadata.references.domains.push({ hostname: "unexpected.invalid" }); },
    metadata => { metadata.references.workers.push({ name: "unexpected-service" }); },
    metadata => { metadata.references.dispatch_namespace_outbounds.push({ worker_name: "unexpected-dispatch" }); },
    metadata => { metadata.references.durable_objects.push({ worker_name: "unexpected-object" }); },
    metadata => { delete metadata.references.workers; },
    metadata => { metadata.references.queues = []; },
    metadata => { metadata.references.queues.push(metadata.references.queues[0]); },
    metadata => { metadata.references.queues[0].queue_id = "a".repeat(32); },
    metadata => { metadata.references.queues[0].queue_name = "stateful-validation-jobs-staging-dead"; },
    metadata => { metadata.references.queues[0].queue_consumer_id = "unknown"; },
    metadata => { metadata.references.queues[0].route = "unexpected"; },
  ]) {
    const metadata = deployedWorkerMetadata();
    contradict(metadata);
    const replies = readbacks();
    replies.set(metadataPath, [ok(metadata)]);
    const { worker, calls } = setup(replies);
    await assert.rejects(worker.readActiveWorker(metadataWorkerId, versionId, deploymentId), error("WORKER_UNCONFIRMED"));
    assert.equal(calls.at(-1).url, `${workersUrl}/${metadataWorkerId}`);
    assert.ok(calls.every(({ method }) => method === "GET"));
  }
});

test("requires the same active version and bindings with the incoming Queue consumer removed before parking", async () => {
  const detached = setup(readbacks({ phase: "detached" }));
  assert.deepEqual(await detached.worker.readDetachedWorker(expectedWorker), expectedDetachedWorker);

  const stillActive = setup(readbacks());
  await assert.rejects(stillActive.worker.readDetachedWorker(expectedWorker), error("WORKER_UNCONFIRMED"));
  const alreadyReplaced = setup(readbacks({ id: inertDeploymentId, phase: "detached" }));
  await assert.rejects(alreadyReplaced.worker.readDetachedWorker(expectedWorker), error("WORKER_UNCONFIRMED"));
  const wrongBindings = setup(readbacks({ phase: "inert" }));
  await assert.rejects(wrongBindings.worker.readDetachedWorker(expectedWorker), error("WORKER_UNCONFIRMED"));
});

test("refuses a Tail start or delete when the incoming consumer ID changed on the same active deployment", async () => {
  const replacementConsumer = deployedWorkerMetadata();
  replacementConsumer.references.queues[0].queue_consumer_id = "a".repeat(32);
  const startReplies = readbacks();
  startReplies.set(metadataPath, [ok(replacementConsumer)]);
  const starting = setup(startReplies);
  await assert.rejects(starting.worker.startTail(expectedWorker), error("TAIL_START_REFUSED"));
  assert.ok(starting.calls.every(({ method }) => method === "GET"));

  const closeReplies = readbacks();
  for (const [key, next] of readbacks()) closeReplies.get(key).push(...next);
  closeReplies.get(metadataPath)[1] = ok(replacementConsumer);
  closeReplies.set("tails", [ok(tail)]);
  const closing = setup(closeReplies);
  await closing.worker.startTail(expectedWorker);
  await assert.rejects(closing.worker.closeTail(tailId), error("TAIL_CLOSE_REFUSED"));
  assert.deepEqual(methods(closing.calls).filter((method) => method !== "GET"), ["POST"]);
});
