import type { OutboxEventRecord } from "./dispatcher.js";

export type WebhookFormat = "generic" | "slack" | "feishu" | "dingtalk";

function str(value: unknown, fallback = "-"): string {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function buildSummaryFields(event: OutboxEventRecord) {
  const p = event.payload;
  const server = str(p.serverName, "");
  const tool = str(p.toolName, "");
  const fullTool = server && tool ? `${server}__${tool}` : str(p.tool, "-");
  return {
    eventType: event.eventType,
    tenantId: event.tenantId,
    approvalId: str(p.approvalId, event.aggregateId),
    jobId: str(p.jobId),
    tool: fullTool,
    policyRule: str(p.policyRule),
    decision: str(p.decision),
    decidedBy: str(p.decidedBy),
    traceId: str(p.traceId),
  };
}

function buildHeadline(event: OutboxEventRecord): string {
  const f = buildSummaryFields(event);
  if (event.eventType === "approval.requested") {
    return `[MCP-Gatekeeper] Approval Required: ${f.tool}`;
  }
  if (event.eventType === "approval.expired") {
    return `[MCP-Gatekeeper] Approval Expired: ${f.approvalId}`;
  }
  if (event.eventType === "approval.decided") {
    return `[MCP-Gatekeeper] Approval ${f.decision}: ${f.approvalId}`;
  }
  return `[MCP-Gatekeeper] ${event.eventType}`;
}

/**
 * Format an outbox event payload for generic JSON webhooks or native IM bots
 * (Slack Block Kit, Feishu Interactive Card, DingTalk Markdown).
 */
export function formatWebhookPayload(
  format: WebhookFormat,
  event: OutboxEventRecord,
): Record<string, unknown> {
  if (format === "generic") {
    return event.payload;
  }

  const f = buildSummaryFields(event);
  const headline = buildHeadline(event);

  if (format === "slack") {
    return {
      text: headline,
      blocks: [
        {
          type: "header",
          text: { type: "plain_text", text: headline.slice(0, 150) },
        },
        {
          type: "section",
          fields: [
            { type: "mrkdwn", text: `*Event:*\n\`${f.eventType}\`` },
            { type: "mrkdwn", text: `*Tenant:*\n\`${f.tenantId}\`` },
            { type: "mrkdwn", text: `*Tool:*\n\`${f.tool}\`` },
            { type: "mrkdwn", text: `*Policy Rule:*\n\`${f.policyRule}\`` },
            { type: "mrkdwn", text: `*Approval ID:*\n\`${f.approvalId}\`` },
            { type: "mrkdwn", text: `*Job ID:*\n\`${f.jobId}\`` },
          ],
        },
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: `Trace: \`${f.traceId}\` | Decision: \`${f.decision}\` | Reviewer: \`${f.decidedBy}\``,
            },
          ],
        },
      ],
    };
  }

  if (format === "feishu") {
    const template =
      event.eventType === "approval.requested"
        ? "orange"
        : f.decision === "APPROVED"
          ? "green"
          : "red";
    return {
      msg_type: "interactive",
      card: {
        header: {
          template,
          title: { tag: "plain_text", content: headline },
        },
        elements: [
          {
            tag: "markdown",
            content: [
              `**Event:** \`${f.eventType}\``,
              `**Tenant:** \`${f.tenantId}\``,
              `**Tool:** \`${f.tool}\``,
              `**Policy Rule:** \`${f.policyRule}\``,
              `**Approval ID:** \`${f.approvalId}\``,
              `**Job ID:** \`${f.jobId}\``,
              `**Trace ID:** \`${f.traceId}\``,
            ].join("\n"),
          },
        ],
      },
    };
  }

  // dingtalk
  return {
    msgtype: "markdown",
    markdown: {
      title: headline,
      text: [
        `### ${headline}`,
        `- **Event**: \`${f.eventType}\``,
        `- **Tenant**: \`${f.tenantId}\``,
        `- **Tool**: \`${f.tool}\``,
        `- **Policy Rule**: \`${f.policyRule}\``,
        `- **Approval ID**: \`${f.approvalId}\``,
        `- **Job ID**: \`${f.jobId}\``,
        `- **Trace ID**: \`${f.traceId}\``,
      ].join("\n"),
    },
  };
}
