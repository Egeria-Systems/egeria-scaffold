import assert from "node:assert/strict";
import test from "node:test";
import { createQueueStagingProvider } from "../../scripts/background-job-delivery-staging-provider.mjs";
import { runQueueStaging } from "../../scripts/background-job-delivery-staging-run.mjs";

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

function publishedTopology() {
  const pair = queues(true);
  const [consumer] = pair[1].consumers;
  consumer.script = consumer.script_name;
  delete consumer.script_name;
  const detail = { ...consumer, queue_id: primaryQueueId };
  delete consumer.queue_name;
  return { pair, detail };
}

const consumerUrl = primaryUrl + "/consumers/" + consumerId;

test("strictly rechecks the published legacy Consumer before Seed and removal without resuming", async () => {
  const { pair, detail } = publishedTopology();
  const verifiedReads = () => [...pair.map(ok), json({ success: true, errors: null, result: detail })];
  const { provider, calls } = mockProvider([
    ...verifiedReads(), ...verifiedReads(), ok(undefined), ...verifiedReads(), ok(undefined),
  ], { publishedContinuation: true });

  assert.equal((await provider.readDeployedTopology(consumerId)).primary.consumer.id, consumerId);
  assert.deepEqual(await provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), { accepted: true });
  assert.deepEqual(await provider.removePrimaryConsumer(consumerId), { removalAccepted: true });
  await assert.rejects(provider.checkResumeBaseline(), error("RESUME_REFUSED"));
  const reads = [["GET", deadLetterUrl], ["GET", primaryUrl], ["GET", consumerUrl]];
  assert.deepEqual(routes(calls), [...reads, ...reads, ["POST", primaryUrl + "/messages"], ...reads, ["DELETE", consumerUrl]]);
  assert.equal(calls[6].body.body.operationId, seedOperationId);
});

test("the final continuation check can refuse Seed after the native Consumer reread", async () => {
  const { pair, detail } = publishedTopology();
  const { provider, calls } = mockProvider([
    ...pair.map(ok), json({ success: true, errors: null, result: detail }),
  ], { publishedContinuation: true });
  let checked = false;
  await assert.rejects(provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline, async () => {
    assert.equal(calls.at(-1).url, consumerUrl);
    checked = true;
    throw new Error("main advanced after native Queue preflight");
  }), { message: "main advanced after native Queue preflight" });
  assert.equal(checked, true);
  assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl], ["GET", consumerUrl]]);
});

test("continuation refuses a discordant or ambiguous exact Consumer without sending a seed", async () => {
  const { pair, detail } = publishedTopology();
  for (const replacement of [
    { ...detail, consumer_id: "5".repeat(32) },
    { ...detail, script: "another-worker" },
    { ...detail, queue_id: deadLetterQueueId },
    { ...detail, queue_name: deadLetterName },
    { ...detail, settings: { ...detail.settings, retry_delay: 0 } },
    { ...detail, worker_id: "6".repeat(32) },
  ]) {
    const { provider, calls } = mockProvider([
      ...pair.map(ok), json({ success: true, errors: null, result: replacement }),
    ], { publishedContinuation: true });
    await assert.rejects(provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), error("SEED_REFUSED"));
    assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl], ["GET", consumerUrl]]);
  }
  const deniedLink = Response.json({ success: true, errors: null, result: detail }, { headers: { Link: "<https://other.invalid>" } });
  const { provider, calls } = mockProvider([...pair.map(ok), deniedLink], { publishedContinuation: true });
  await assert.rejects(provider.removePrimaryConsumer(consumerId), error("CONSUMER_REFUSED"));
  assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl], ["GET", consumerUrl]]);
});

test("a paused, multi-consumer or different embedded identity stops before the published Consumer lookup", async () => {
  for (const change of [
    (queue) => { queue.settings.delivery_paused = true; },
    (queue) => { queue.consumers.push(queue.consumers[0]); },
    (queue) => { queue.consumers[0].consumer_id = "a".repeat(32); },
    (queue) => { queue.consumers[0].script_name = approvedWorker; },
  ]) {
    const { pair } = publishedTopology();
    change(pair[1]);
    const { provider, calls } = mockProvider(pair.map(ok), { publishedContinuation: true });
    await assert.rejects(provider.readDeployedTopology(consumerId), error("TOPOLOGY_UNCONFIRMED"));
    assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
  }
  const { pair } = publishedTopology();
  const { provider, calls } = mockProvider(pair.map(ok));
  await assert.rejects(provider.readDeployedTopology(), error("TOPOLOGY_UNCONFIRMED"));
  assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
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

function resumeBaseline(pair = queues()) {
  return [...pair.map(ok), ok({ messages: [] }), ok({ messages: [] })];
}

function omitDeliveryPause(pair) {
  for (const queue of pair) delete queue.settings.delivery_paused;
  return pair;
}

test("the protected runner reaches Worker creation with the observed omitted pause fields after both recorded confirmations", async () => {
  const inactive = omitDeliveryPause(queues());
  const timeline = [];
  const record = async (name) => { timeline.push(name); };
  const { provider, calls } = mockProvider([
    ...resumeBaseline(inactive),
    () => { timeline.push("PATCH dead letter"); return ok(undefined); },
    () => { timeline.push("PATCH primary"); return ok(undefined); },
    ...inactive.map(ok),
  ]);
  const beforeCreation = new Error("synthetic stop before Worker creation");
  await assert.rejects(runQueueStaging({
    queue: provider, seedOperationId, inspectionOwner: "queue-owner", record,
    verifyBeforeDeploy: async () => { timeline.push("prepare"); },
    confirmCurrentMain: async () => { timeline.push("main"); },
    worker: {
      requireAbsentWorker: async () => { timeline.push("absent Worker"); },
      createClosedWorker: async () => { timeline.push("create Worker"); throw beforeCreation; },
    },
  }), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
  assert.deepEqual(timeline, [
    "prepare", "absent Worker", "dead-letter-resume-attempt", "main", "PATCH dead letter",
    "dead-letter-resume-confirmed", "primary-resume-attempt", "main", "PATCH primary", "primary-resume-confirmed",
    "main", "create Worker",
  ]);
  assert.deepEqual(routes(calls).slice(-2), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
});

test("admits omitted paused state on fresh topology guards only after both exact resume acknowledgements", async () => {
  const inactive = omitDeliveryPause(queues());
  const deployed = omitDeliveryPause(queues(true));
  const { provider, calls } = mockProvider([
    ...inactive.map(ok), ...resumeBaseline(inactive), ok(inactive[0]), ...inactive.map(ok), ok(undefined),
    ...inactive.map(ok), ...deployed.map(ok),
    ...deployed.map(ok), ok(undefined), ...deployed.map(ok), ok(undefined), ...inactive.map(ok),
  ]);

  await assert.rejects(provider.readInactiveTopology(), error("TOPOLOGY_UNCONFIRMED"));
  await assert.rejects(provider.resumeDelivery("deadLetter"), error("RESUME_REFUSED"));
  assert.deepEqual(await provider.checkResumeBaseline(), { primaryObservedCount: 0, deadLetterObservedCount: 0 });
  await assert.rejects(provider.resumeDelivery("primary"), error("RESUME_REFUSED"));
  const pendingDeadLetterResume = provider.resumeDelivery("deadLetter");
  await assert.rejects(provider.resumeDelivery("deadLetter"), error("RESUME_REFUSED"));
  await assert.rejects(provider.resumeDelivery("primary"), error("RESUME_REFUSED"));
  assert.deepEqual(await pendingDeadLetterResume, { resumeAccepted: true });
  await assert.rejects(provider.readInactiveTopology(), error("TOPOLOGY_UNCONFIRMED"));
  await assert.rejects(provider.resumeDelivery("deadLetter"), error("RESUME_REFUSED"));
  assert.deepEqual(await provider.resumeDelivery("primary"), { resumeAccepted: true });
  assert.equal((await provider.readInactiveTopology()).deadLetter.id, deadLetterQueueId);
  assert.equal((await provider.readDeployedTopology()).primary.consumer.id, consumerId);
  assert.deepEqual(await provider.sendSeed(seedOperationId, consumerId, observing, seedDeadline), { accepted: true });
  assert.deepEqual(await provider.removePrimaryConsumer(consumerId), { removalAccepted: true });
  const diagnostic = await provider.inspectInactiveTopology();
  assert.equal(diagnostic.matchesInactiveTopology, false);
  assert.equal(diagnostic.primary.fields.settings.deliveryPaused, "absent");
  assert.equal(diagnostic.deadLetter.fields.settings.deliveryPaused, "absent");
  await assert.rejects(provider.checkResumeBaseline(), error("RESUME_REFUSED"));
  await assert.rejects(provider.resumeDelivery("primary"), error("RESUME_REFUSED"));
  assert.deepEqual(routes(calls), [
    ["GET", deadLetterUrl], ["GET", primaryUrl],
    ["GET", deadLetterUrl], ["GET", primaryUrl],
    ["POST", `${primaryUrl}/messages/peek`], ["POST", `${deadLetterUrl}/messages/peek`],
    ["PATCH", deadLetterUrl], ["GET", deadLetterUrl], ["GET", primaryUrl], ["PATCH", primaryUrl],
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["GET", deadLetterUrl], ["GET", primaryUrl],
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["POST", `${primaryUrl}/messages`],
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["DELETE", `${primaryUrl}/consumers/${consumerId}`],
    ["GET", deadLetterUrl], ["GET", primaryUrl],
  ]);
  for (const [call, name] of [[calls[6], deadLetterName], [calls[9], primaryName]]) {
    assert.deepEqual(call.body, { queue_name: name, settings: { delivery_paused: false } });
    assert.equal(new Headers(call.headers).get("authorization"), `Bearer ${token}`);
    assert.equal(call.redirect, "error");
    assert.ok(call.signal instanceof AbortSignal);
  }
});

test("refuses a resume baseline with busy queues, wrong identity, nonzero delay, or explicit paused state", async () => {
  for (const change of [
    (queue) => { queue.queue_id = deadLetterQueueId; },
    (queue) => { queue.queue_name = deadLetterName; },
    (queue) => { queue.producers_total_count = 1; },
    (queue) => { queue.settings.message_retention_period = 172800; },
    (queue) => { queue.settings.delivery_delay = 5; },
    (queue) => { delete queue.settings.delivery_delay; },
    (queue) => { queue.settings.delivery_paused = true; },
    (queue) => { queue.settings.delivery_paused = null; },
    (queue) => { queue.settings.delivery_paused = "false"; },
  ]) {
    const pair = queues();
    change(pair[1]);
    const { provider, calls } = mockProvider(pair.map(ok));
    await assert.rejects(provider.checkResumeBaseline(), error("TOPOLOGY_UNCONFIRMED"));
    await assert.rejects(provider.resumeDelivery("deadLetter"), error("RESUME_REFUSED"));
    assert.deepEqual(routes(calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
  }
  for (const nonemptyLane of ["primary", "deadLetter"]) {
    const { provider, calls } = mockProvider([
      ...queues().map(ok),
      ok({ messages: nonemptyLane === "primary" ? [message()] : [] }),
      ok({ messages: nonemptyLane === "deadLetter" ? [message()] : [] }),
    ]);
    assert.deepEqual(await provider.checkResumeBaseline(), {
      primaryObservedCount: Number(nonemptyLane === "primary"),
      deadLetterObservedCount: Number(nonemptyLane === "deadLetter"),
    });
    await assert.rejects(provider.resumeDelivery("deadLetter"), error("RESUME_REFUSED"));
    assert.deepEqual(routes(calls), [
      ["GET", deadLetterUrl], ["GET", primaryUrl],
      ["POST", `${primaryUrl}/messages/peek`], ["POST", `${deadLetterUrl}/messages/peek`],
    ]);
  }
});

test("withholds resume admission after an ambiguous or contradictory provider acknowledgement", async () => {
  const invalidAck = [
    () => { throw new Error(privateCanary); },
    () => json({ success: true }, 206),
    () => json({ success: false }),
    () => json({ success: true, errors: [privateCanary] }),
    () => ok(null),
    () => ok([]),
    () => ok({ queue_id: "5".repeat(32) }),
    () => ok({ queue_name: "wrong-queue" }),
    () => ok({ consumers_total_count: 1 }),
    () => ok({ producers: {} }),
    () => ok({ modified_on: 1 }),
    () => ok({ jurisdiction: "unknown" }),
    () => ok({ settings: null }),
    () => ok({ settings: { delivery_paused: true } }),
    () => ok({ settings: { delivery_paused: "false" } }),
    () => ok({ settings: { delivery_delay: 5 } }),
    () => ok({ settings: { message_retention_period: "86400" } }),
  ];
  for (const lane of ["deadLetter", "primary"]) {
    for (const invalid of invalidAck) {
      const inactive = omitDeliveryPause(queues());
      const { provider, calls } = mockProvider([
        ...resumeBaseline(inactive), ...(lane === "primary" ? [ok(undefined)] : []), invalid, ...inactive.map(ok),
      ]);
      await provider.checkResumeBaseline();
      if (lane === "primary") await provider.resumeDelivery("deadLetter");
      await assert.rejects(provider.resumeDelivery(lane), error("RESUME_UNCONFIRMED"));
      await assert.rejects(provider.resumeDelivery(lane), error("RESUME_REFUSED"));
      await assert.rejects(provider.resumeDelivery("primary"), error("RESUME_REFUSED"));
      await assert.rejects(provider.checkResumeBaseline(), error("RESUME_REFUSED"));
      await assert.rejects(provider.readInactiveTopology(), error("TOPOLOGY_UNCONFIRMED"));
      assert.deepEqual(routes(calls).filter(([method]) => method === "PATCH"), lane === "deadLetter"
        ? [["PATCH", deadLetterUrl]]
        : [["PATCH", deadLetterUrl], ["PATCH", primaryUrl]]);
    }
  }
});

test("rejects explicit paused or malformed settings on all fresh guards after both acknowledgements", async () => {
  const [pausedDeadLetter, inactivePrimary] = queues();
  pausedDeadLetter.settings.delivery_paused = true;
  const [deployedDeadLetter, malformedPrimary] = queues(true);
  malformedPrimary.settings.delivery_paused = "false";
  const { provider, calls } = mockProvider([
    ...resumeBaseline(), ok(undefined), ok(undefined),
    ok(pausedDeadLetter), ok(inactivePrimary), ok(deployedDeadLetter), ok(malformedPrimary),
  ]);
  await provider.checkResumeBaseline();
  await provider.resumeDelivery("deadLetter");
  await provider.resumeDelivery("primary");
  await assert.rejects(provider.readInactiveTopology(), error("TOPOLOGY_UNCONFIRMED"));
  await assert.rejects(provider.readDeployedTopology(), error("TOPOLOGY_UNCONFIRMED"));
  assert.deepEqual(routes(calls).slice(-4), [
    ["GET", deadLetterUrl], ["GET", primaryUrl], ["GET", deadLetterUrl], ["GET", primaryUrl],
  ]);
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

test("reports expected and absent inactive Queue fields without provider values", async () => {
  const inactive = queues();
  delete inactive[0].producers;
  const configured = mockProvider(inactive.map(ok));
  const accepted = await configured.provider.inspectInactiveTopology();
  const expectedSettings = { shape: "known", retention: "expected", deliveryDelay: "expected", deliveryPaused: "expected" };
  const expectedFields = {
    result: "object", id: "expected", name: "expected", producerCount: "expected", consumerCount: "expected",
    producers: "expected", consumers: "expected", settings: expectedSettings,
  };
  assert.deepEqual(accepted, {
    schemaVersion: 1,
    matchesInactiveTopology: true,
    deadLetter: { outcome: "received", status: 200, fields: { ...expectedFields, producers: "absent" } },
    primary: { outcome: "received", status: 200, fields: expectedFields },
  });
  assert.deepEqual(routes(configured.calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
  assert.ok(configured.calls.every(call => call.redirect === "error" && call.body === undefined));

  const different = queues();
  different[0].settings = { delivery_delay: 7, delivery_paused: null, [privateCanary]: privateCanary };
  different[0].queue_id = privateCanary;
  different[0].producers = [{ script: privateCanary }];
  delete different[0].consumers_total_count;
  different[1].queue_name = privateCanary;
  different[1].consumers = privateCanary;
  const refused = mockProvider(different.map(ok));
  const observed = await refused.provider.inspectInactiveTopology();
  assert.equal(observed.matchesInactiveTopology, false);
  assert.deepEqual(observed.deadLetter.fields, {
    ...expectedFields, id: "different", producers: "different", consumerCount: "absent",
    settings: { shape: "extra-fields", retention: "absent", deliveryDelay: "different", deliveryPaused: "different" },
  });
  assert.deepEqual(observed.primary.fields, { ...expectedFields, name: "different", consumers: "different" });
  assert.ok(!JSON.stringify(observed).includes(privateCanary));
  assert.deepEqual(routes(refused.calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
  await assert.rejects(mockProvider(different.map(ok)).provider.readInactiveTopology(), error("TOPOLOGY_UNCONFIRMED"));
});

test("distinguishes blocked Queue reads and never attempts the second lane after a failed first request", async () => {
  const cases = [
    [() => { throw new Error(privateCanary); }, { outcome: "transport-unconfirmed" }],
    [() => json({ errors: [privateCanary] }, 403), { outcome: "response-refused", status: 403 }],
    [() => new Response(privateCanary, { headers: { "Content-Type": "application/json" } }),
      { outcome: "response-refused", status: 200 }],
    [() => new Response(JSON.stringify({ token: privateCanary }), { headers: {
      "Content-Type": "application/json", "Content-Length": "65537",
    } }), { outcome: "response-refused", status: 200 }],
    [() => json({ success: true, errors: [privateCanary], result: queues()[0] }), { outcome: "envelope-refused", status: 200 }],
  ];
  for (const [reply, deadLetter] of cases) {
    const configured = mockProvider([reply]);
    assert.deepEqual(await configured.provider.inspectInactiveTopology(), {
      schemaVersion: 1, matchesInactiveTopology: false, deadLetter, primary: { outcome: "not-attempted" },
    });
    assert.deepEqual(routes(configured.calls), [["GET", deadLetterUrl]]);
  }
  const partial = mockProvider([ok(queues()[0]), json({ success: true })]);
  const report = await partial.provider.inspectInactiveTopology();
  assert.equal(report.matchesInactiveTopology, false);
  assert.equal(report.deadLetter.outcome, "received");
  assert.deepEqual(report.primary, { outcome: "received", status: 200, fields: { result: "absent" } });
  assert.deepEqual(routes(partial.calls), [["GET", deadLetterUrl], ["GET", primaryUrl]]);
});

test("runs the protected Queue diagnostics shell without forwarding credentials or provider response data", async () => {
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const root = new URL("../../", import.meta.url);
  const { parse } = createRequire(new URL("packages/builder-core/package.json", root))("yaml");
  const workflow = parse(readFileSync(new URL(".github/workflows/background-job-delivery-topology.yml", root), "utf8"));
  const onlyDispatch = { workflow_dispatch: { inputs: {
    expected_revision: { description: "Exact reviewed main revision approved for Queue topology diagnosis", required: true, type: "string" },
    published_worker_sha256: { description: "Fingerprint of the Worker in the retained publication record", required: false, type: "string" },
    published_version_sha256: { description: "Fingerprint of the version in the retained publication record", required: false, type: "string" },
  } } };
  assert.deepEqual(workflow.on, onlyDispatch);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.concurrency, { group: "stateful-validation", "cancel-in-progress": false, queue: "max" });
  assert.deepEqual(Object.keys(workflow.jobs), ["inspect-topology"]);
  const job = workflow.jobs["inspect-topology"];
  assert.equal(job.if, "github.repository == 'Egeria-Systems/egeria-scaffold' && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && github.run_attempt == '1'");
  assert.deepEqual(job.environment, { name: "stateful-validation" });
  assert.equal(job["runs-on"], "ubuntu-24.04");
  assert.equal(job["timeout-minutes"], 5);
  const freshMain = job.steps.at(-2);
  const diagnostic = job.steps.at(-1);
  assert.equal(job.steps[0].with["persist-credentials"], false);
  assert.equal(job.steps[1].with.install, false);
  assert.equal(job.steps[1].with.runtime, "node@22.23.2");
  assert.equal(job.steps[1].with.version, "11.28.1");
  assert.equal(freshMain.env, undefined);
  assert.equal(freshMain.if, undefined, "the freshness step must run after successful preparation");
  assert.equal(freshMain["continue-on-error"], undefined, "a freshness refusal must stop the job");
  assert.equal(freshMain.shell ?? job.defaults?.run?.shell, "bash", "the freshness step requires Bash error propagation");
  assert.doesNotMatch(JSON.stringify({ ...workflow, jobs: { "inspect-topology": { ...job, steps: job.steps.slice(0, -1) } } }), /secrets\./u);
  assert.deepEqual(diagnostic.env, {
    CLOUDFLARE_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
    CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_QUEUE_STAGING_API_TOKEN }}",
    QUEUE_STAGING_PRIMARY_ID: "${{ vars.QUEUE_STAGING_PRIMARY_ID }}",
    QUEUE_STAGING_DEAD_LETTER_ID: "${{ vars.QUEUE_STAGING_DEAD_LETTER_ID }}",
    QUEUE_PUBLISHED_WORKER_SHA256: "${{ inputs.published_worker_sha256 }}",
    QUEUE_PUBLISHED_VERSION_SHA256: "${{ inputs.published_version_sha256 }}",
  });
  assert.equal(diagnostic.if, undefined);
  assert.equal(job["continue-on-error"], undefined);
  assert.equal(diagnostic["continue-on-error"], undefined);

  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const env = { PATH: process.env.PATH, GITHUB_REF: "refs/heads/main", GITHUB_SHA: revision,
    EXPECTED_REVISION: "0".repeat(40) };
  const stale = spawnSync("bash", ["-e", "-o", "pipefail", "-c", freshMain.run], { cwd: root, env, encoding: "utf8" });
  assert.equal(stale.error, undefined);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Approved revision admission failed/u);

  const runWithRemoteMain = remoteRevision => spawnSync("bash", ["-e", "-o", "pipefail", "-c", `
    git() {
      [[ "$*" = "ls-remote --exit-code origin refs/heads/main" ]] || return 41
      [[ -z "$CLOUDFLARE_ACCOUNT_ID" && -z "$CLOUDFLARE_API_TOKEN" ]] || return 42
      [[ "$GIT_CONFIG_NOSYSTEM" = 1 && "$GIT_CONFIG_GLOBAL" = /dev/null && "$GIT_TERMINAL_PROMPT" = 0 ]] || return 43
      printf '%s\\trefs/heads/main\\n' "$QUEUE_DIAGNOSTIC_TEST_REMOTE_MAIN"
    }
    ${freshMain.run}
  `], { cwd: root, encoding: "utf8", env: {
    ...env, EXPECTED_REVISION: revision, QUEUE_DIAGNOSTIC_TEST_REMOTE_MAIN: remoteRevision,
  } });
  const matchingMain = runWithRemoteMain(revision);
  assert.equal(matchingMain.error, undefined);
  assert.equal(matchingMain.status, 0, matchingMain.stderr);
  const changedMain = runWithRemoteMain("0".repeat(40));
  assert.equal(changedMain.error, undefined);
  assert.equal(changedMain.status, 1, "the workflow must refuse main changing after checkout admission");

  const workersListUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/workers?page=1&per_page=100`;
  const [deadLetter, primary] = omitDeliveryPause(queues());
  const envelope = result => ({ success: true, errors: [], result, messages: [privateCanary] });
  const denied = { success: false, errors: [{ message: privateCanary }] };
  const workerResponse = ["GET", workersListUrl, null, 200, {
    ...envelope([{ id: "5".repeat(32), name: privateCanary }]),
    result_info: { page: 1, [privateCanary]: privateCanary },
  }];
  const queueReads = [["GET", deadLetterUrl, null, 200, envelope(deadLetter)], ["GET", primaryUrl, null, 200, envelope(primary)]];
  const primaryPeek = ["POST", `${primaryUrl}/messages/peek`, { batch_size: 4 }, 200, envelope({ messages: [] })];
  const deadLetterPeek = ["POST", `${deadLetterUrl}/messages/peek`, { batch_size: 4 }, 200, envelope({ messages: [message()] })];

  function runDiagnostic(expectedCalls, publishedInputs = {}, expectedExit = 0) {
    const read = `
      const expected = ${JSON.stringify(expectedCalls)};
      let unexpected = false;
      let index = 0;
      process.on("exit", () => {
        if (unexpected || index !== expected.length) {
          process.stderr.write("synthetic diagnostic transport inventory mismatch\\n");
          process.exitCode = 71;
        }
      });
      globalThis.fetch = async (url, options) => {
        const call = expected[index++];
        const body = options.body === undefined ? null : JSON.parse(options.body);
        if (!call || options.method !== call[0] || url !== call[1] || JSON.stringify(body) !== JSON.stringify(call[2]) ||
            new Headers(options.headers).get("authorization") !== ${JSON.stringify(`Bearer ${token}`)} ||
            options.redirect !== "error" || !(options.signal instanceof AbortSignal)) {
          unexpected = true;
          throw new Error("unexpected transport");
        }
        return Response.json(call[4], { status: call[3] });
      };`;
    const observed = spawnSync("bash", ["-e", "-o", "pipefail", "-c", diagnostic.run], {
      cwd: root, encoding: "utf8", env: {
        PATH: process.env.PATH, CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token,
        QUEUE_STAGING_PRIMARY_ID: primaryQueueId, QUEUE_STAGING_DEAD_LETTER_ID: deadLetterQueueId,
        NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(read), ...publishedInputs,
      },
    });
    assert.equal(observed.error, undefined);
    assert.equal(observed.status, expectedExit, observed.stderr);
    if (expectedExit !== 0) {
      assert.equal(observed.stderr, "Queue topology diagnostic setup or execution failed.\n");
      assert.equal(observed.stdout, "");
      return undefined;
    }
    assert.equal(observed.stderr, "");
    for (const secret of [token, accountId, primaryQueueId, deadLetterQueueId, privateCanary, "opaque-id", "opaque-ref"]) {
      assert.equal(observed.stdout.includes(secret), false);
    }
    return JSON.parse(observed.stdout);
  }

  const observed = runDiagnostic([workerResponse, ...queueReads, ...queueReads, primaryPeek, deadLetterPeek]);
  const queueFields = {
    result: "object", id: "expected", name: "expected", producerCount: "expected", consumerCount: "expected",
    producers: "expected", consumers: "expected",
    settings: { shape: "known", retention: "expected", deliveryDelay: "expected", deliveryPaused: "absent" },
  };
  const laneReport = { outcome: "received", status: 200, fields: queueFields };
  assert.deepEqual(observed, {
    schemaVersion: 1, matchesInactiveTopology: false, deadLetter: laneReport, primary: laneReport,
    workerInventory: {
      schemaVersion: 1, matchesAbsentWorker: false, outcome: "collection-refused", status: 200, linkPresent: false,
      fields: {
        result: "array", resultCount: 1,
        pagination: { shape: "object", count: "absent", page: "expected", perPage: "absent", totalCount: "absent",
          totalPages: "absent", unknownFieldCount: 1 },
        identities: { invalidNameCount: 0, invalidIdCount: 0, duplicateNameCount: 0, duplicateIdCount: 0, exactWorkerPresent: false },
      },
    },
    queueResumeBaseline: { outcome: "received", primaryObservedCount: 0, deadLetterObservedCount: 1 },
  });

  const refusedQueue = ["GET", deadLetterUrl, null, 403, denied];
  const blocked = runDiagnostic([["GET", workersListUrl, null, 403, denied], refusedQueue, refusedQueue]);
  assert.deepEqual(blocked, {
    schemaVersion: 1, matchesInactiveTopology: false, deadLetter: { outcome: "response-refused", status: 403 },
    primary: { outcome: "not-attempted" },
    workerInventory: { schemaVersion: 1, matchesAbsentWorker: false, outcome: "response-refused", status: 403, linkPresent: false },
    queueResumeBaseline: { outcome: "topology-unconfirmed" },
  });
  const refusedPeek = [primaryPeek[0], primaryPeek[1], primaryPeek[2], 403, denied];
  assert.deepEqual(runDiagnostic([workerResponse, ...queueReads, ...queueReads, refusedPeek]).queueResumeBaseline, {
    outcome: "peek-unconfirmed",
  });

  const { createHash } = await import("node:crypto");
  const publishedWorkerId = "6".repeat(32);
  const pinnedWorker = createHash("sha256").update(publishedWorkerId).digest("hex");
  const deploymentUrl = workersListUrl.replace("/workers/workers?page=1&per_page=100", "/workers/scripts/stateful-validation-staging/deployments");
  const observedPublication = runDiagnostic([
    ["GET", workersListUrl, null, 200, envelope([{ id: publishedWorkerId, name: "stateful-validation-staging" }])],
    ["GET", deploymentUrl, null, 200, envelope({ deployments: [] })],
  ], {
    QUEUE_PUBLISHED_WORKER_SHA256: pinnedWorker,
    QUEUE_PUBLISHED_VERSION_SHA256: "b".repeat(64),
  });
  assert.deepEqual(observedPublication.identity, { worker: "matched", version: "refused" });
  assert.doesNotMatch(JSON.stringify(observedPublication), new RegExp(publishedWorkerId, "u"));
  runDiagnostic([], { QUEUE_PUBLISHED_WORKER_SHA256: pinnedWorker }, 1);
  runDiagnostic([], { QUEUE_PUBLISHED_VERSION_SHA256: "b".repeat(64) }, 1);
});
