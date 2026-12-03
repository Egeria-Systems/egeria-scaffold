import { Cause, Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BuildInformationReader,
  BuildInformationUnavailable,
} from "@/src/application/build-information-reader";
import { ApplicationEnvironmentInvalid, type HealthReport } from "@/src/application/health";
import { createRequestContext, type RequestContext } from "@/src/application/request-context";
import { composeHealth } from "@/src/composition/server-health";
import { createHealthRoute } from "@/src/delivery/health-route";
import type { BuildInformation } from "@/src/domain/build-information";
import { buildInformationReaderLayer } from "@/src/infrastructure/memory/build-information-reader";

const requestId = "b2eb71ea-29a7-4c3d-8cfb-c275356ad015";
const releaseId = "ccbf0677-7e15-4a7e-99a7-770f4c122634";
const request = () => new Request("https://example.com/api/health", {
  headers: { "x-request-id": "untrusted-client-identity" },
});

function dependencies(readerLayer: Layer.Layer<BuildInformationReader>) {
  const readRuntimeEnvironment = vi.fn(async (): Promise<unknown> => "staging");
  return {
    readerLayer,
    readRuntimeEnvironment,
    readHealth: (context: RequestContext) => composeHealth(context, readerLayer, readRuntimeEnvironment),
    randomUUID: vi.fn(() => requestId),
    now: vi.fn(() => new Date("2026-09-05T12:34:56.789Z")),
    reportError: vi.fn<(error: unknown) => void | Promise<void>>(),
  };
}

function failureLayer(reasons: ReadonlyArray<Cause.Reason<unknown>>) {
  // Deliberately inject failures outside the declared channel to test runtime containment.
  const failure = Effect.failCause(Cause.fromReasons(reasons)) as Effect.Effect<
    never,
    BuildInformationUnavailable
  >;
  return Layer.succeed(BuildInformationReader, { read: () => failure });
}

async function expectResponse(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  const text = await response.text();
  expect(JSON.parse(text)).toEqual(body);
  expect(text).not.toContain("private-");
  expect(text).not.toContain("untrusted-client-identity");
  expect(text).not.toContain("stack");
  expect(text).not.toContain("cause");
}

function completionSignal() {
  let resolve: () => void = () => { throw new Error("Completion signal is not initialized"); };
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

async function withinDeadline<Value>(observation: Promise<Value>, description: string): Promise<Value> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      observation,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), 1_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_APPLICATION_ENVIRONMENT", "staging"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("application environment health guard", () => {
  it("keeps runtime acquisition lazy until the composed effect runs", async () => {
    const options = dependencies(Layer.succeed(BuildInformationReader, { read: () => Effect.succeed({}) }));
    const program = composeHealth(createRequestContext(options), options.readerLayer, options.readRuntimeEnvironment);
    expect(options.readRuntimeEnvironment).not.toHaveBeenCalled();
    await Effect.runPromise(program);
    expect(options.readRuntimeEnvironment).toHaveBeenCalledOnce();
  });

  it.each([
    [Cause.makeFailReason(new ApplicationEnvironmentInvalid()), Cause.makeFailReason(new BuildInformationUnavailable())],
    [Cause.makeFailReason(new ApplicationEnvironmentInvalid()), Cause.makeFailReason("private-unknown")],
  ])("preserves unexpected-failure treatment for mixed environment causes", async (...reasons) => {
    const options = dependencies(failureLayer(reasons));
    await expectResponse(await createHealthRoute(options)(request()), 500, { status: "error", requestId, error: { code: "unexpected" } });
    expect(options.reportError).toHaveBeenCalledOnce();
  });

  it.each([undefined, "", "private-invalid-target", "production", "development", null, 42])("refuses runtime target %j before acquiring or executing the reader", async (runtimeTarget) => {
    const acquire = vi.fn();
    const read = vi.fn(() => Effect.succeed({ releaseId }));
    const readerLayer = Layer.effect(BuildInformationReader, Effect.sync(() => {
      acquire();
      return { read };
    }));
    const options = dependencies(readerLayer);
    options.readRuntimeEnvironment.mockResolvedValue(runtimeTarget);

    await expectResponse(await createHealthRoute(options)(request()), 503, {
      status: "unavailable", requestId, error: { code: "application-environment-invalid" },
    });
    expect(options.readRuntimeEnvironment).toHaveBeenCalledOnce();
    expect(acquire).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it("contains runtime target acquisition failure before acquiring the reader", async () => {
    const acquire = vi.fn();
    const read = vi.fn(() => Effect.succeed({}));
    const options = dependencies(Layer.effect(BuildInformationReader, Effect.sync(() => { acquire(); return { read }; })));
    options.readRuntimeEnvironment.mockRejectedValue(new Error("private-provider-detail"));
    await expectResponse(await createHealthRoute(options)(request()), 503, {
      status: "unavailable", requestId, error: { code: "application-environment-invalid" },
    });
    expect(acquire).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it.each([undefined, "private-malformed-build"])("refuses invalid compiled target %j before runtime acquisition", async (compiledTarget) => {
    vi.stubEnv("NEXT_PUBLIC_APPLICATION_ENVIRONMENT", compiledTarget);
    const read = vi.fn(() => Effect.succeed({}));
    const options = dependencies(Layer.succeed(BuildInformationReader, { read }));
    await expectResponse(await createHealthRoute(options)(request()), 503, {
      status: "unavailable", requestId, error: { code: "application-environment-invalid" },
    });
    expect(options.readRuntimeEnvironment).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it.each(["development", "staging", "production"])("acquires and executes the reader exactly once for matching %s", async (target) => {
    vi.stubEnv("NEXT_PUBLIC_APPLICATION_ENVIRONMENT", target);
    const acquire = vi.fn();
    const read = vi.fn(() => Effect.succeed({ releaseId }));
    const options = dependencies(Layer.effect(BuildInformationReader, Effect.sync(() => { acquire(); return { read }; })));
    options.readRuntimeEnvironment.mockResolvedValue(target);
    await expectResponse(await createHealthRoute(options)(request()), 200, { status: "ok", requestId, build: { releaseId } });
    expect(options.readRuntimeEnvironment).toHaveBeenCalledOnce();
    expect(acquire).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(options.reportError).not.toHaveBeenCalled();
  });
});

describe("health delivery", () => {
  it.each<BuildInformation>([{}, { releaseId }])("returns a bounded success response with build %j", async (build) => {
    const read = vi.fn(() => Effect.succeed(Object.freeze(build)));
    const options = dependencies(Layer.succeed(BuildInformationReader, { read }));

    const response = await createHealthRoute(options)(request());

    await expectResponse(response, 200, { status: "ok", requestId, build });
    expect(read).toHaveBeenCalledOnce();
    expect(options.randomUUID).toHaveBeenCalledOnce();
    expect(options.now).toHaveBeenCalledOnce();
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it("returns a sanitized unavailable response for the memory adapter typed failure", async () => {
    const options = dependencies(buildInformationReaderLayer(new BuildInformationUnavailable()));
    const response = await createHealthRoute(options)(request());

    await expectResponse(response, 503, {
      status: "unavailable", requestId, error: { code: "build-information-unavailable" },
    });
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it.each([
    new ApplicationEnvironmentInvalid(),
    new BuildInformationUnavailable(),
  ])("accepts repeated `$code` typed reasons as unavailable", async (failure) => {
    const options = dependencies(failureLayer([
      Cause.makeFailReason(failure),
      Cause.makeFailReason(failure),
    ]));

    await expectResponse(await createHealthRoute(options)(request()), 503, {
      status: "unavailable", requestId, error: { code: failure.code },
    });
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it.each(["defect first", "defect last"])("gives any defect priority over interruption and typed failure: %s", async (order) => {
    const firstDefect = new Error("private-first-defect");
    const secondDefect = new Error("private-second-defect");
    const defects = [Cause.makeDieReason(firstDefect), Cause.makeDieReason(secondDefect)];
    const remaining = [
      Cause.makeFailReason(new ApplicationEnvironmentInvalid()),
      Cause.makeFailReason(new BuildInformationUnavailable()),
      Cause.makeInterruptReason(),
      Cause.makeFailReason("private-unrecognized-failure"),
    ];
    const reasons = order === "defect first" ? [...defects, ...remaining] : [...remaining, ...defects];
    const options = dependencies(failureLayer(reasons));

    await expectResponse(await createHealthRoute(options)(request()), 500, {
      status: "error", requestId, error: { code: "unexpected" },
    });
    expect(options.reportError).toHaveBeenCalledExactlyOnceWith(firstDefect);
  });

  it.each<[string, ReadonlyArray<Cause.Reason<unknown>>]>([
    ["environment failure with interruption", [Cause.makeFailReason(new ApplicationEnvironmentInvalid()), Cause.makeInterruptReason()]],
    ["interruption alone", [Cause.makeInterruptReason()]],
    ["typed failure first", [Cause.makeFailReason(new BuildInformationUnavailable()), Cause.makeInterruptReason()]],
    ["typed failure last", [Cause.makeInterruptReason(), Cause.makeFailReason(new BuildInformationUnavailable())]],
    ["unrecognized failure", [Cause.makeFailReason("private-unrecognized-failure"), Cause.makeInterruptReason()]],
  ])("propagates a native abort without a response or report for %s", async (_description, reasons) => {
    const options = dependencies(failureLayer(reasons));
    const result = await createHealthRoute(options)(request()).catch((error: unknown) => error);

    expect(result).toBeInstanceOf(DOMException);
    expect(result).toHaveProperty("name", "AbortError");
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it.each<[string, ReadonlyArray<Cause.Reason<unknown>>]>([
    ["unrecognized failure", [Cause.makeFailReason("private-unrecognized-failure")]],
    ["typed failure followed by unknown", [Cause.makeFailReason(new BuildInformationUnavailable()), Cause.makeFailReason("private-unknown")]],
    ["unknown followed by typed failure", [Cause.makeFailReason("private-unknown"), Cause.makeFailReason(new BuildInformationUnavailable())]],
    ["empty cause", []],
  ])("contains %s as an unexpected failure", async (_description, reasons) => {
    const options = dependencies(failureLayer(reasons));

    await expectResponse(await createHealthRoute(options)(request()), 500, {
      status: "error", requestId, error: { code: "unexpected" },
    });
    expect(options.reportError).toHaveBeenCalledOnce();
  });

  it.each(["throw", "reject"])("contains reporter %s while retaining the sanitized response", async (mode) => {
    const defect = new Error("private-original-defect");
    const options = dependencies(failureLayer([Cause.makeDieReason(defect)]));
    const reportingError = new Error("private-reporting-error");
    if (mode === "throw") options.reportError.mockImplementation(() => { throw reportingError; });
    else options.reportError.mockRejectedValue(reportingError);

    await expectResponse(await createHealthRoute(options)(request()), 500, {
      status: "error", requestId, error: { code: "unexpected" },
    });
    expect(options.reportError).toHaveBeenCalledExactlyOnceWith(defect);
  });

  it("contains a synchronous reader defect without leaking its details", async () => {
    const defect = new Error("private-reader-defect");
    const read = vi.fn(() => { throw defect; });
    const options = dependencies(Layer.succeed(BuildInformationReader, { read }));

    await expectResponse(await createHealthRoute(options)(request()), 500, {
      status: "error", requestId, error: { code: "unexpected" },
    });
    expect(read).toHaveBeenCalledOnce();
    expect(options.reportError).toHaveBeenCalledExactlyOnceWith(defect);
  });

  it("does no context or reader work for an already-aborted request", async () => {
    const controller = new AbortController();
    controller.abort();
    const execute = vi.fn();
    const options = {
      readHealth: vi.fn(() => Effect.sync(() => {
        execute();
        return { status: "ok" as const, requestId, build: {} };
      })),
      randomUUID: vi.fn(() => requestId),
      now: vi.fn(() => new Date("2026-09-05T12:34:56.789Z")),
      reportError: vi.fn<(error: unknown) => void | Promise<void>>(),
    };
    const abortedRequest = new Request("https://example.com/api/health", { signal: controller.signal });

    const result = await createHealthRoute(options)(abortedRequest).catch((error: unknown) => error);

    expect(result).toBeInstanceOf(DOMException);
    expect(result).toHaveProperty("name", "AbortError");
    expect(options.randomUUID).not.toHaveBeenCalled();
    expect(options.now).not.toHaveBeenCalled();
    expect(options.readHealth).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it("interrupts one running health Effect through the supplied Request signal", async () => {
    const started = completionSignal();
    const held = completionSignal();
    const finalized = completionSignal();
    const execute = vi.fn(started.resolve);
    const finalize = vi.fn(finalized.resolve);
    const complete = vi.fn(() => ({ status: "ok" as const, requestId, build: {} }));
    const options = {
      readHealth: vi.fn(() => Effect.sync(execute).pipe(
        Effect.andThen(Effect.promise(() => held.promise)),
        Effect.map(complete),
        Effect.onInterrupt(() => Effect.sync(finalize)),
      )),
      randomUUID: () => requestId,
      now: () => new Date("2026-09-05T12:34:56.789Z"),
      reportError: vi.fn<(error: unknown) => void | Promise<void>>(),
    };
    const controller = new AbortController();
    const activeRequest = new Request("https://example.com/api/health", { signal: controller.signal });
    const outcome = createHealthRoute(options)(activeRequest).catch((error: unknown) => error);

    try {
      await withinDeadline(started.promise, "health Effect start");
      controller.abort();
      const result = await withinDeadline(outcome, "request abort");
      expect(result).toBeInstanceOf(DOMException);
      expect(result).toHaveProperty("name", "AbortError");

      await withinDeadline(finalized.promise, "health Effect interruption finalizer");
      expect(options.readHealth).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledOnce();
      expect(finalize).toHaveBeenCalledOnce();
      expect(complete).not.toHaveBeenCalled();
      expect(options.reportError).not.toHaveBeenCalled();
    } finally {
      held.resolve();
    }
  });
});

describe("supplied lazy health operation", () => {
  it("calls the supplied factory once and executes its Effect once for the generated request", async () => {
    const execute = vi.fn();
    const readHealth = vi.fn((context: RequestContext) => Effect.sync(() => {
      execute(context);
      return { status: "ok" as const, requestId: "private-operation-id", build: { releaseId, internal: "private-build-field" } };
    }));
    const options = {
      readHealth,
      randomUUID: vi.fn(() => requestId),
      now: vi.fn(() => new Date("2026-09-05T12:34:56.789Z")),
      reportError: vi.fn<(error: unknown) => void | Promise<void>>(),
    };
    const response = await createHealthRoute(options)(request());

    expect(readHealth).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      requestId, operation: "health.read", startedAt: "2026-09-05T12:34:56.789Z",
    });
    expect(readHealth.mock.calls[0]?.[0]).toBe(execute.mock.calls[0]?.[0]);
    expect(Object.isFrozen(readHealth.mock.calls[0]?.[0])).toBe(true);
    expect(options.randomUUID).toHaveBeenCalledOnce();
    expect(options.now).toHaveBeenCalledOnce();
    expect(options.reportError).not.toHaveBeenCalled();
    await expectResponse(response, 200, { status: "ok", requestId, build: { releaseId } });
  });

  it("withholds a malformed release identifier from a supplied health operation", async () => {
    const execute = vi.fn((): HealthReport => ({
      status: "ok", requestId: "private-operation-id", build: { releaseId: "private-invalid-release-id" },
    }));
    const options = {
      readHealth: vi.fn(() => Effect.sync(execute)),
      randomUUID: () => requestId,
      now: () => new Date("2026-09-05T12:34:56.789Z"),
      reportError: vi.fn<(error: unknown) => void | Promise<void>>(),
    };

    const response = await createHealthRoute(options)(request());

    expect(options.readHealth).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    expect(options.reportError).not.toHaveBeenCalled();
    await expectResponse(response, 503, {
      status: "unavailable", requestId, error: { code: "build-information-unavailable" },
    });
  });

  it.each(["build", "releaseId"] as const)("contains a throwing supplied %s getter as one reported defect", async (property) => {
    const defect = new Error("private-build-projection-defect");
    const readProperty = vi.fn((): never => { throw defect; });
    const execute = vi.fn((): HealthReport => {
      const report = { status: "ok" as const, requestId: "private-operation-id" };
      return property === "build"
        ? { ...report, get build() { return readProperty(); } }
        : { ...report, build: { get releaseId() { return readProperty(); } } };
    });
    const options = {
      readHealth: vi.fn(() => Effect.sync(execute)),
      randomUUID: () => requestId,
      now: () => new Date("2026-09-05T12:34:56.789Z"),
      reportError: vi.fn<(error: unknown) => void | Promise<void>>(),
    };

    try {
      const response = await createHealthRoute(options)(request());

      expect(options.reportError).toHaveBeenCalledExactlyOnceWith(defect);
      await expectResponse(response, 500, { status: "error", requestId, error: { code: "unexpected" } });
    } finally {
      expect(options.readHealth).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledOnce();
      expect(readProperty).toHaveBeenCalledOnce();
    }
  });

  it("reports a synchronous factory defect once and returns a bounded failure", async () => {
    const defect = new Error("private-factory-defect");
    const options = {
      readHealth: vi.fn(() => { throw defect; }),
      randomUUID: () => requestId,
      now: () => new Date("2026-09-05T12:34:56.789Z"),
      reportError: vi.fn<(error: unknown) => void | Promise<void>>(),
    };
    const response = await createHealthRoute(options)(request());

    expect(options.readHealth).toHaveBeenCalledOnce();
    expect(options.reportError).toHaveBeenCalledExactlyOnceWith(defect);
    await expectResponse(response, 500, { status: "error", requestId, error: { code: "unexpected" } });
  });
});
