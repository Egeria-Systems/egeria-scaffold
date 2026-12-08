import { isDeepStrictEqual } from "node:util";
import {
  buildQueueStagingEnvelopes,
  requireDeployedQueueTopology,
  requireInactiveQueueTopology,
} from "./background-job-delivery-staging.mjs";

const resourceIdPattern = /^[a-f0-9]{32}$/u;
const tokenPattern = /^[a-zA-Z0-9_-]{10,4096}$/u;
const maximumResponseBytes = 65_536;
const maximumPeekBodyBytes = 8_192;
const peekBatchSize = 4;
const requestTimeoutMs = 10_000;
const peekMessageFields = ["id", "attempts", "body", "metadata", "ref", "timestamp_ms"];

function providerError(reason) {
  const code = `QUEUE_STAGING_PROVIDER_${reason}`;
  return Object.assign(new Error(code), { code });
}

function isResourceId(value) {
  return typeof value === "string" && resourceIdPattern.test(value);
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readBoundedJson(response, url, signal) {
  const contentLength = response.headers.get("content-length");
  const mimeType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (response.status !== 200 || response.redirected || (response.url && response.url !== url) ||
      !response.body || mimeType !== "application/json" ||
      (contentLength !== null && (!/^[0-9]+$/u.test(contentLength) || Number(contentLength) > maximumResponseBytes))) {
    void response.body?.cancel().catch(() => {});
    throw new Error();
  }

  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  let complete = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        complete = true;
        break;
      }
      bytes += value.byteLength;
      if (bytes > maximumResponseBytes) throw new Error();
      if (value.byteLength > 0) chunks.push(value);
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)));
}

function peekMessages(result) {
  if (!isRecord(result) || Object.keys(result).length !== 1 ||
      !Array.isArray(result.messages) || result.messages.length > peekBatchSize) throw providerError("PEEK_UNCONFIRMED");

  const ids = new Set();
  const refs = new Set();
  for (const message of result.messages) {
    if (!isRecord(message) || !Object.keys(message).every((field) => peekMessageFields.includes(field)) ||
        typeof message.id !== "string" || message.id.length === 0 || message.id.length > 256 || ids.has(message.id) ||
        typeof message.ref !== "string" || message.ref.length === 0 || message.ref.length > 4096 || refs.has(message.ref) ||
        typeof message.body !== "string" || Buffer.byteLength(message.body) > maximumPeekBodyBytes ||
        (message.attempts !== undefined && (!Number.isSafeInteger(message.attempts) || message.attempts < 0)) ||
        (message.timestamp_ms !== undefined && (!Number.isSafeInteger(message.timestamp_ms) || message.timestamp_ms < 0))) {
      throw providerError("PEEK_UNCONFIRMED");
    }
    ids.add(message.id);
    refs.add(message.ref);
  }
  return result.messages;
}

export function createQueueStagingProvider(input) {
  const { accountId, primaryQueueId, deadLetterQueueId, token, fetch: fetcher } = input ?? {};
  if (!isResourceId(accountId) || !isResourceId(primaryQueueId) || !isResourceId(deadLetterQueueId) ||
      primaryQueueId === deadLetterQueueId || typeof token !== "string" || !tokenPattern.test(token) ||
      typeof fetcher !== "function") throw providerError("INPUT_INVALID");

  const queuesUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/queues`;
  const primaryUrl = `${queuesUrl}/${primaryQueueId}`;
  const deadLetterUrl = `${queuesUrl}/${deadLetterQueueId}`;
  let seedState = "unattempted";
  let consumerRemovalAttempted = false;

  async function request(url, method, reason, body, operationSignal) {
    try {
      const deadline = AbortSignal.timeout(requestTimeoutMs);
      const signal = operationSignal === undefined ? deadline : AbortSignal.any([operationSignal, deadline]);
      signal.throwIfAborted();
      const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      const options = { method, redirect: "error", signal, headers };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(body);
      }
      const envelope = await readBoundedJson(await fetcher(url, options), url, signal);
      if (!isRecord(envelope) || envelope.success !== true ||
          (envelope.errors !== undefined && (!Array.isArray(envelope.errors) || envelope.errors.length !== 0))) throw new Error();
      return envelope;
    } catch {
      throw providerError(reason);
    }
  }

  async function readTopology(requireTopology, signal) {
    const deadLetter = await request(deadLetterUrl, "GET", "TOPOLOGY_UNCONFIRMED", undefined, signal);
    // Read the primary consumer last, immediately before a guarded write.
    const primary = await request(primaryUrl, "GET", "TOPOLOGY_UNCONFIRMED", undefined, signal);
    try {
      return requireTopology({ primaryQueueId, deadLetterQueueId, primary, deadLetter });
    } catch {
      throw providerError("TOPOLOGY_UNCONFIRMED");
    }
  }

  async function peek(url, signal) {
    const response = await request(`${url}/messages/peek`, "POST", "PEEK_UNCONFIRMED", { batch_size: peekBatchSize }, signal);
    return peekMessages(response.result);
  }

  async function requireCurrentConsumer(expectedConsumerId, reason, signal) {
    try {
      const { primary } = await readTopology(requireDeployedQueueTopology, signal);
      if (primary.consumer.id !== expectedConsumerId) throw new Error();
    } catch {
      throw providerError(reason);
    }
  }

  return {
    readInactiveTopology: () => readTopology(requireInactiveQueueTopology),
    readDeployedTopology: () => readTopology(requireDeployedQueueTopology),

    async peekQueueActivity() {
      const primary = await peek(primaryUrl);
      const deadLetter = await peek(deadLetterUrl);
      return { primaryObservedCount: primary.length, deadLetterObservedCount: deadLetter.length };
    },

    async peekDeadLetterProof(seedOperationId, signal) {
      try {
        const { followUp } = buildQueueStagingEnvelopes(seedOperationId);
        const messages = await peek(deadLetterUrl, signal);
        if (messages.length === 0) return { observedCount: 0, deadLetterBody: null };
        if (messages.length !== 1) throw new Error();

        const [message] = messages;
        const contentType = message.metadata?.["CF-Content-Type"];
        const deadLetterBody = JSON.parse(message.body);
        if ((contentType !== undefined && contentType !== "json") || !isDeepStrictEqual(deadLetterBody, followUp)) throw new Error();
        return { observedCount: 1, deadLetterBody };
      } catch {
        throw providerError("PEEK_UNCONFIRMED");
      }
    },

    async sendSeed(seedOperationId, expectedConsumerId, signal, expiresAt) {
      if (seedState !== "unattempted") throw providerError("SEED_ALREADY_ATTEMPTED");
      if (consumerRemovalAttempted || !isResourceId(expectedConsumerId) ||
          !(signal instanceof AbortSignal) || signal.aborted ||
          !Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt) throw providerError("SEED_REFUSED");

      let seed;
      try {
        ({ seed } = buildQueueStagingEnvelopes(seedOperationId));
      } catch {
        throw providerError("SEED_REFUSED");
      }

      seedState = "in-flight";
      try {
        await requireCurrentConsumer(expectedConsumerId, "SEED_REFUSED", signal);
        if (signal.aborted || Date.now() >= expiresAt) throw providerError("SEED_REFUSED");
        await request(`${primaryUrl}/messages`, "POST", "SEED_UNCONFIRMED", { body: seed, content_type: "json" }, signal);
        return { accepted: true };
      } finally {
        seedState = "attempted";
      }
    },

    async removePrimaryConsumer(expectedConsumerId) {
      if (consumerRemovalAttempted) throw providerError("CONSUMER_REMOVAL_ALREADY_ATTEMPTED");
      if (seedState === "in-flight" || !isResourceId(expectedConsumerId)) throw providerError("CONSUMER_REFUSED");

      consumerRemovalAttempted = true;
      await requireCurrentConsumer(expectedConsumerId, "CONSUMER_REFUSED");
      const { result } = await request(`${primaryUrl}/consumers/${expectedConsumerId}`, "DELETE", "CONSUMER_REMOVAL_UNCONFIRMED");
      if (result !== undefined && result !== null) throw providerError("CONSUMER_REMOVAL_UNCONFIRMED");
      return { removalAccepted: true };
    },
  };
}
