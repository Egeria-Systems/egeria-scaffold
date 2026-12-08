import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";

import { readQueueStagingTailEvent, withQueueStagingTail } from "../../scripts/background-job-delivery-staging-tail.mjs";

const workerName = "stateful-validation-staging";
const queueName = "stateful-validation-jobs-staging";
const startedAt = Date.now();
const window = { workerName, queueName, startedAt, expiresAt: startedAt + 300_000 };

const observation = (job, disposition, attempt = 1, mark = "a") => ({
  event: "native-queue-staging", job, disposition, attempt,
  operationFingerprint: mark.repeat(64), versionFingerprint: "b".repeat(64),
});
const native = (outcome, code) => ({ event: "job-delivery", outcome, ...(code ? { code } : {}) });
const row = (event) => ({ level: "info", message: [JSON.stringify(event)], timestamp: startedAt + 15 });
const parent = [
  observation("parent", "started"), native("accepted"),
  observation("parent", "follow-up-accepted"), native("completed"),
];
const followUp = [observation("follow-up", "retry-requested", 3, "c"), native("retry", "job-handler-retry")];
const frame = (events, batchSize, overrides = {}) => JSON.stringify({
  outcome: "ok", scriptName: workerName, exceptions: [],
  eventTimestamp: startedAt + 10, event: { queue: queueName, batchSize },
  logs: events.map(row), ...overrides,
});
const refusal = { code: "QUEUE_STAGING_TAIL_INVALID" };
const invoked = (entry) => ({ ...entry, invokedAt: startedAt + 10 });

test("binds parent completion and child retry to native dispositions in one invocation", () => {
  assert.deepEqual(readQueueStagingTailEvent(frame([...parent, ...followUp], 2), window), [
    invoked(parent[0]), invoked(parent[2]), invoked(followUp[0]),
  ]);
});

test("preserves separate valid duplicate message observations", () => {
  assert.deepEqual(readQueueStagingTailEvent(frame([...followUp, ...followUp], 2), window), [
    invoked(followUp[0]), invoked(followUp[0]),
  ]);
});

test("refuses unmatched message counts and optimistic fixture observations without native outcomes", () => {
  assert.throws(() => readQueueStagingTailEvent(frame(parent, 2), window), refusal);
  assert.throws(() => readQueueStagingTailEvent(frame(parent.slice(0, 3), 1), window), refusal);
  assert.throws(() => readQueueStagingTailEvent(frame([followUp[0], native("retry", "job-execution-unknown")], 1), window), refusal);
});

test("refuses other sources, time windows, and unsuccessful invocations", () => {
  for (const invalid of [
    { scriptName: "other-worker" }, { event: { queue: "other-queue", batchSize: 1 } },
    { eventTimestamp: startedAt - 1 }, { eventTimestamp: window.expiresAt + 1 },
    { outcome: "exception" }, { exceptions: [{ message: "unrecognized error" }] },
  ]) assert.throws(() => readQueueStagingTailEvent(frame(parent, 1, invalid), window), refusal);
});

test("rejects malformed, oversized, or conflicting proof logs without exposing body text", () => {
  assert.throws(() => readQueueStagingTailEvent("not a JSON event", window), refusal);
  assert.throws(() => readQueueStagingTailEvent(" ".repeat(65_537), window), refusal);
  const differentStart = { ...parent[0], operationFingerprint: "c".repeat(64) };
  assert.throws(() => readQueueStagingTailEvent(frame([differentStart, ...parent.slice(1)], 1), window), refusal);
  const extra = { ...followUp[0], payload: "unreviewed value" };
  assert.throws(() => readQueueStagingTailEvent(frame([extra, followUp[1]], 1), window), refusal);
});

class FixtureTail extends EventTarget {
  protocol = "trace-v1";
  messages = [];
  closed = false;

  send(value) { this.messages.push(value); }
  close() { this.closed = true; this.dispatchEvent(new Event("close")); }
  open() { this.dispatchEvent(new Event("open")); }
  receive(value) { this.dispatchEvent(new MessageEvent("message", { data: value })); }
}

test("opens the exact trace protocol before giving the caller one bounded observation callback", async () => {
  const socket = new FixtureTail();
  const opening = [];
  const sent = await withQueueStagingTail({
    sessionUrl: "wss://tail.example.invalid/session",
    window,
    connect(url, protocol) {
      opening.push({ url, protocol });
      queueMicrotask(() => socket.open());
      return socket;
    },
  }, ({ readObservations }) => {
    assert.deepEqual(socket.messages.map(JSON.parse), [{ debug: false }]);
    socket.receive(frame(parent, 1));
    return readObservations();
  });
  assert.deepEqual(opening, [{ url: "wss://tail.example.invalid/session", protocol: "trace-v1" }]);
  assert.deepEqual(sent, [invoked(parent[0]), invoked(parent[2])]);
  assert.equal(socket.closed, true);
});

test("refuses unencrypted or credential-bearing tail URLs before connecting", async () => {
  for (const sessionUrl of [
    "https://tail.example.invalid/session", "wss://user:secret@tail.example.invalid/session",
  ]) {
    let connectionCount = 0;
    await assert.rejects(withQueueStagingTail({
      sessionUrl, window, connect: () => { connectionCount++; throw new Error("unexpected connection"); },
    }, () => assert.fail("unexpected call")), refusal);
    assert.equal(connectionCount, 0);
  }
});

test("refuses the exercise after the absolute deadline even if the abort timer has not fired", async (context) => {
  const socket = new FixtureTail();
  let wallTime = startedAt;
  let exerciseCount = 0;
  context.mock.method(Date, "now", () => wallTime);
  await assert.rejects(withQueueStagingTail({
    sessionUrl: "wss://tail.example.invalid/session", window,
    connect() {
      queueMicrotask(() => { wallTime = window.expiresAt; socket.open(); });
      return socket;
    },
  }, () => { exerciseCount++; }), refusal);
  assert.equal(exerciseCount, 0);
  assert.equal(socket.closed, true);
});

test("closes a failed or wrong-protocol handshake before running the caller", async () => {
  const socket = new FixtureTail();
  socket.protocol = "unexpected-protocol";
  await assert.rejects(withQueueStagingTail({
    sessionUrl: "wss://tail.example.invalid/session", window,
    connect() { queueMicrotask(() => socket.open()); return socket; },
  }, () => assert.fail("unexpected call")), refusal);
  assert.equal(socket.closed, true);
});

test("aborts the caller on an invalid provider frame even after a successful handshake", async () => {
  const socket = new FixtureTail();
  let windowClosed = false;
  await assert.rejects(withQueueStagingTail({
    sessionUrl: "wss://tail.example.invalid/session", window,
    connect() { queueMicrotask(() => socket.open()); return socket; },
  }, ({ signal }) => new Promise((resolve) => {
    signal.addEventListener("abort", () => { windowClosed = true; resolve(); }, { once: true });
    socket.receive("invalid trace frame");
  })), refusal);
  assert.equal(windowClosed, true);
  assert.equal(socket.closed, true);
});

test("keeps exactly 64 observations and never appends frames after overflow", async () => {
  const socket = new FixtureTail();
  await assert.rejects(withQueueStagingTail({
    sessionUrl: "wss://tail.example.invalid/session", window,
    connect() { queueMicrotask(() => socket.open()); return socket; },
  }, ({ signal, readObservations }) => {
    for (let index = 0; index < 32; index++) socket.receive(frame(parent, 1));
    assert.equal(signal.aborted, false);
    assert.equal(readObservations().length, 64);
    socket.receive(frame(parent, 1));
    assert.equal(signal.aborted, true);
    socket.receive(frame(parent, 1));
    assert.equal(readObservations().length, 64);
  }), refusal);
});

test("waits for an in-flight caller to settle after an invalid frame before ending the Tail", async () => {
  const socket = new FixtureTail();
  const entered = Promise.withResolvers();
  const callerSettled = Promise.withResolvers();
  const run = withQueueStagingTail({
    sessionUrl: "wss://tail.example.invalid/session", window,
    connect() { queueMicrotask(() => socket.open()); return socket; },
  }, async ({ signal }) => {
    socket.receive("invalid trace frame");
    assert.equal(signal.aborted, true);
    entered.resolve();
    await callerSettled.promise;
  });
  try {
    const enteredBeforeExit = await Promise.race([
      entered.promise.then(() => true),
      run.then(() => false, () => false),
    ]);
    assert.equal(enteredBeforeExit, true, "exercise completed before entering the caller");
    assert.equal(socket.closed, false);
  } finally {
    callerSettled.resolve();
    await assert.rejects(run, refusal);
  }
  assert.equal(socket.closed, true);
});

test("waits for the local socket close event before reporting the observation", async () => {
  const socket = new FixtureTail();
  const requested = Promise.withResolvers();
  socket.close = () => requested.resolve();
  let completed = false;
  const run = withQueueStagingTail({
    sessionUrl: "wss://tail.example.invalid/session", window,
    connect() { queueMicrotask(() => socket.open()); return socket; },
  }, () => "synthetic observation").then((result) => { completed = true; return result; });
  const closeRequestedBeforeExit = await Promise.race([
    requested.promise.then(() => true),
    run.then(() => false, () => false),
  ]);
  assert.equal(closeRequestedBeforeExit, true, "observation completed before requesting socket closure");
  try {
    await setImmediate();
    assert.equal(completed, false);
  } finally {
    socket.dispatchEvent(new Event("close"));
  }
  assert.equal(await run, "synthetic observation");
});
