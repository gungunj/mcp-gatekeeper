import path from "node:path";
import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";
const gatewayOrigin = (process.env.GATEWAY_API_URL || "http://127.0.0.1:3000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  ...(isDev
    ? {
        async rewrites() {
          return [
            { source: "/api/:path*", destination: `${gatewayOrigin}/api/:path*` },
            { source: "/mcp", destination: `${gatewayOrigin}/mcp` },
            { source: "/mcp/:path*", destination: `${gatewayOrigin}/mcp/:path*` },
            { source: "/health", destination: `${gatewayOrigin}/health` },
          ];
        },
      }
    : {
        output: "export",
      }),
  images: { unoptimized: true },
  outputFileTracingRoot: path.join(import.meta.dirname),
};

export default nextConfig;
