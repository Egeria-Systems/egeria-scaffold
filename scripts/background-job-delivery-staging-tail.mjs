const maximumFrameBytes = 64 * 1024;
const maximumBatchSize = 10;
const maximumObservationMilliseconds = 5 * 60 * 1000;
const maximumConnectionMilliseconds = 10 * 1000;
const maximumCloseMilliseconds = 5 * 1000;
const maximumObservations = 64;
const tailProtocol = "trace-v1";
const digestPattern = /^[0-9a-f]{64}$/u;
const fixtureFields = ["event", "job", "disposition", "attempt", "operationFingerprint", "versionFingerprint"];

function invalidTail() {
  const code = "QUEUE_STAGING_TAIL_INVALID";
  return Object.assign(new Error(code), { code });
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasFields(value, fields) {
  return isObject(value) && Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field));
}

function observationDuration(window) {
  const { workerName, queueName, startedAt, expiresAt } = window ?? {};
  const duration = expiresAt - startedAt;
  if (typeof workerName !== "string" || !workerName || typeof queueName !== "string" || !queueName ||
      !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(expiresAt) ||
      duration <= 0 || duration > maximumObservationMilliseconds) throw invalidTail();
  return duration;
}

function fixtureObservation(value, job, disposition) {
  return hasFields(value, fixtureFields) && value.event === "native-queue-staging" &&
    value.job === job && value.disposition === disposition && Number.isSafeInteger(value.attempt) &&
    value.attempt >= 1 && value.attempt <= 4 && typeof value.operationFingerprint === "string" &&
    digestPattern.test(value.operationFingerprint) && typeof value.versionFingerprint === "string" &&
    digestPattern.test(value.versionFingerprint);
}

function nativeDisposition(value, outcome, code) {
  const fields = code === undefined ? ["event", "outcome"] : ["event", "outcome", "code"];
  return hasFields(value, fields) && value.event === "job-delivery" &&
    value.outcome === outcome && value.code === code;
}

function readProofLog(log, eventTimestamp, expiresAt) {
  const firstArgument = log?.message?.[0];
  if (typeof firstArgument !== "string") return undefined;
  let message;
  try { message = JSON.parse(firstArgument); } catch { return undefined; }
  if (message?.event !== "native-queue-staging" && message?.event !== "job-delivery") return undefined;
  if (!Array.isArray(log.message) || log.message.length !== 1 || log.level !== "info" ||
      !Number.isSafeInteger(log.timestamp) || log.timestamp < eventTimestamp || log.timestamp > expiresAt) {
    throw invalidTail();
  }
  return message;
}

export function readQueueStagingTailEvent(raw, window) {
  observationDuration(window);
  const { workerName, queueName, startedAt, expiresAt } = window;
  if (typeof raw !== "string" || Buffer.byteLength(raw) > maximumFrameBytes) throw invalidTail();

  let frame;
  try { frame = JSON.parse(raw); } catch { throw invalidTail(); }
  const batchSize = frame?.event?.batchSize;
  if (frame?.scriptName !== workerName || frame.outcome !== "ok" ||
      !Array.isArray(frame.exceptions) || frame.exceptions.length !== 0 || !Array.isArray(frame.logs) ||
      !Number.isSafeInteger(frame.eventTimestamp) || frame.eventTimestamp < startedAt || frame.eventTimestamp > expiresAt ||
      frame.event?.queue !== queueName || !Number.isSafeInteger(batchSize) ||
      batchSize < 1 || batchSize > maximumBatchSize) throw invalidTail();

  const proofLogs = frame.logs.map((log) => readProofLog(log, frame.eventTimestamp, expiresAt)).filter(Boolean);
  const observations = [];
  let messages = 0;
  for (let index = 0; index < proofLogs.length;) {
    const first = proofLogs[index];
    if (fixtureObservation(first, "follow-up", "retry-requested")) {
      if (!nativeDisposition(proofLogs[index + 1], "retry", "job-handler-retry")) throw invalidTail();
      observations.push({ ...first, invokedAt: frame.eventTimestamp });
      index += 2;
    } else {
      const accepted = proofLogs[index + 2];
      if (!fixtureObservation(first, "parent", "started") || !nativeDisposition(proofLogs[index + 1], "accepted") ||
          !fixtureObservation(accepted, "parent", "follow-up-accepted") || accepted.attempt !== first.attempt ||
          accepted.operationFingerprint !== first.operationFingerprint || accepted.versionFingerprint !== first.versionFingerprint ||
          !nativeDisposition(proofLogs[index + 3], "completed")) throw invalidTail();
      observations.push({ ...first, invokedAt: frame.eventTimestamp }, { ...accepted, invokedAt: frame.eventTimestamp });
      index += 4;
    }
    messages++;
  }
  if (messages !== batchSize) throw invalidTail();
  return observations;
}

async function closeSocket(socket) {
  if (socket.readyState === WebSocket.CLOSED) return;
  const closed = Promise.withResolvers();
  function onClose() { closed.resolve(); }
  socket.addEventListener("close", onClose, { once: true });
  const deadline = setTimeout(() => closed.reject(invalidTail()), maximumCloseMilliseconds);
  try {
    socket.close();
    await closed.promise;
  } finally {
    clearTimeout(deadline);
    socket.removeEventListener("close", onClose);
  }
}

export async function withQueueStagingTail({
  sessionUrl, window, onClosed = () => {}, connect = (url, protocol) => new WebSocket(url, protocol),
}, exercise) {
  const duration = Math.min(observationDuration(window), window.expiresAt - Date.now());
  if (duration <= 0) throw invalidTail();
  const protocol = tailProtocol;
  let socket;
  try {
    const url = new URL(sessionUrl);
    if (url.protocol !== "wss:" || url.username || url.password || url.port || url.hash) throw invalidTail();
    socket = connect(url.href, protocol);
  } catch {
    throw invalidTail();
  }

  const observations = [];
  const controller = new AbortController();
  const opened = Promise.withResolvers();
  const failed = Promise.withResolvers();
  const fail = () => {
    const error = invalidTail();
    failed.reject(error);
    controller.abort(error);
  };
  const onOpen = () => {
    try {
      if (socket.protocol !== protocol) throw invalidTail();
      socket.send(JSON.stringify({ debug: false }));
      opened.resolve();
    } catch {
      fail();
    }
  };
  const onMessage = ({ data }) => {
    if (controller.signal.aborted) return;

    try {
      const frame = data instanceof ArrayBuffer && data.byteLength <= maximumFrameBytes
        ? new TextDecoder("utf-8", { fatal: true }).decode(data)
        : data;
      const received = readQueueStagingTailEvent(frame, window);
      if (observations.length + received.length > maximumObservations) throw invalidTail();
      observations.push(...received);
    } catch {
      fail();
    }
  };
  socket.binaryType = "arraybuffer";
  socket.addEventListener("open", onOpen, { once: true });
  socket.addEventListener("message", onMessage);
  socket.addEventListener("error", fail);
  socket.addEventListener("close", fail);
  const deadline = setTimeout(fail, duration);
  const handshakeDeadline = setTimeout(fail, maximumConnectionMilliseconds);
  try {
    await Promise.race([failed.promise, opened.promise]);
    clearTimeout(handshakeDeadline);
    controller.signal.throwIfAborted();
    if (Date.now() >= window.expiresAt) throw invalidTail();
    const result = await exercise({
      readObservations: () => structuredClone(observations),
      signal: controller.signal,
    });
    controller.signal.throwIfAborted();
    if (Date.now() >= window.expiresAt) throw invalidTail();
    return result;
  } finally {
    controller.abort();
    clearTimeout(deadline);
    clearTimeout(handshakeDeadline);
    socket.removeEventListener("open", onOpen);
    socket.removeEventListener("message", onMessage);
    socket.removeEventListener("error", fail);
    socket.removeEventListener("close", fail);
    await closeSocket(socket);
    onClosed();
  }
}
