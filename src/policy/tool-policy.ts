export interface ToolPolicyRule {
  /** Match a specific server name, or "*" for any server. */
  serverName: string;
  /** Exact tool name or prefix wildcard ending with "*" (e.g. "delete_*"). */
  toolPattern: string;
  /** Human-readable rule identifier recorded in `approvals.policy_rule`. */
  policyRule: string;
}

export interface PolicyEvaluation {
  requireApproval: boolean;
  policyRule: string | null;
}

export const DEFAULT_HIGH_RISK_RULES: ToolPolicyRule[] = [
  { serverName: "*", toolPattern: "drop_*", policyRule: "high_risk_destructive" },
  { serverName: "*", toolPattern: "delete_*", policyRule: "high_risk_destructive" },
  { serverName: "*", toolPattern: "destroy_*", policyRule: "high_risk_destructive" },
  { serverName: "*", toolPattern: "truncate_*", policyRule: "high_risk_destructive" },
  { serverName: "*", toolPattern: "exec_*", policyRule: "high_risk_execution" },
  { serverName: "*", toolPattern: "write_*", policyRule: "high_risk_mutation" },
  { serverName: "*", toolPattern: "update_*", policyRule: "high_risk_mutation" },
  { serverName: "*", toolPattern: "create_*", policyRule: "high_risk_mutation" },
  { serverName: "*", toolPattern: "deploy_*", policyRule: "high_risk_deployment" },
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
 */
export class ToolPolicyEngine {
  private readonly rules: ToolPolicyRule[];

  constructor(rules: ToolPolicyRule[] = DEFAULT_HIGH_RISK_RULES) {
    this.rules = [...rules];
  }

  evaluate(serverName: string, toolName: string): PolicyEvaluation {
    for (const rule of this.rules) {
      if (
        matchesPattern(serverName, rule.serverName) &&
        matchesPattern(toolName, rule.toolPattern)
      ) {
        return {
          requireApproval: true,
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
