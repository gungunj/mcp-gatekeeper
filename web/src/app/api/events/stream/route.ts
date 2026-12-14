import type { NextRequest } from "next/server";
import { getGatewayBaseUrl } from "@/lib/gateway-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streaming SSE proxy to the Fastify Gateway so Next.js never buffers
 * Server-Sent Events from `/api/events/stream` and resolves GATEWAY_API_URL at runtime.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const qs = request.nextUrl.searchParams.toString();
  const target = `${getGatewayBaseUrl()}/api/events/stream${qs ? `?${qs}` : ""}`;
  const auth = request.headers.get("authorization");

  const upstream = await fetch(target, {
    headers: auth ? { authorization: auth } : undefined,
    signal: request.signal,
    cache: "no-store",
  });

  if (!upstream.ok || !upstream.body) {
    const body = await upstream.text().catch(() => "");
    return new Response(body, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") || "application/json" },
    });
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
