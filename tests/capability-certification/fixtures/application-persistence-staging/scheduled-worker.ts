import type { D1Database, ScheduledController } from "@cloudflare/workers-types";
import { matchesApplicationDatabaseTarget } from "../configuration/application-database.ts";
import { readCompiledApplicationEnvironment } from "../configuration/application-environment.ts";

type ScheduledEnvironment = {
  APPLICATION_ENVIRONMENT?: string;
  APPLICATION_DATABASE_ENVIRONMENT?: string;
  D1_SCHEDULED_EPOCH?: string;
  APP_DB?: D1Database;
};

export default {
  fetch(): Response {
    return new Response(null, { status: 404 });
  },
  async scheduled(controller: Pick<ScheduledController, "cron" | "scheduledTime">, environment: ScheduledEnvironment): Promise<void> {
    const compiled = readCompiledApplicationEnvironment();
    if (!compiled.ok || compiled.value !== "staging" || !matchesApplicationDatabaseTarget(
      compiled.value, environment.APPLICATION_ENVIRONMENT, environment.APPLICATION_DATABASE_ENVIRONMENT,
    )) throw new Error("D1_SCHEDULED_TARGET_REFUSED");

    const scheduledTime = controller.scheduledTime;
    const scheduledMinute = Math.floor(scheduledTime / 60_000) * 60_000;
    const slot = new Date(scheduledMinute);
    const cron = `${slot.getUTCMinutes()} ${slot.getUTCHours()} ${slot.getUTCDate()} ${slot.getUTCMonth() + 1} *`;
    if (!Number.isSafeInteger(scheduledTime) || String(scheduledMinute) !== environment.D1_SCHEDULED_EPOCH || controller.cron !== cron) {
      throw new Error("D1_SCHEDULED_SLOT_REFUSED");
    }
    if (environment.APP_DB == null || typeof environment.APP_DB.prepare !== "function") {
      throw new Error("D1_SCHEDULED_BINDING_MISSING");
    }
    const witness = await environment.APP_DB.prepare(
      "SELECT marker FROM staging_validation_witness WHERE id = ?",
    ).bind(1).first<{ marker: string }>();
    if (witness?.marker !== "synthetic-stage-validation") throw new Error("D1_SCHEDULED_WITNESS_MISMATCH");
    console.log(JSON.stringify({ event: "D1_SCHEDULED_WITNESS_PASSED", scheduledTime }));
  },
};
