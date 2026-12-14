-- 5. 不可篡改审计日志表：记录每次高危拦截、审批裁决、策略变更与 RBAC 越权拒绝
CREATE TABLE IF NOT EXISTS audit_logs (
  id CHAR(36) NOT NULL PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL,
  actor VARCHAR(128) NOT NULL,
  actor_role VARCHAR(32) NOT NULL,
  action VARCHAR(64) NOT NULL,
  resource_type VARCHAR(64) NOT NULL,
  resource_id VARCHAR(128) NOT NULL,
  outcome ENUM('ALLOW', 'DENY', 'PAUSED', 'APPROVED', 'REJECTED', 'EXPIRED', 'ERROR') NOT NULL,
  trace_id VARCHAR(64) NULL,
  details_json JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX idx_audit_tenant_created (tenant_id, created_at),
  INDEX idx_audit_tenant_action (tenant_id, action, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
