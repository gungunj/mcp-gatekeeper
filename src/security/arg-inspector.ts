export type InspectionAction = "ALLOW" | "REQUIRE_APPROVAL" | "DENY";

export interface ArgumentInspectionResult {
  action: InspectionAction;
  ruleId: string | null;
  reason: string | null;
  matchedPath: string | null;
}

interface InspectionRule {
  ruleId: string;
  action: "DENY" | "REQUIRE_APPROVAL";
  pattern: RegExp;
  reason: string;
}

const INSPECTION_RULES: InspectionRule[] = [
  // Hard DENY: cloud metadata SSRF, catastrophic disk wipe, pipe-to-shell RCE, critical credential files
  {
    ruleId: "arg_ssrf_metadata",
    action: "DENY",
    pattern:
      /(?:169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal|metadata\.goog|100\.100\.100\.200|fd00:ec2::254|::ffff:169\.254\.169\.254)/i,
    reason: "Blocked cloud instance metadata SSRF target in tool arguments",
  },
  {
    ruleId: "arg_shell_destructive_wipe",
    action: "DENY",
    pattern: /(?:\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$|\*)|\bmkfs\.|:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;)/i,
    reason: "Blocked catastrophic shell command in tool arguments",
  },
  {
    ruleId: "arg_shell_rce_pipe",
    action: "DENY",
    pattern: /\b(?:curl|wget)\b[^|;\n]*\|\s*(?:ba|z|da)?sh\b/i,
    reason: "Blocked remote pipe-to-shell execution in tool arguments",
  },
  {
    ruleId: "arg_sensitive_file_access",
    action: "DENY",
    pattern:
      /(?:\/etc\/(?:shadow|gshadow)\b|(?:^|[/\\~\s'"])\.(?:ssh\/(?:id_rsa|id_ed25519|id_ecdsa)|aws\/credentials|kube\/config)(?:$|[\s'"]))/i,
    reason: "Blocked access to sensitive system credentials or private key path in tool arguments",
  },
  // Escalate to human approval: destructive SQL inside generic query tools, private-network SSRF, .env secrets
  {
    ruleId: "arg_sql_destructive",
    action: "REQUIRE_APPROVAL",
    pattern: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE|ALTER\s+TABLE\s+\S+\s+DROP)\b/i,
    reason: "Destructive SQL DDL detected in tool arguments",
  },
  {
    ruleId: "arg_sql_unbounded_delete",
    action: "REQUIRE_APPROVAL",
    pattern: /\bDELETE\s+FROM\s+[a-zA-Z0-9_."`]+\s*(?:;|$)/i,
    reason: "Unbounded DELETE FROM without WHERE clause detected in tool arguments",
  },
  {
    ruleId: "arg_sql_unbounded_update",
    action: "REQUIRE_APPROVAL",
    pattern: /\bUPDATE\s+[a-zA-Z0-9_."`]+\s+SET\s+(?:(?!\bWHERE\b)[\s\S])+$/i,
    reason: "Unbounded UPDATE without WHERE clause detected in tool arguments",
  },
  {
    ruleId: "arg_ssrf_private_network",
    action: "REQUIRE_APPROVAL",
    pattern: /\bhttps?:\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?:[:/]|$)/i,
    reason: "Internal private-network URL detected in tool arguments",
  },
  {
    ruleId: "arg_sensitive_dotenv_access",
    action: "REQUIRE_APPROVAL",
    pattern:
      /(?:^|[/\\\s'"])\.env(?:\.(?:local|prod|production|staging|dev|development|secret|secrets))?(?:$|[\s'"])/i,
    reason: "Access to sensitive .env secret file detected in tool arguments",
  },
];

function expandInspectionVariants(text: string): string[] {
  const variants = [text];
  if (!text.includes("%")) return variants;

  let current = text;
  for (let i = 0; i < 2; i++) {
    try {
      const decoded = decodeURIComponent(current);
      if (decoded === current) break;
      variants.push(decoded);
      current = decoded;
    } catch {
      break;
    }
  }
  return variants;
}

function collectStringValues(
  value: unknown,
  currentPath: string,
  out: Array<{ path: string; text: string }>,
): void {
  if (typeof value === "string") {
    out.push({ path: currentPath, text: value });
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      collectStringValues(value[i], `${currentPath}[${i}]`, out);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      collectStringValues(v, currentPath ? `${currentPath}.${k}` : k, out);
    }
  }
}

/**
 * Inspect tool arguments recursively for injection, SSRF, and destructive SQL payloads
 * even when invoked through generic tool names such as `run_sql`, `http_fetch`, or `bash`.
 */
export function inspectToolArguments(args: Record<string, unknown>): ArgumentInspectionResult {
  const strings: Array<{ path: string; text: string }> = [];
  collectStringValues(args, "", strings);

  let escalated: ArgumentInspectionResult | null = null;

  for (const item of strings) {
    const candidates = expandInspectionVariants(item.text);
    for (const rule of INSPECTION_RULES) {
      if (candidates.some((candidate) => rule.pattern.test(candidate))) {
        if (rule.action === "DENY") {
          return {
            action: "DENY",
            ruleId: rule.ruleId,
            reason: rule.reason,
            matchedPath: item.path || "arguments",
          };
        }
        if (!escalated) {
          escalated = {
            action: "REQUIRE_APPROVAL",
            ruleId: rule.ruleId,
            reason: rule.reason,
            matchedPath: item.path || "arguments",
          };
        }
      }
    }
  }

  return (
    escalated ?? {
      action: "ALLOW",
      ruleId: null,
      reason: null,
      matchedPath: null,
    }
  );
}
