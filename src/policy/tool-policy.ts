export type PolicyAction = "REQUIRE_APPROVAL" | "ALLOW";

export interface ToolPolicyRule {
  /** Match a specific server name, or "*" for any server. */
  serverName: string;
  /** Exact tool name or prefix wildcard ending with "*" (e.g. "delete_*"). */
  toolPattern: string;
  /** Human-readable rule identifier recorded in `approvals.policy_rule`. */
  policyRule: string;
  /** Defaults to REQUIRE_APPROVAL when omitted. */
  action?: PolicyAction;
}

export interface StoredPolicyRule extends ToolPolicyRule {
  id: string;
  tenantId: string;
  action: PolicyAction;
  createdAt: string;
  updatedAt: string;
}

export interface PolicyEvaluation {
  requireApproval: boolean;
  policyRule: string | null;
}

export const DEFAULT_HIGH_RISK_RULES: ToolPolicyRule[] = [
  { serverName: "*", toolPattern: "drop_*", policyRule: "high_risk_destructive", action: "REQUIRE_APPROVAL" },
  { serverName: "*", toolPattern: "delete_*", policyRule: "high_risk_destructive", action: "REQUIRE_APPROVAL" },
  { serverName: "*", toolPattern: "destroy_*", policyRule: "high_risk_destructive", action: "REQUIRE_APPROVAL" },
  { serverName: "*", toolPattern: "truncate_*", policyRule: "high_risk_destructive", action: "REQUIRE_APPROVAL" },
  { serverName: "*", toolPattern: "exec_*", policyRule: "high_risk_execution", action: "REQUIRE_APPROVAL" },
  { serverName: "*", toolPattern: "write_*", policyRule: "high_risk_mutation", action: "REQUIRE_APPROVAL" },
  { serverName: "*", toolPattern: "update_*", policyRule: "high_risk_mutation", action: "REQUIRE_APPROVAL" },
  { serverName: "*", toolPattern: "create_*", policyRule: "high_risk_mutation", action: "REQUIRE_APPROVAL" },
  { serverName: "*", toolPattern: "deploy_*", policyRule: "high_risk_deployment", action: "REQUIRE_APPROVAL" },
];

function matchesPattern(value: string, pattern: string): boolean {
  const normalizedValue = value.trim().toLowerCase();
  const normalizedPattern = pattern.trim().toLowerCase();
  if (normalizedPattern === "*") return true;
  if (normalizedPattern.endsWith("*")) {
    const prefix = normalizedPattern.slice(0, -1);
    return normalizedValue.startsWith(prefix);
  }
  return normalizedValue === normalizedPattern;
}

/**
 * Evaluates whether an MCP tool invocation can execute immediately or must pause for approval.
 * Per-tenant dynamic rules take precedence over global default rules (enabling both custom blocks and overrides).
 */
export class ToolPolicyEngine {
  private readonly defaultRules: ToolPolicyRule[];

  constructor(rules: ToolPolicyRule[] = DEFAULT_HIGH_RISK_RULES) {
    this.defaultRules = [...rules];
  }

  getDefaultRules(): ToolPolicyRule[] {
    return [...this.defaultRules];
  }

  evaluate(
    serverName: string,
    toolName: string,
    tenantRules: ToolPolicyRule[] = [],
  ): PolicyEvaluation {
    // 1. Check tenant-specific hot-reloaded rules first (exact matches before wildcards)
    const orderedTenantRules = [...tenantRules].sort((a, b) => {
      const aWild = (a.serverName === "*" ? 1 : 0) + (a.toolPattern.includes("*") ? 1 : 0);
      const bWild = (b.serverName === "*" ? 1 : 0) + (b.toolPattern.includes("*") ? 1 : 0);
      return aWild - bWild;
    });

    for (const rule of orderedTenantRules) {
      if (
        matchesPattern(serverName, rule.serverName) &&
        matchesPattern(toolName, rule.toolPattern)
      ) {
        const action = rule.action ?? "REQUIRE_APPROVAL";
        return {
          requireApproval: action === "REQUIRE_APPROVAL",
          policyRule: rule.policyRule,
        };
      }
    }

    // 2. Fall back to global default high-risk rules
    for (const rule of this.defaultRules) {
      if (
        matchesPattern(serverName, rule.serverName) &&
        matchesPattern(toolName, rule.toolPattern)
      ) {
        const action = rule.action ?? "REQUIRE_APPROVAL";
        return {
          requireApproval: action === "REQUIRE_APPROVAL",
          policyRule: rule.policyRule,
        };
      }
    }

    return {
      requireApproval: false,
      policyRule: null,
    };
  }
}
