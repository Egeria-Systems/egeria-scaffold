import assert from "node:assert/strict";
import test from "node:test";
import { createQueueStagingProvider } from "../../scripts/background-job-delivery-staging-provider.mjs";

const accountId = "1".repeat(32);
const primaryQueueId = "2".repeat(32);
const deadLetterQueueId = "3".repeat(32);
const consumerId = "4".repeat(32);
const approvedWorker = "stateful-validation-staging";
const primaryName = "stateful-validation-jobs-staging";
const deadLetterName = "stateful-validation-jobs-staging-dead";
const token = "synthetic-queue-token";
const seedOperationId = "00000000-0000-4000-8000-000000000121";
const observing = new AbortController().signal;
const seedDeadline = Date.now() + 60_000;
const seed = {
  version: 1, environment: "staging", operationId: seedOperationId,
  jobType: "native-queue-staging-parent", jobVersion: 1, payload: { probe: "native-queue-staging" },
};
const followUp = { ...seed, operationId: "92486fe4-8bf0-805f-8d70-d31c1654582d", jobType: "native-queue-staging-follow-up" };
const privateCanary = "synthetic-marker-that-must-stay-in-the-provider";
const primaryUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/queues/${primaryQueueId}`;
const deadLetterUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/queues/${deadLetterQueueId}`;

function json(payload, status = 200) {
  return Response.json(payload, { status });
}

function ok(result) {
  return json({ success: true, errors: [], result, messages: [privateCanary] });
}

function queues(deployed = false) {
  const producers = deployed ? [{ script: approvedWorker, type: "worker" }] : [];
  const result = {
    producers,
    producers_total_count: producers.length,
  };
  const settings = { message_retention_period: 86400, delivery_delay: 0, delivery_paused: false };
  const consumers = deployed ? [{
    consumer_id: consumerId, script_name: approvedWorker, type: "worker", queue_name: primaryName,
    dead_letter_queue: deadLetterName,
    settings: { batch_size: 10, max_wait_time_ms: 5000, max_retries: 3, retry_delay: 5 },
  }] : [];
  return [
    { ...result, settings: { ...settings }, queue_id: deadLetterQueueId, queue_name: deadLetterName, consumers: [], consumers_total_count: 0 },
    { ...result, settings: { ...settings }, queue_id: primaryQueueId, queue_name: primaryName, consumers, consumers_total_count: consumers.length },
  ];
}

function message(body = followUp, id = "opaque-id", ref = "opaque-ref") {
  return { id, ref, body: JSON.stringify(body), metadata: { "CF-Content-Type": "json", privateCanary } };
}

function mockProvider(replies, overrides = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, ...options, body: options.body === undefined ? undefined : JSON.parse(options.body) });
    const reply = replies.shift();
    assert.ok(reply, "unexpected Queue request");
    return typeof reply === "function" ? reply(options) : reply;
  };
  const provider = createQueueStagingProvider({ accountId, primaryQueueId, deadLetterQueueId, token, fetch, ...overrides });
  return { provider, calls };
}

function routes(calls) {
  return calls.map(({ method, url }) => [method, url]);
}

function error(reason) {
  const code = `QUEUE_STAGING_PROVIDER_${reason}`;
  return { name: "Error", code, message: code };
}

test("requires well-formed distinct reviewed IDs, token and explicit injected transport", () => {
  for (const invalid of [
    { accountId: [accountId] },
    { accountId: `${accountId}/workers` },
    { primaryQueueId: deadLetterQueueId },
    { deadLetterQueueId: `${deadLetterQueueId}?x=y` },
    { token: "synthetic\r\nheader" },
    { fetch: undefined },
  ]) assert.throws(() => mockProvider([], invalid), error("INPUT_INVALID"));
});

test("reads only the named Queue pair with a bearer token, redirect refusal and a request abort signal", async () => {
  const { provider, calls } = mockProvider([...queues(), ...queues(true)].map(ok));
  const inactive = await provider.readInactiveTopology();
  const deployed = await provider.readDeployedTopology();
  assert.deepEqual(inactive, {
    primary: { id: primaryQueueId, name: primaryName, retentionSeconds: 86400, producerCount: 0, consumerCount: 0 },
    deadLetter: { id: deadLetterQueueId, name: deadLetterName, retentionSeconds: 86400, producerCount: 0, consumerCount: 0 },
  });
  assert.deepEqual(deployed.primary.consumer, { id: consumerId, workerName: approvedWorker, deadLetterQueueName: deadLetterName });
  assert.deepEqual(routes(calls), [
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["GET", deadLetterUrl], ["GET", primaryUrl],
  ]);
  for (const call of calls) {
    assert.equal(new Headers(call.headers).get("authorization"), `Bearer ${token}`);
    assert.equal(call.redirect, "error");
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.body, undefined);
  }
});

test("refuses missing pause and delay evidence for either inactive Queue before staging", async () => {
  for (const position of [0, 1]) {
    for (const field of ["delivery_delay", "delivery_paused"]) {
      const pair = queues();
      delete pair[position].settings[field];
      assert.equal(Object.hasOwn(pair[1 - position].settings, field), true);
      const { provider, calls } = mockProvider(pair.map(ok));

      await assert.rejects(provider.readInactiveTopology(), error("TOPOLOGY_UNCONFIRMED"));
      assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
    }
  }
});

test("redacts transport and response failures and caps streamed JSON without trusting Content-Length", async () => {
  let wasCancelled = false;
  const oversize = new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(40_000)); },
    cancel() { wasCancelled = true; },
  }), { headers: { "Content-Type": "application/json", "Content-Length": "12" } });
  const reportedRedirect = ok(queues()[0]);
  Object.defineProperty(reportedRedirect, "redirected", { value: true });
  for (const invalid of [
    () => { throw new Error(privateCanary); },
    new Response(privateCanary, { status: 302, headers: { location: "https://other.invalid/" } }),
    reportedRedirect,
    json({ success: true, result: queues()[0] }, 206),
    json({ success: true, errors: [{ message: privateCanary }], result: queues()[0] }),
    new Response(privateCanary, { headers: { "Content-Type": "application/json" } }),
    new Response(JSON.stringify({ success: true, result: queues()[0] })),
    new Response(JSON.stringify({ success: true, result: queues()[0] }), {
      headers: { "Content-Type": "application/json", "Content-Length": "1000000" },
    }),
    oversize,
  ]) {
    const { provider, calls } = mockProvider([invalid]);
    await assert.rejects(provider.readInactiveTopology(), error("TOPOLOGY_UNCONFIRMED"));
    assert.equal(calls.length, 1);
  }
  assert.equal(wasCancelled, true);
});

test("rejects a Queue response when its request aborts before the response body is verified", async (t) => {
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => controller.signal);
  const [deadLetter, primary] = queues();
  const { provider, calls } = mockProvider([
    () => {
      controller.abort(new Error(privateCanary));
      return ok(deadLetter);
    },
    ok(primary),
  ]);
  await assert.rejects(provider.readInactiveTopology(), error("TOPOLOGY_UNCONFIRMED"));
  assert.deepEqual(timeout.mock.calls.map(({ arguments: args }) => args), [[10_000]]);
  assert.deepEqual(routes(calls), [["GET", deadLetterUrl]]);
});

test("peeks only without leasing and returns counts or the single exact synthetic dead-letter body", async () => {
  const { provider, calls } = mockProvider([
    ok({ messages: [] }), ok({ messages: [message()] }),
    ok({ messages: [] }), ok({ messages: [message()] }),
  ]);
  assert.deepEqual(await provider.peekQueueActivity(), { primaryObservedCount: 0, deadLetterObservedCount: 1 });
  assert.deepEqual(await provider.peekDeadLetterProof(seedOperationId), { observedCount: 0, deadLetterBody: null });
  assert.deepEqual(await provider.peekDeadLetterProof(seedOperationId), { observedCount: 1, deadLetterBody: followUp });
  assert.deepEqual(routes(calls), [
    ["POST", `${primaryUrl}/messages/peek`], ["POST", `${deadLetterUrl}/messages/peek`],
    ["POST", `${deadLetterUrl}/messages/peek`], ["POST", `${deadLetterUrl}/messages/peek`],
  ]);
  for (const call of calls) assert.deepEqual(call.body, { batch_size: 4 });
});

test("cancels the observing dead-letter peek with the same Tail deadline", async () => {
  const observation = new AbortController();
  const { provider, calls } = mockProvider([
    () => { observation.abort(); return ok({ messages: [message()] }); },
  ]);
  await assert.rejects(provider.peekDeadLetterProof(seedOperationId, observation.signal), error("PEEK_UNCONFIRMED"));
  assert.deepEqual(routes(calls), [["POST", `${deadLetterUrl}/messages/peek`]]);
  assert.equal(calls[0].signal.aborted, true);
});

test("refuses an unsupported peek or ambiguous dead-letter candidate instead of treating it as empty", async () => {
  for (const badReply of [
    json({ success: false, errors: [{ message: privateCanary }] }, 404),
    ok(null),
    ok({}),
    ok({ messages: null }),
    ok({ messages: [], lease_duration: 5000 }),
    ok({ messages: [{ ...message(), lease_id: "unexpected" }] }),
    ok({ messages: [{ ...message(), body: followUp }] }),
    ok({ messages: [{ ...message(), body: "x".repeat(9000) }] }),
    ok({ messages: [{ ...message(), body: privateCanary }] }),
    ok({ messages: [{ ...message(), metadata: { "CF-Content-Type": "text" } }] }),
    ok({ messages: [message({ ...followUp, payload: { probe: privateCanary } })] }),
    ok({ messages: [message(), message(followUp, "other-id", "other-ref")] }),
    ok({ messages: Array.from({ length: 5 }, (_, index) => message(followUp, `id-${index}`, `ref-${index}`)) }),
  ]) {
    const { provider, calls } = mockProvider([badReply]);
    await assert.rejects(provider.peekDeadLetterProof(seedOperationId), error("PEEK_UNCONFIRMED"));
    assert.deepEqual(routes(calls), [["POST", `${deadLetterUrl}/messages/peek`]]);
  }
  const { provider, calls } = mockProvider([]);
  await assert.rejects(provider.peekDeadLetterProof("not-the-seed"), error("PEEK_UNCONFIRMED"));
  assert.deepEqual(calls, []);
});

test("sends one exact JSON seed after a fresh deployed check of the approved primary consumer", async () => {
  const { provider, calls } = mockProvider([...queues(true).map(ok), ok({ metadata: { privateCanary } })]);
  assert.deepEqual(await provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), { accepted: true });
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), error("SEED_ALREADY_ATTEMPTED"));
  assert.deepEqual(routes(calls), [
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["POST", `${primaryUrl}/messages`],
  ]);
  assert.deepEqual(calls[2].body, { body: seed, content_type: "json" });
});

test("refuses the one seed when the Tail closes during the final topology read", async () => {
  const [deadLetter, primary] = queues(true);
  const tail = new AbortController();
  const { provider, calls } = mockProvider([
    ok(deadLetter),
    () => { tail.abort(); return ok(primary); },
    ok({ metadata: {} }),
  ]);
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, tail.signal, seedDeadline), error("SEED_REFUSED"));
  assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
});

test("refuses a seed when the absolute deadline passes during the topology read before the abort timer fires", async (context) => {
  const [deadLetter, primary] = queues(true);
  let wallTime = Date.now();
  const expiresAt = wallTime + 500;
  context.mock.method(Date, "now", () => wallTime);
  const { provider, calls } = mockProvider([
    ok(deadLetter),
    () => { wallTime = expiresAt; return ok(primary); },
    ok({ metadata: {} }),
  ]);
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, observing, expiresAt), error("SEED_REFUSED"));
  assert.equal(observing.aborted, false);
  assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
});

test("keeps a seed unconfirmed when observation aborts after the POST starts", async () => {
  const tail = new AbortController();
  const { provider, calls } = mockProvider([
    ...queues(true).map(ok),
    () => { tail.abort(); return ok({ metadata: {} }); },
  ]);
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, tail.signal, seedDeadline), error("SEED_UNCONFIRMED"));
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), error("SEED_ALREADY_ATTEMPTED"));
  assert.deepEqual(routes(calls), [
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["POST", `${primaryUrl}/messages`],
  ]);
  assert.equal(calls[2].signal.aborted, true);
});

test("burns the seed before network, refuses a concurrent attempt and never retries an ambiguous push", async () => {
  let releasePreflight;
  const pendingPreflight = new Promise((resolve) => { releasePreflight = resolve; });
  const [deadLetter, primary] = queues(true);
  const { provider, calls } = mockProvider([
    () => pendingPreflight, ok(primary), () => { throw new Error(privateCanary); },
    ok(deadLetter), ok(primary), json({ success: true }),
  ]);
  const first = provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline);
  await assert.rejects(provider.removePrimaryConsumer(consumerId), error("CONSUMER_REFUSED"));
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), error("SEED_ALREADY_ATTEMPTED"));
  assert.deepEqual(routes(calls), [["GET", deadLetterUrl]]);
  releasePreflight(ok(deadLetter));
  await assert.rejects(first, error("SEED_UNCONFIRMED"));
  assert.deepEqual(await provider.removePrimaryConsumer(consumerId), { removalAccepted: true });
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), error("SEED_ALREADY_ATTEMPTED"));
  assert.deepEqual(routes(calls), [
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["POST", `${primaryUrl}/messages`],
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["DELETE", `${primaryUrl}/consumers/${consumerId}`],
  ]);
});

test("refuses seed or cleanup writes when fresh topology differs from the approved primary consumer", async () => {
  const replacementConsumerId = "5".repeat(32);
  const configured = mockProvider([...queues(true).map(ok), ...queues(true).map(ok)]);
  await assert.rejects(configured.provider.sendSeed(seedOperationId, replacementConsumerId, observing, seedDeadline), error("SEED_REFUSED"));
  await assert.rejects(configured.provider.removePrimaryConsumer(replacementConsumerId), error("CONSUMER_REFUSED"));
  assert.deepEqual(routes(configured.calls), [
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["GET", deadLetterUrl], ["GET", primaryUrl],
  ]);
});

test("performs one exact consumer DELETE after fresh topology and reports only provider acknowledgement", async () => {
  const { provider, calls } = mockProvider([...queues(true).map(ok), json({ success: true, messages: [privateCanary] })]);
  assert.deepEqual(await provider.removePrimaryConsumer(consumerId), { removalAccepted: true });
  await assert.rejects(provider.removePrimaryConsumer(consumerId), error("CONSUMER_REMOVAL_ALREADY_ATTEMPTED"));
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), error("SEED_REFUSED"));
  assert.deepEqual(routes(calls), [
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["DELETE", `${primaryUrl}/consumers/${consumerId}`],
  ]);
  assert.equal(calls[2].body, undefined);
});

test("never retries or accepts ambiguous consumer removal", async () => {
  const { provider, calls } = mockProvider([...queues(true).map(ok), json({ success: true, result: { unexpected: privateCanary } })]);
  await assert.rejects(provider.removePrimaryConsumer(consumerId), error("CONSUMER_REMOVAL_UNCONFIRMED"));
  await assert.rejects(provider.removePrimaryConsumer(consumerId), error("CONSUMER_REMOVAL_ALREADY_ATTEMPTED"));
  assert.equal(calls.filter((call) => call.method === "DELETE").length, 1);
});
