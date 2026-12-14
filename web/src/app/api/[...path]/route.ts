import type { NextRequest } from "next/server";
import { proxyToGateway } from "@/lib/gateway-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  const targetPath = `/api/${path.map(encodeURIComponent).join("/")}`;
  return proxyToGateway(request, targetPath);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
