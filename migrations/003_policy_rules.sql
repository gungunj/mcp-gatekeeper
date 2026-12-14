-- 4. 动态策略规则表：支持按租户热增删改高危拦截或白名单放行规则，免重启生效
CREATE TABLE IF NOT EXISTS policy_rules (
  id CHAR(36) NOT NULL PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL,
  server_name VARCHAR(128) NOT NULL,
  tool_pattern VARCHAR(128) NOT NULL,
  action ENUM('REQUIRE_APPROVAL', 'ALLOW') NOT NULL DEFAULT 'REQUIRE_APPROVAL',
  policy_rule VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  UNIQUE KEY uk_tenant_server_pattern (tenant_id, server_name, tool_pattern),
  INDEX idx_policy_tenant (tenant_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
