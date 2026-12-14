import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MCP-Gatekeeper Dashboard",
  description:
    "Interactive Operations Console for MCP-Gatekeeper — Approvals, Flight Recorder, MCP Playground, FTS5 Artifacts, Dynamic Policies, Audit & OTel",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem("gk_theme");if(t==="light"||t==="dark"){document.documentElement.setAttribute("data-theme",t);}}catch(e){}`,
          }}
        />
      </head>
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
