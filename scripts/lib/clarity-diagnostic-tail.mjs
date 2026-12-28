import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

const header = "x-egeria-diagnostic-request";
const protocol = "trace-v1";
const socketOrigin = "wss://tail.developers.workers.dev";
const idPattern = /^[a-zA-Z0-9_-]{1,32}$/u;
const httpStatus = status => Number.isInteger(status) && status >= 100 && status <= 599;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const refused = () => new Error("Clarity tail evidence is unverified");

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw refused();
  try {
    const chunks = [];
    let bytes = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      bytes += value.byteLength;
      if (bytes > 64 * 1024) throw refused();
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function completeTailIds(result, pagination, link) {
  if (link || !Array.isArray(result) || result.length > 100) throw refused();
  if (pagination !== undefined && (!pagination ||
      Object.keys(pagination).some(key => !["count", "total_count", "page", "per_page", "total_pages"].includes(key)) ||
      pagination.total_count !== result.length ||
      (pagination.count !== undefined && pagination.count !== result.length) ||
      (pagination.page !== undefined && pagination.page !== 1) ||
      (pagination.total_pages !== undefined && ![0, 1].includes(pagination.total_pages)) ||
      (pagination.per_page !== undefined && (!Number.isInteger(pagination.per_page) || pagination.per_page < result.length)))) throw refused();
  const ids = result.map(row => row?.id);
  if (ids.some(id => typeof id !== "string" || !idPattern.test(id)) || new Set(ids).size !== ids.length) throw refused();
  return ids;
}

function readExpiry(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/u.test(value) && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : null;
}

function requireSocketUrl(value) {
  const url = typeof value === "string" && value.length < 4096 && value === value.trim() ? URL.parse(value) : null;
  if (!url || url.origin !== socketOrigin || value !== url.href ||
      url.username || url.password || url.hash || url.pathname === "/") throw refused();
  return url;
}

function socketEvent(socket, event, timeout) {
  return new Promise(resolve => {
    const finish = value => {
      clearTimeout(timer);
      for (const type of types) socket.removeEventListener(type, notify);
      resolve(value);
    };
    const notify = observed => finish(observed.type === event);
    const types = event === "open" ? ["open", "close", "error"] : ["close"];
    const timer = setTimeout(() => finish(false), timeout);
    for (const type of types) socket.addEventListener(type, notify);
  });
}

function fetchMetadataValue(headers, name) {
  const matches = Object.entries(headers).filter(([field]) => field.toLowerCase() === name);
  if (matches.length === 0) return undefined;
  const value = matches[0][1];
  return matches.length === 1 && typeof value === "string" ? value : null;
}

function matchingWorker(frame, slot, worker, origin) {
  const request = frame.event.request;
  const { headers } = request;
  const mode = fetchMetadataValue(headers, "sec-fetch-mode");
  const destination = fetchMetadataValue(headers, "sec-fetch-dest");
  const profileMatches = slot.profile === "navigation" ? mode === "navigate" && destination === "document"
    : slot.profile === "health" ? mode === "cors" && destination === undefined
      : mode === undefined && destination === undefined;
  const version = frame.scriptVersion;
  const explicitVersion = typeof version === "string" ? version : version?.id;
  const status = frame.event.response?.status;
  const response = frame.event.response;
  if (request.method !== "GET" || request.url !== origin + slot.path || !profileMatches ||
      (frame.scriptName != null && frame.scriptName !== worker.name) ||
      (version !== undefined && explicitVersion !== worker.versionId) ||
      (response !== undefined && (!response || typeof response !== "object" || Array.isArray(response))) ||
      (status !== undefined && !httpStatus(status)) ||
      (slot.profile === "health" && status !== undefined && status !== 200)) return null;
  return { disposition: "matched", versionBinding: version === undefined ? "session-only" : "event-confirmed",
    ...(status === undefined ? {} : { status }) };
}

export function createClarityDiagnosticTail({
  origin, worker, accountId, deploymentToken, directory, binding, request = fetch,
  connect = (url, subprotocol) => new WebSocket(url, subprotocol), wait = delay, checkpoint = () => {},
}) {
  const endpoint = "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/workers/scripts/" + worker.name + "/tails";
  const slots = new Map();
  let socket;
  let startCalled = false;
  let intentionalClose = false;
  let observing = true;
  let expiry;
  let frames = 0;
  let stream = "unready";

  async function readRecord(name) {
    const path = join(directory, name);
    const file = await lstat(path).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!file) return null;
    if (!file.isFile() || (file.mode & 0o077) !== 0 || file.size < 1 || file.size > 4096) throw refused();
    const record = JSON.parse(await readFile(path, "utf8"));
    if (!isDeepStrictEqual(record?.binding, binding)) throw refused();
    return record;
  }

  const record = (name, data) => writeFile(join(directory, name), JSON.stringify({ binding, ...data }) + "\n",
    { flag: "wx", mode: 0o600 });

  async function api(method, id, filters) {
    const response = await request(id ? endpoint + "/" + id : endpoint, {
      method, redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: "Bearer " + deploymentToken, Accept: "application/json",
        ...(filters ? { "Content-Type": "application/json" } : {}) },
      ...(filters ? { body: JSON.stringify({ filters }) } : {}),
    });
    if (!response.ok || (method === "GET" && (response.status !== 200 || response.headers.has("content-range")))) {
      await response.body?.cancel().catch(() => {});
      throw refused();
    }
    const payload = await boundedJson(response);
    if (payload?.success !== true || (payload.errors !== undefined &&
        (!Array.isArray(payload.errors) || payload.errors.length !== 0))) throw refused();
    if (method === "GET") {
      if (Object.keys(payload).some(key => !["success", "errors", "messages", "result", "result_info"].includes(key))) throw refused();
      return completeTailIds(payload.result, payload.result_info, response.headers.has("link"));
    }
    return payload.result;
  }

  function onMessage(event) {
    if (!observing || stream !== "ready") return;
    const data = event.data;
    const size = typeof data === "string" ? Buffer.byteLength(data) : data instanceof ArrayBuffer ? data.byteLength : Infinity;
    if (++frames > 64 || size > 64 * 1024) {
      stream = "invalid";
      return;
    }
    let frame;
    try {
      frame = JSON.parse(typeof data === "string" ? data : new TextDecoder("utf-8", { fatal: true }).decode(data));
    } catch {
      stream = "invalid";
      return;
    }
    if (["overload", "overload-stop"].includes(frame?.event?.type)) {
      stream = "sampled";
      return;
    }
    const headers = frame?.event?.request?.headers;
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) return;
    const markers = Object.entries(headers).filter(([name]) => name.toLowerCase() === header);
    for (const [, value] of markers) {
      if (typeof value !== "string") continue;
      const slot = slots.get(value);
      if (markers.length === 1 && slot) {
        slot.evidence = slot.evidence === undefined ? matchingWorker(frame, slot, worker, origin) : null;
      } else {
        for (const part of value.split(",")) {
          const ambiguous = slots.get(part.trim());
          if (ambiguous) ambiguous.evidence = null;
        }
      }
    }
  }

  function unhealthy() {
    if (observing && !intentionalClose && !["invalid", "sampled"].includes(stream)) stream = "interrupted";
  }

  async function start() {
    if (startCalled) throw refused();
    startCalled = true;
    try {
      if ((await api("GET")).length !== 0) throw refused();
    } catch (error) {
      // Only this pre-POST refusal can prove that the tail was never requested.
      await record("tail-not-started.json", { postAttempted: false });
      throw error;
    }
    await record("tail-start.json", { baseline: [] });
    checkpoint({ disposition: "tail-start-recorded" });
    const result = await api("POST", undefined, [{ method: "GET" }, { header: { key: header } }, { scriptVersion: worker.versionId }]);
    const id = result?.id;
    if (typeof id !== "string" || !idPattern.test(id)) throw refused();
    const expiresAt = readExpiry(result.expires_at);
    await record("tail-owned.json", { id, expiresAt });
    checkpoint({ disposition: "tail-acknowledged", idSha256: sha256(id), expiresAt });
    expiry = Date.parse(expiresAt);
    if (!expiresAt || expiry <= Date.now()) throw refused();
    socket = connect(requireSocketUrl(result.url), protocol);
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", onMessage);
    socket.addEventListener("error", unhealthy);
    socket.addEventListener("close", unhealthy);
    if (!await socketEvent(socket, "open", 5000) || stream !== "unready" || socket.protocol !== protocol) throw refused();
    socket.send(JSON.stringify({ debug: false }));
    stream = "ready";
    checkpoint({ disposition: "tail-ready", idSha256: sha256(id), expiresAt });
  }

  function mark(headers, path, profile) {
    const marker = randomUUID();
    const copy = new Headers(headers);
    copy.set(header, marker);
    slots.set(marker, { path, profile });
    return { marker, headers: copy };
  }

  function currentStream() {
    return observing && stream === "ready" && expiry <= Date.now() ? "expired" : stream;
  }

  function streamEvidence() {
    return { stream: currentStream(), framesObserved: frames };
  }

  function finishWindow() {
    stream = currentStream();
    observing = false;
  }

  function observation(marker) {
    if (currentStream() !== "ready") return { disposition: "inconclusive" };
    const evidence = slots.get(marker)?.evidence;
    return evidence === undefined ? { disposition: "unobserved" }
      : evidence === null ? { disposition: "ambiguous" } : evidence;
  }

  async function closeSocket() {
    intentionalClose = true;
    if (!socket || socket.readyState === 3) return true;
    const closed = socketEvent(socket, "close", 2000);
    socket.close();
    return await closed && socket.readyState === 3;
  }

  async function closeTail({ requireStart }) {
    const noStart = await readRecord("tail-not-started.json");
    const startRecord = await readRecord("tail-start.json");
    const owned = await readRecord("tail-owned.json");
    const deleting = await readRecord("tail-delete.json");
    if (noStart) {
      const contradictsNoStart = requireStart || startRecord || owned || deleting || socket;
      const proofIntact = isDeepStrictEqual(noStart, { binding, postAttempted: false });
      return { disposition: proofIntact && !contradictsNoStart ? "not-started" : "unconfirmed" };
    }
    if (!startRecord) return { disposition: "unconfirmed" };
    if (!isDeepStrictEqual(startRecord.baseline, [])) throw refused();
    if (!owned) {
      if (!deleting) await api("GET");
      return { disposition: "unconfirmed" };
    }
    const { id, expiresAt } = owned;
    if (typeof id !== "string" || !idPattern.test(id) || (expiresAt !== null && readExpiry(expiresAt) !== expiresAt)) throw refused();
    const details = { idSha256: sha256(id), expiresAt };
    if (deleting && deleting.id !== id) return { ...details, disposition: "unconfirmed" };
    try {
      const inventory = await api("GET");
      if (!inventory.includes(id)) return { ...details, disposition: "absent" };
      if (deleting) return { ...details, disposition: "unconfirmed" };
      await record("tail-delete.json", { id });
      let deleteConfirmed = false;
      try {
        await api("DELETE", id);
        deleteConfirmed = true;
      } catch { /* The complete list determines whether the owned session is absent. */ }
      const absent = !(await api("GET")).includes(id);
      return { ...details, deleteConfirmed, disposition: absent ? "absent" : "unconfirmed" };
    } catch {
      return { ...details, disposition: "unconfirmed" };
    }
  }

  return { start, mark, observation, waitForEvents: () => wait(1500), stream: currentStream, streamEvidence,
    finishWindow, closeSocket, closeTail };
}
