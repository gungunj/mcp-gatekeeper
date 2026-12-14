import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

interface DlpRule {
  category: string;
  pattern: RegExp;
  replacement: string;
}

const DLP_RULES: DlpRule[] = [
  {
    category: "private_key",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
  },
  {
    category: "bearer_token",
    pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: "Bearer [REDACTED]",
  },
  {
    category: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[REDACTED_JWT]",
  },
  {
    category: "aws_access_key",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED_AWS_KEY]",
  },
  {
    category: "api_key",
    pattern: /\b(sk|pk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{12,}\b/g,
    replacement: "$1-[REDACTED]",
  },
  {
    category: "db_connection_url",
    pattern: /((?:mysql|postgres|postgresql|redis|mongodb):\/\/[^:\s/]+:)[^@\s/]+(@)/gi,
    replacement: "$1[REDACTED]$2",
  },
];

export interface DlpTextResult {
  text: string;
  redactedCount: number;
  categories: string[];
}

export function scrubTextDlp(input: string): DlpTextResult {
  let text = input;
  let redactedCount = 0;
  const categories = new Set<string>();

  for (const rule of DLP_RULES) {
    const matches = text.match(rule.pattern);
    if (matches && matches.length > 0) {
      redactedCount += matches.length;
      categories.add(rule.category);
      text = text.replace(rule.pattern, rule.replacement);
    }
  }

  return {
    text,
    redactedCount,
    categories: Array.from(categories),
  };
}

export interface DlpToolResult {
  result: CallToolResult;
  redactedCount: number;
  categories: string[];
}

/**
 * Scrub secrets and credentials from upstream MCP tool outputs in real time
 * before they reach the LLM context window or get persisted to disk/DB.
 */
export function scrubCallToolResultDlp(result: CallToolResult): DlpToolResult {
  if (!Array.isArray(result.content)) {
    return { result, redactedCount: 0, categories: [] };
  }

  let totalRedacted = 0;
  const allCategories = new Set<string>();

  const scrubbedContent = result.content.map((block) => {
    if (
      block &&
      typeof block === "object" &&
      block.type === "text" &&
      typeof block.text === "string"
    ) {
      const scrubbed = scrubTextDlp(block.text);
      if (scrubbed.redactedCount > 0) {
        totalRedacted += scrubbed.redactedCount;
        for (const cat of scrubbed.categories) allCategories.add(cat);
        return { ...block, text: scrubbed.text };
      }
    }
    return block;
  });

  if (totalRedacted === 0) {
    return { result, redactedCount: 0, categories: [] };
  }

  return {
    result: {
      ...result,
      content: scrubbedContent,
      _meta: {
        ...(result._meta ?? {}),
        dlpRedactedCount: totalRedacted,
        dlpCategories: Array.from(allCategories),
      },
    },
    redactedCount: totalRedacted,
    categories: Array.from(allCategories),
  };
}
