import assert from "node:assert/strict";
import test from "node:test";

let createCalendlyPopupTraffic;
try {
  ({ createCalendlyPopupTraffic } = await import("./fixtures/booking-calendly-provider/provider-traffic.ts"));
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !error.message.includes("/provider-traffic.ts")) throw error;
}

const event = new URL("https://calendly.com/test-profile/isolated-event");
const eventId = "11111111-2222-4333-8444-555555555555";
const linkId = "sample-scheduling-link";
const initial = new URL("/api/booking/initial_settings", event);
const lookup = new URL("/api/booking/event_types/lookup?profile_slug=test-profile&event_type_slug=isolated-event", event);
const availability = new URL("/api/booking/event_types/" + eventId + "/calendar/range", event);
availability.search = new URLSearchParams({
  scheduling_link_uuid: linkId, timezone: "Etc/UTC", diagnostics: "false",
  range_start: "2026-12-07", range_end: "2026-12-31T23:59:59Z",
}).toString();

const lookupBody = {
  uuid: eventId,
  slug: "isolated-event",
  profile: { slug: "test-profile" },
  scheduling_link: { uid: linkId, url: "https://calendly.com/d/" + linkId },
};
const rangeBody = { days: [
  { date: "2026-12-11", status: "available" },
  { date: "2026-12-14", status: "available" },
  { date: "2026-12-05", status: "available" },
  { date: "2026-12-21", status: "unavailable" },
  { date: "2027-01-01", status: "available" },
] };

function harness() {
  assert.equal(typeof createCalendlyPopupTraffic, "function", "The popup has no scoped provider traffic adapter.");
  const calls = [];
  const output = [];
  const fulfillments = [];
  const topLevel = { url: () => event.href, parentFrame: () => null };
  const acceptedFrame = { url: () => event.href + "?month=2026-12", parentFrame: () => topLevel };
  let currentResponse;
  const request = {
    async newContext(storage) {
      return {
        async get(url, options) {
          calls.push({ url, storage, options });
          const { status = 200, contentType = "application/json", body = {} } = currentResponse;
          return {
            status: () => status,
            headers: () => ({ "content-type": contentType, "set-cookie": "synthetic_provider_cookie=unwanted" }),
            json: async () => body,
            body: async () => Buffer.from(JSON.stringify(body)),
          };
        },
        async dispose() { output.push("dispose"); },
      };
    },
  };
  const traffic = createCalendlyPopupTraffic(event, request);
  async function run(url, {
    frame = acceptedFrame, boundFrame = acceptedFrame, method = "GET", navigation = false, response,
  } = {}) {
    currentResponse = response ?? {};
    return traffic.handle({
      request: () => ({
        url: () => url.href, method: () => method, frame: () => frame,
        isNavigationRequest: () => navigation, resourceType: () => "xhr",
        headers: () => ({
          accept: "application/json", "user-agent": "Synthetic Chromium", "accept-language": "en-US",
          "x-requested-with": "XMLHttpRequest", cookie: "site=synthetic", authorization: "Bearer synthetic",
          "cf-access-client-id": "synthetic-access", "cf-access-client-secret": "synthetic-secret",
        }),
      }),
      async abort() { output.push("abort"); },
      async fulfill(options) { output.push("fulfill"); fulfillments.push(options); },
    }, boundFrame);
  }
  return { run, calls, output, fulfillments, traffic, topLevel };
}

function changeParameter(url, name, value) {
  const changed = new URL(url);
  changed.searchParams.set(name, value);
  return changed;
}

test("the owned popup reads only three anonymous resources and keeps dates from the admitted result", async () => {
  const { run, calls, output, traffic } = harness();
  assert.equal(await run(availability), false);
  assert.equal(await run(initial), true);
  assert.equal(await run(lookup, { response: { body: lookupBody } }), true);
  assert.equal(await run(availability, { response: { body: rangeBody } }), true);
  for (const url of [initial, lookup, availability]) assert.equal(await run(url), false);

  assert.deepEqual(calls.map(call => call.url), [initial.href, lookup.href, availability.href]);
  for (const call of calls) {
    assert.deepEqual(call.storage, { storageState: { cookies: [], origins: [] } });
    assert.equal(call.options.maxRedirects, 0);
    assert.equal(call.options.maxRetries, 0);
    assert.deepEqual(call.options.headers, {
      Accept: "application/json", Referer: event.href, "User-Agent": "Synthetic Chromium",
      "Accept-Language": "en-US", "X-Requested-With": "XMLHttpRequest",
    });
  }
  assert.deepEqual(output, ["fulfill", "dispose", "fulfill", "dispose", "fulfill", "dispose"]);
  assert.deepEqual(traffic.calendar, { month: "2026-12", availableDays: ["2026-12-11", "2026-12-14"] });
});

test("another frame, navigation, writes, different pages and ambiguous lookup parameters stay refused", async () => {
  const { run, calls, topLevel } = harness();
  const wrongPage = { url: () => new URL("./different", event).href, parentFrame: () => topLevel };
  const duplicate = new URL(lookup);
  duplicate.searchParams.append("profile_slug", "test-profile");
  for (const [target, options] of [
    [initial, { frame: topLevel }], [initial, { frame: topLevel, boundFrame: topLevel }],
    [initial, { frame: wrongPage, boundFrame: wrongPage }], [initial, { method: "POST" }],
    [initial, { navigation: true }], [new URL(initial.href + "?unexpected=1")],
    [new URL("/api/booking/initial_settings", "https://other.invalid")],
    [changeParameter(lookup, "profile_slug", "foreign-profile")], [duplicate],
  ]) assert.equal(await run(target, options), false);
  assert.deepEqual(calls, []);
});

test("the initial calendar range requires its verified event, link, timezone and five fields", async () => {
  const { run, calls, traffic } = harness();
  assert.equal(await run(lookup, { response: { body: lookupBody } }), true);
  const duplicate = new URL(availability);
  duplicate.searchParams.append("range_start", "2026-12-07");
  const wrongEvent = new URL(availability.href.replace(eventId, "22222222-3333-4444-8555-666666666666"));
  const wrongMonth = { url: () => event.href + "?month=2027-01", parentFrame: () => ({}) };
  for (const target of [
    wrongEvent, duplicate, changeParameter(availability, "timezone", "America/New_York"),
    changeParameter(availability, "diagnostics", "true"), changeParameter(availability, "range_end", "2027-01-01"),
    changeParameter(availability, "range_start", "2026-12-32"), changeParameter(availability, "range_end", "2026-12-06"),
    changeParameter(availability, "scheduling_link_uuid", "another-event-link"),
    changeParameter(availability, "language", "en"),
  ]) assert.equal(await run(target), false);
  assert.equal(await run(availability, { frame: wrongMonth, boundFrame: wrongMonth }), false);
  assert.deepEqual(calls.map(call => call.url), [lookup.href]);
  assert.equal(traffic.calendar, undefined);
});

test("a mismatched link, redirect or wrong-media response cannot grant calendar evidence or a retry", async () => {
  const first = harness();
  assert.equal(await first.run(lookup, { response: {
    body: { ...lookupBody, scheduling_link: { ...lookupBody.scheduling_link, url: "https://calendly.com/d/different-link/isolated-event" } },
  } }), true);
  assert.equal(await first.run(availability), false);
  assert.equal(await first.run(lookup, { response: { body: lookupBody } }), false);
  assert.equal(first.traffic.calendar, undefined);
  for (const response of [{ status: 302 }, { contentType: "text/html" }]) {
    const rejected = harness();
    assert.equal(await rejected.run(lookup, { response: { body: lookupBody } }), true);
    assert.equal(await rejected.run(availability, { response }), true);
    assert.equal(await rejected.run(availability, { response: { body: rangeBody } }), false);
    assert.deepEqual(rejected.output, ["fulfill", "dispose", "abort", "dispose"]);
    assert.equal(rejected.traffic.calendar, undefined);
  }
});

test("the event identity and scheduling link must be associated in the exact owned lookup envelope", async () => {
  const { scheduling_link: link, ...identity } = lookupBody;
  for (const body of [
    { ...identity, data: { scheduling_link: link } },
    { ...lookupBody, slug: undefined },
    { ...lookupBody, slug: "another-event", resource: identity },
    { ...lookupBody, profile: { slug: "another-profile" } },
    { ...lookupBody, uuid: undefined, event_type: { uuid: eventId, slug: identity.slug } },
  ]) {
    const { run, calls, traffic } = harness();
    assert.equal(await run(lookup, { response: { body } }), true);
    assert.equal(await run(availability), false);
    assert.deepEqual(calls.map(call => call.url), [lookup.href]);
    assert.equal(traffic.calendar, undefined);
  }
});

test("unavailable rows and unclassified spots cannot prove an available date", async () => {
  const { run, traffic } = harness();
  assert.equal(await run(lookup, { response: { body: lookupBody } }), true);
  assert.equal(await run(availability, { response: { body: { days: [
    { date: "2026-12-11", status: "unavailable", spots: [{ status: "available" }] },
    { date: "2026-12-14", spots: [{ status: "unavailable" }] },
  ] } } }), true);
  assert.deepEqual(traffic.calendar, { month: "2026-12", availableDays: [] });
  const unclassified = harness();
  assert.equal(await unclassified.run(lookup, { response: { body: lookupBody } }), true);
  assert.equal(await unclassified.run(availability, { response: { body: { data: rangeBody } } }), true);
  assert.deepEqual(unclassified.traffic.calendar, { month: "2026-12", availableDays: [] });
});

test("scoped JSON responses are fulfilled without including provider cookies", async () => {
  const { run, fulfillments } = harness();
  const body = { id: "synthetic-initialization" };
  assert.equal(await run(initial, { response: { body } }), true);
  assert.equal(fulfillments.length, 1);
  assert.equal(fulfillments[0].response, undefined);
  assert.equal(fulfillments[0].headers?.["set-cookie"], undefined);
  assert.equal(fulfillments[0].contentType, "application/json");
  assert.deepEqual(JSON.parse(fulfillments[0].body), body);
});
