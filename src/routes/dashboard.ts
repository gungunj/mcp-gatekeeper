import type { FastifyInstance } from "fastify";
import {
  DASHBOARD_HEAD_PREFIX,
  DASHBOARD_MARKUP_MIDDLE,
  DASHBOARD_TAIL,
} from "./dashboard/markup.js";
import { DASHBOARD_CLIENT_SCRIPT } from "./dashboard/script.js";
import { DASHBOARD_CSS } from "./dashboard/styles.js";

const DASHBOARD_HTML =
  DASHBOARD_HEAD_PREFIX +
  DASHBOARD_CSS +
  DASHBOARD_MARKUP_MIDDLE +
  DASHBOARD_CLIENT_SCRIPT +
  DASHBOARD_TAIL;

/**
 * Serves the optional API-first Gateway Dashboard UI at GET /dashboard.
 */
export function registerDashboardRoute(app: FastifyInstance): void {
  app.get("/dashboard", async (_request, reply) => {
    return reply.code(200).header("content-type", "text/html; charset=utf-8").send(DASHBOARD_HTML);
  });
}
