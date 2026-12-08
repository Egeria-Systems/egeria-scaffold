import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";

const generatedApp = process.env.QUEUE_STAGING_GENERATED_APP;
const skip = generatedApp === undefined ? "Requires the installed generated Queue staging fixture" : false;
const queueName = "stateful-validation-jobs-staging";
const parent = {
  version: 1,
  environment: "staging",
  operationId: "00000000-0000-4000-8000-000000000121",
  jobType: "native-queue-staging-parent",
  jobVersion: 1,
  payload: { probe: "native-queue-staging" },
};
const followUp = {
  ...parent,
  operationId: "92486fe4-8bf0-805f-8d70-d31c1654582d",
  jobType: "native-queue-staging-follow-up",
};
const versionId = "00000000-0000-4000-8000-000000000127";
const parentFingerprint = "fd6800c2b080a2381633c015ecb45eb9156838e8d919f54471c9cd7f35cd7d2d";
const followUpFingerprint = "23ed4bf6aa1ff75f7c004c12404309fe1afade5ea6fd9b4fe013dedcb298b810";
const versionFingerprint = "fdcda773dc809dea294ed1dbaf2ab5e07be80dc11c5b481918dc661f1234e685";
const privateCanary = "synthetic-private-provider-metadata";

let consumeServerJobs;
let aliasHook;
before(async () => {
  if (skip) return;
  const root = await realpath(generatedApp);
  const sourceRootUrl = pathToFileURL(join(root, "src") + "/").href;
  // Node executes the generated TypeScript against its installed packages.
  // Resolve only the aliases that the generated app ordinarily resolves in Next.
  aliasHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(sourceRootUrl) && specifier.startsWith("@/src/")) {
        return nextResolve(pathToFileURL(join(root, specifier.slice(2) + ".ts")).href, context);
      }
      return nextResolve(specifier, context);
    },
  });
  ({ consumeServerJobs } = await import(sourceRootUrl + "composition/server-jobs.ts"));
});
after(() => aliasHook?.deregister());

function queueFixture(t, send = async () => {}) {
  const events = [];
  const deliveries = [];
  const deadLetters = [];
  t.mock.method(console, "info", value => events.push(JSON.parse(value)));
  const environment = {
    APPLICATION_ENVIRONMENT: "staging",
    JOB_ENVIRONMENT: "staging",
    JOB_QUEUE_NAME: queueName,
    JOB_DEAD_LETTER_QUEUE_NAME: queueName + "-dead",
    JOB_QUEUE: { send: async (body, options) => {
      deliveries.push({ body, options });
      await send();
    } },
    JOB_DEAD_LETTER_QUEUE: { send: async body => deadLetters.push(body) },
    CF_VERSION_METADATA: { id: versionId, tag: privateCanary },
  };
  return { environment, events, deliveries, deadLetters };
}

async function deliver(environment, body, attempts = 1, target = "staging") {
  const actions = [];
  await consumeServerJobs({
    queue: queueName,
    messages: [{
      body,
      attempts,
      ack: () => actions.push({ outcome: "ack" }),
      retry: ({ delaySeconds }) => actions.push({ outcome: "retry", delaySeconds }),
    }],
  }, environment, target);
  return actions;
}

function observation(job, attempt, disposition) {
  return {
    event: "native-queue-staging",
    job,
    operationFingerprint: job === "parent" ? parentFingerprint : followUpFingerprint,
    versionFingerprint,
    attempt,
    disposition,
  };
}

function fixtureEvents(events) {
  return events.filter(event => event.event === "native-queue-staging");
}

test("Queue staging fixture sends one stable follow-up on every observed parent delivery", { skip }, async t => {
  const { environment, events, deliveries, deadLetters } = queueFixture(t);
  assert.deepEqual(await deliver(environment, parent), [{ outcome: "ack" }]);
  assert.deepEqual(deliveries, [{ body: followUp, options: { contentType: "json" } }]);
  assert.deepEqual(await deliver(environment, parent), [{ outcome: "ack" }]);
  assert.deepEqual(deliveries, [
    { body: followUp, options: { contentType: "json" } },
    { body: followUp, options: { contentType: "json" } },
  ]);
  assert.deepEqual(deadLetters, []);
  assert.deepEqual(events, [
    observation("parent", 1, "started"),
    { event: "job-delivery", outcome: "accepted" },
    observation("parent", 1, "follow-up-accepted"),
    { event: "job-delivery", outcome: "completed" },
    observation("parent", 1, "started"),
    { event: "job-delivery", outcome: "accepted" },
    observation("parent", 1, "follow-up-accepted"),
    { event: "job-delivery", outcome: "completed" },
  ]);
});

test("Queue staging fixture delegates four follow-up retries to the native consumer", { skip }, async t => {
  const { environment, events, deliveries, deadLetters } = queueFixture(t);
  const original = structuredClone(followUp);
  for (const [attempt, delaySeconds] of [[1, 5], [2, 10], [3, 20], [4, 40]]) {
    assert.deepEqual(await deliver(environment, followUp, attempt), [{ outcome: "retry", delaySeconds }]);
  }
  assert.deepEqual(followUp, original);
  assert.deepEqual(deliveries, []);
  assert.deepEqual(deadLetters, []);
  assert.deepEqual(events, [1, 2, 3, 4].flatMap(attempt => [
    observation("follow-up", attempt, "retry-requested"),
    { event: "job-delivery", outcome: "retry", code: "job-handler-retry" },
  ]));
});

test("Queue staging fixture reports uncertain dispatch without exposing a provider error or acknowledging", { skip }, async t => {
  const { environment, events, deliveries, deadLetters } = queueFixture(t, () => { throw new Error(privateCanary); });
  assert.deepEqual(await deliver(environment, parent), [{ outcome: "retry", delaySeconds: 5 }]);
  assert.deepEqual(deliveries, [{ body: followUp, options: { contentType: "json" } }]);
  assert.deepEqual(deadLetters, []);
  assert.deepEqual(events, [
    observation("parent", 1, "started"),
    observation("parent", 1, "follow-up-acceptance-unknown"),
    { event: "job-delivery", outcome: "retry", code: "job-handler-retry" },
  ]);
});

test("Queue staging fixture refuses unexpected synthetic input before observations or sends", { skip }, async t => {
  const { environment, events, deliveries, deadLetters } = queueFixture(t);
  const refused = [
    { ...parent, payload: {} },
    { ...parent, payload: { probe: privateCanary } },
    { ...parent, payload: { probe: "native-queue-staging", extra: privateCanary } },
    { ...parent, jobType: "unexpected-probe" },
    { ...parent, jobVersion: 2 },
    { ...parent, operationId: followUp.operationId },
    { ...followUp, operationId: parent.operationId },
    { ...followUp, payload: { probe: privateCanary } },
  ];
  for (const envelope of refused) {
    assert.deepEqual(await deliver(environment, envelope), [{ outcome: "retry", delaySeconds: 5 }]);
  }
  assert.deepEqual(fixtureEvents(events), []);
  assert.deepEqual(deliveries, []);
  assert.deepEqual(deadLetters, []);
});

test("Queue staging fixture refuses missing version metadata and production invocations", { skip }, async t => {
  const { environment, events, deliveries, deadLetters } = queueFixture(t);
  assert.deepEqual(await deliver({ ...environment, CF_VERSION_METADATA: undefined }, parent),
    [{ outcome: "retry", delaySeconds: 5 }]);
  assert.deepEqual(await deliver({ ...environment, CF_VERSION_METADATA: { id: privateCanary } }, followUp),
    [{ outcome: "retry", delaySeconds: 5 }]);
  assert.deepEqual(await deliver({ ...environment, APPLICATION_ENVIRONMENT: "production", JOB_ENVIRONMENT: "production" },
    { ...parent, environment: "production" }, 1, "production"), [{ outcome: "retry", delaySeconds: 5 }]);
  assert.deepEqual(fixtureEvents(events), []);
  assert.deepEqual(deliveries, []);
  assert.deepEqual(deadLetters, []);
});
