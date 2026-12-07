import type { APIRequest, Frame, Route } from "@playwright/test";

const initialSettingsPath = "/api/booking/initial_settings";
const lookupPath = "/api/booking/event_types/lookup";
const rangeFields = ["timezone", "diagnostics", "range_start", "range_end", "scheduling_link_uuid"];
const providerEventId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const providerLinkId = /^[a-z0-9]{3,16}(?:-[a-z0-9]{3,16}){2,4}$/iu;

type EventBinding = Readonly<{ eventId: string; linkId: string }>;
type ReadableDate = Readonly<{ day: string; timestamp: number }>;
type CalendarRange = Readonly<{ month: string; start: ReadableDate; end: ReadableDate }>;
type PopupRead = Readonly<{ kind: "initialization" | "lookup" }> |
  Readonly<{ kind: "availability"; range: CalendarRange }>;
type JsonRecord = Record<string, unknown>;

export type CalendlyCalendar = Readonly<{ month: string; availableDays: readonly string[] }>;

function record(value: unknown): JsonRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : undefined;
}

function acquireBinding(value: unknown, event: URL): EventBinding | undefined {
  const [profile, slug] = event.pathname.slice(1).split("/");
  const body = record(value);
  const eventId = body?.uuid;
  if (!body || body.slug !== slug || record(body.profile)?.slug !== profile ||
      typeof eventId !== "string" || !providerEventId.test(eventId)) return undefined;
  const link = record(body.scheduling_link);
  const linkId = link?.uid;
  const linkUrl = typeof link?.url === "string" ? URL.parse(link.url) : null;
  if (typeof linkId !== "string" || !providerLinkId.test(linkId) || linkUrl?.origin !== event.origin ||
      linkUrl.username || linkUrl.password ||
      linkUrl.pathname.split("/").filter(segment => segment === linkId).length !== 1) return undefined;
  return { eventId, linkId };
}

function readDate(value: unknown): ReadableDate | undefined {
  if (typeof value !== "string") return undefined;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/u.test(value);
  if (!dateOnly && !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:[.]\d{1,3})?(?:Z|[+]00:00)$/u.test(value)) {
    return undefined;
  }
  const parsed = new Date(dateOnly ? value + "T00:00:00Z" : value);
  const timestamp = parsed.getTime();
  const day = value.slice(0, 10);
  return Number.isFinite(timestamp) && parsed.toISOString().slice(0, 10) === day ? { day, timestamp } : undefined;
}

function usesUtc(value: string | null): boolean {
  if (!value) return false;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone === "UTC";
  } catch {
    return false;
  }
}

function exactCalendarRange(url: URL, frameUrl: URL, binding: EventBinding | undefined): CalendarRange | undefined {
  if (!binding || url.pathname !== "/api/booking/event_types/" + binding.eventId + "/calendar/range") return undefined;
  const query = url.searchParams;
  if (query.size !== rangeFields.length || rangeFields.some(field => query.getAll(field).length !== 1) ||
      query.get("scheduling_link_uuid") !== binding.linkId || query.get("diagnostics") !== "false" ||
      !usesUtc(query.get("timezone"))) return undefined;
  const month = frameUrl.searchParams.get("month");
  const start = readDate(query.get("range_start"));
  const end = readDate(query.get("range_end"));
  if (frameUrl.searchParams.size !== 1 || !month || !/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(month) ||
      !start || !end || start.timestamp > end.timestamp ||
      !start.day.startsWith(month + "-") || !end.day.startsWith(month + "-")) return undefined;
  return { month, start, end };
}

function selectPopupRead(url: URL, frameUrl: URL, event: URL, binding: EventBinding | undefined): PopupRead | undefined {
  if (url.origin !== event.origin || url.username || url.password || url.hash) return undefined;
  if (url.href === new URL(initialSettingsPath, event).href) return { kind: "initialization" };
  if (url.pathname === lookupPath) {
    const [profile, slug] = event.pathname.slice(1).split("/");
    if (url.searchParams.size === 2 && url.searchParams.get("profile_slug") === profile &&
        url.searchParams.get("event_type_slug") === slug) return { kind: "lookup" };
    return undefined;
  }
  const range = exactCalendarRange(url, frameUrl, binding);
  return range ? { kind: "availability", range } : undefined;
}

function readAvailability(value: unknown, range: CalendarRange): CalendlyCalendar {
  const responseDays = record(value)?.days;
  const rows = Array.isArray(responseDays) ? responseDays : [];
  const days = new Set<string>();
  for (const value of rows.slice(0, 42)) {
    const row = record(value);
    const date = readDate(row?.date);
    if (row?.status === "available" && date && date.day >= range.start.day && date.day <= range.end.day) days.add(date.day);
  }
  return { month: range.month, availableDays: [...days].sort() };
}

function anonymousHeaders(route: Route, event: URL): Record<string, string> {
  const incoming = route.request().headers();
  const headers = { Accept: incoming.accept ?? "application/json", Referer: event.href } as Record<string, string>;
  if (incoming["user-agent"]) headers["User-Agent"] = incoming["user-agent"];
  if (incoming["accept-language"]) headers["Accept-Language"] = incoming["accept-language"];
  if (incoming["x-requested-with"] === "XMLHttpRequest") headers["X-Requested-With"] = "XMLHttpRequest";
  return headers;
}

export function createCalendlyPopupTraffic(event: URL, request: APIRequest) {
  const attempted = new Set<PopupRead["kind"]>();
  let binding: EventBinding | undefined;
  let calendar: CalendlyCalendar | undefined;
  return {
    get calendar() { return calendar; },
    async handle(route: Route, frame: Frame | undefined): Promise<boolean> {
      const browserRequest = route.request();
      if (!frame || browserRequest.frame() !== frame || frame.parentFrame() === null ||
          browserRequest.method() !== "GET" || browserRequest.resourceType() !== "xhr" ||
          browserRequest.isNavigationRequest()) return false;
      const frameUrl = URL.parse(frame.url());
      const destination = URL.parse(browserRequest.url());
      if (!frameUrl || !destination || frameUrl.origin !== event.origin || frameUrl.pathname !== event.pathname ||
          frameUrl.username || frameUrl.password || frameUrl.hash) return false;
      const read = selectPopupRead(destination, frameUrl, event, binding);
      if (!read || attempted.has(read.kind)) return false;
      attempted.add(read.kind);
      let isolated: Awaited<ReturnType<APIRequest["newContext"]>> | undefined;
      try {
        isolated = await request.newContext({ storageState: { cookies: [], origins: [] } });
        const response = await isolated.get(destination.href, {
          headers: anonymousHeaders(route, event), maxRedirects: 0, maxRetries: 0, timeout: 10000,
        });
        if (response.status() !== 200 || !/^application\/json(?:;|$)/iu.test(response.headers()["content-type"] ?? "")) {
          await route.abort("blockedbyclient");
          return true;
        }
        const body = await response.body();
        if (body.length > 1024 * 1024) {
          await route.abort("blockedbyclient");
          return true;
        }
        const data: unknown = JSON.parse(body.toString("utf8"));
        if (read.kind === "lookup") binding = acquireBinding(data, event);
        if (read.kind === "availability") calendar = readAvailability(data, read.range);
        await route.fulfill({ status: 200, contentType: "application/json", body });
      } catch {
        if (read.kind === "lookup") binding = undefined;
        if (read.kind === "availability") calendar = undefined;
        await route.abort("blockedbyclient").catch(() => {});
      } finally {
        await isolated?.dispose();
      }
      return true;
    },
  };
}
