"use client";

import React, { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  EmptyRow,
  Input,
  Select,
  StatusBadge,
  TableShell,
  Td,
  Th,
} from "@/components/ui/primitives";
import { apiRequest, type PolicyRuleRecord } from "@/lib/api";

interface Props {
  token: string;
  rules: PolicyRuleRecord[];
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: "info" | "ok" | "warn" | "err") => void;
}

export function PoliciesTab({ token, rules, onRefresh, onToast }: Props) {
  const [serverName, setServerName] = useState("*");
  const [toolPattern, setToolPattern] = useState("");
  const [action, setAction] = useState<"REQUIRE_APPROVAL" | "ALLOW">("REQUIRE_APPROVAL");
  const [policyRule, setPolicyRule] = useState("");

  async function addPolicy(e: React.FormEvent) {
    e.preventDefault();
    const pattern = toolPattern.trim();
    if (!pattern) {
      onToast("Tool pattern is required", "warn");
      return;
    }
    try {
      await apiRequest("/api/policies", token, {
        method: "POST",
        body: JSON.stringify({
          serverName: serverName.trim() || "*",
          toolPattern: pattern,
          action,
          ...(policyRule.trim() ? { policyRule: policyRule.trim() } : {}),
        }),
      });
      setToolPattern("");
      setPolicyRule("");
      onToast("Policy rule added", "ok");
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    }
  }

  async function deletePolicy(id: string) {
    try {
      await apiRequest(`/api/policies/${encodeURIComponent(id)}`, token, { method: "DELETE" });
      onToast("Policy rule deleted", "ok");
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "err");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Dynamic Policy Rules
          <span className="text-xs font-normal text-[var(--muted)]">(Hot-Reload, Admin Only)</span>
        </CardTitle>
      </CardHeader>

      <form onSubmit={(e) => void addPolicy(e)} className="mb-4 flex flex-wrap items-center gap-2">
        <Input
          value={serverName}
          onChange={(e) => setServerName(e.target.value)}
          placeholder="Server (e.g. * or prod-db)"
          className="w-44 font-mono text-xs"
        />
        <Input
          value={toolPattern}
          onChange={(e) => setToolPattern(e.target.value)}
          placeholder="Tool pattern (e.g. send_*)"
          className="min-w-[200px] flex-1 font-mono text-xs"
        />
        <Select
          value={action}
          onChange={(e) => setAction(e.target.value as "REQUIRE_APPROVAL" | "ALLOW")}
        >
          <option value="REQUIRE_APPROVAL">REQUIRE_APPROVAL</option>
          <option value="ALLOW">ALLOW</option>
        </Select>
        <Input
          value={policyRule}
          onChange={(e) => setPolicyRule(e.target.value)}
          placeholder="Rule label (optional)"
          className="w-48"
        />
        <Button type="submit" disabled={!token}>
          <Plus className="h-4 w-4" /> Add Rule
        </Button>
      </form>

      <TableShell>
        <thead>
          <tr>
            <Th>Server</Th>
            <Th>Pattern</Th>
            <Th>Action</Th>
            <Th>Rule</Th>
            <Th>Delete</Th>
          </tr>
        </thead>
        <tbody>
          {!token ? (
            <EmptyRow colSpan={5}>Connect to load dynamic policies</EmptyRow>
          ) : rules.length === 0 ? (
            <EmptyRow colSpan={5}>No custom tenant rules (using built-in defaults)</EmptyRow>
          ) : (
            rules.map((r) => (
              <tr key={r.id} className="hover:bg-[var(--card-hover)]">
                <Td className="font-mono text-xs">{r.serverName}</Td>
                <Td className="font-mono text-xs">{r.toolPattern}</Td>
                <Td>
                  <StatusBadge status={r.action} />
                </Td>
                <Td className="text-xs">{r.policyRule}</Td>
                <Td>
                  <Button size="sm" variant="danger" onClick={() => void deletePolicy(r.id)}>
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </Button>
                </Td>
              </tr>
            ))
          )}
        </tbody>
      </TableShell>
    </Card>
  );
}
