-- 1. MCP 任务表：保证「任务唯一」+ 支撑「假死任务恢复」
CREATE TABLE IF NOT EXISTS mcp_jobs (
  id CHAR(36) NOT NULL PRIMARY KEY,

  -- 目标 1（任务唯一）：同一租户 + 同一幂等号只能落 1 条；request_hash 防止同号偷改参数
  tenant_id VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,

  -- 上游 MCP 工具调用负载
  server_name VARCHAR(128) NOT NULL,
  tool_name VARCHAR(128) NOT NULL,
  arguments_json JSON NOT NULL,
  trace_id VARCHAR(64) NULL,

  -- 状态机与计时解耦（queued_at 在审批放行后才写入，等审批时间不算进执行超时）
  status ENUM(
    'QUEUED',
    'PENDING_APPROVAL',
    'RUNNING',
    'SUCCEEDED',
    'FAILED',
    'REJECTED',
    'CANCELLED'
  ) NOT NULL,
  timeout_ms INT UNSIGNED NOT NULL DEFAULT 30000,
  queued_at DATETIME(3) NULL,
  available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  -- 目标 3（假死任务管理）：租约过期可重领；每次领取 fence_token + 1 防止旧进程覆盖新结果
  lease_owner VARCHAR(128) NULL,
  lease_expires_at DATETIME(3) NULL,
  fence_token BIGINT UNSIGNED NOT NULL DEFAULT 0,
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts INT UNSIGNED NOT NULL DEFAULT 3,

  -- 执行结果（MEDIUMTEXT 防止 >64KB 工具输出写爆；artifact_uri 预留给超长输出落盘）
  result_json MEDIUMTEXT NULL,
  artifact_uri VARCHAR(512) NULL,
  error_message TEXT NULL,

  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  UNIQUE KEY uk_tenant_idempotency (tenant_id, idempotency_key),
  INDEX idx_claim_queued (status, available_at, id),
  INDEX idx_claim_expired (status, lease_expires_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. 审批记录表：保证「审批记录不能错」（不加物理外键避免高频更新任务锁竞争，靠同事务保证一致）
CREATE TABLE IF NOT EXISTS approvals (
  id CHAR(36) NOT NULL PRIMARY KEY,

  -- 目标 2（审批不乱）：1 个任务唯一对应 1 张审批单；带 tenant_id 防跨租户越权审批
  job_id CHAR(36) NOT NULL,
  tenant_id VARCHAR(64) NOT NULL,
  policy_rule VARCHAR(128) NOT NULL,

  status ENUM('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED') NOT NULL DEFAULT 'PENDING',
  decided_by VARCHAR(128) NULL,
  decision_reason VARCHAR(512) NULL,
  decided_at DATETIME(3) NULL,
  expires_at DATETIME(3) NULL,

  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  UNIQUE KEY uk_job_id (job_id),
  INDEX idx_tenant_status (tenant_id, status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
