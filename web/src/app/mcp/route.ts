import type { NextRequest } from "next/server";
import { proxyToGateway } from "@/lib/gateway-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  return proxyToGateway(request, "/mcp");
}

export async function GET(request: NextRequest): Promise<Response> {
  return proxyToGateway(request, "/mcp");
}
