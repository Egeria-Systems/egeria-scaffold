import { serverHealthRouteDependencies } from "@/src/composition/server-health";
import { createHealthRoute } from "@/src/delivery/health-route";

export const GET = createHealthRoute(serverHealthRouteDependencies);
