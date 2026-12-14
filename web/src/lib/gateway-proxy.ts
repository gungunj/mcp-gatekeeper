import type { NextRequest } from "next/server";

export function getGatewayBaseUrl(): string {
  return (process.env.GATEWAY_API_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
}

const FORWARD_HEADERS = [
  "authorization",
  "content-type",
  "x-api-key",
  "idempotency-key",
  "x-trace-id",
  "accept",
];

/**
 * Runtime HTTP proxy to the Fastify Gateway so GATEWAY_API_URL is resolved
 * at request time (supporting build-once, run-anywhere standalone deployments).
 */
export async function proxyToGateway(
  request: NextRequest,
  targetPath: string,
): Promise<Response> {
  const qs = request.nextUrl.searchParams.toString();
  const targetUrl = `${getGatewayBaseUrl()}${targetPath}${qs ? `?${qs}` : ""}`;

  const headers = new Headers();
  for (const name of FORWARD_HEADERS) {
    const val = request.headers.get(name);
    if (val) headers.set(name, val);
  }

  const hasBody = !["GET", "HEAD"].includes(request.method.toUpperCase());
  const body = hasBody ? await request.arrayBuffer() : undefined;

  try {
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers,
      body: body && body.byteLength > 0 ? body : undefined,
      cache: "no-store",
      signal: request.signal,
    });

    const respHeaders = new Headers();
    const ct = upstream.headers.get("content-type");
    if (ct) respHeaders.set("content-type", ct);
    const trace = upstream.headers.get("x-trace-id");
    if (trace) respHeaders.set("x-trace-id", trace);

    return new Response(upstream.body, {
      status: upstream.status,
      headers: respHeaders,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return new Response(
      JSON.stringify({
        error: "GATEWAY_UNREACHABLE",
        message: `Failed to reach gateway at ${getGatewayBaseUrl()}: ${msg}`,
      }),
      {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8" },
      },
    );
  }
}
