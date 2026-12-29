export type CapabilityStatus =
  | 'operational'
  | 'partially_operational'
  | 'awaiting_configuration'
  | 'awaiting_approval'
  | 'unavailable'
  | 'planned';

export type AutonomyMode = 'observe' | 'plan' | 'execute' | 'optimise' | 'escalate';

export type TaskStatus =
  | 'queued'
  | 'planning'
  | 'awaiting_approval'
  | 'running'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';

export type AgentId =
  | 'growth'
  | 'sales'
  | 'marketing'
  | 'research'
  | 'engineering'
  | 'finance'
  | 'customer_ops'
  | 'governance';

export type UserRole = 'owner' | 'adult_authorizer' | 'operator' | 'viewer';

export type RiskTier = 'low' | 'medium' | 'high' | 'critical';

export type MemoryCategory = 'personal' | 'business' | 'operational' | 'knowledge';

export type MemoryVerificationStatus =
  | 'verified'
  | 'unverified'
  | 'assumption'
  | 'outdated'
  | 'rejected';

export type StatementClassification =
  | 'fact'
  | 'user_instruction'
  | 'verified_result'
  | 'assumption'
  | 'prediction'
  | 'recommendation'
  | 'completed_action'
  | 'failed_action'
  | 'pending_approval';

export type AIProviderId = 'gemini' | 'openai' | 'anthropic' | 'local_rule_planner';

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  isAdultAuthorizer: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AgentSummary {
  id: AgentId;
  name: string;
  roleTitle: string;
  description: string;
  status: 'idle' | 'active' | 'blocked' | 'paused';
  allowedTools: string[];
  deniedActions: string[];
  maxConcurrentTasks: number;
  dailyCostLimitNgn: number;
  instructions: string;
  metrics: {
    completedTasks: number;
    failedTasks: number;
    awaitingApproval: number;
    totalTokensUsed: number;
    estimatedCostUsd: number;
  };
  currentAssignment: string | null;
}

export interface PolicyDecision {
  allowed: boolean;
  requiresApproval: boolean;
  requiresAdultAuthorizer: boolean;
  riskTier: RiskTier;
  reason: string;
  ruleId: string;
  blockedByKillSwitch: boolean;
}

export interface TaskStepRecord {
  id: string;
  taskId: string;
  stepOrder: number;
  title: string;
  agentId: AgentId;
  actionType: string;
  status: TaskStatus;
  riskTier: RiskTier;
  inputJson: string;
  outputJson: string | null;
  evidenceSummary: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface TaskRecord {
  id: string;
  workspaceId: string;
  objective: string;
  description: string;
  priority: TaskPriority;
  mode: AutonomyMode;
  assignedAgentId: AgentId;
  status: TaskStatus;
  requiredPermissions: string[];
  dependencies: string[];
  actionType: string;
  riskTier: RiskTier;
  idempotencyKey: string;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string | null;
  deadlineAt: string | null;
  estimatedCostNgn: number;
  plannerProvider: string;
  classification: StatementClassification;
  verificationStatus: 'pending' | 'verified' | 'failed' | 'unverified';
  evidenceSummary: string | null;
  finalOutcome: string | null;
  errorMessage: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  steps?: TaskStepRecord[];
}

export interface ApprovalRecord {
  id: string;
  taskId: string | null;
  workspaceId: string;
  requestedByAgentId: AgentId | 'core';
  actionType: string;
  title: string;
  summary: string;
  riskTier: RiskTier;
  requiresAdultAuthorizer: boolean;
  estimatedCostNgn: number;
  payloadJson: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  decisionReason: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface KillSwitchState {
  active: boolean;
  reason: string | null;
  activatedBy: string | null;
  activatedAt: string | null;
  reactivatedBy: string | null;
  reactivatedAt: string | null;
}

export interface MemoryRecord {
  id: string;
  workspaceId: string;
  category: MemoryCategory;
  title: string;
  content: string;
  statementType: StatementClassification;
  source: string;
  confidence: number;
  verificationStatus: MemoryVerificationStatus;
  permissions: string;
  reviewAt: string | null;
  expiresAt: string | null;
  tags: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface IntegrationRecord {
  id: string;
  name: string;
  category: string;
  description: string;
  connectionStatus: 'connected' | 'disconnected' | 'error';
  authStatus: 'authenticated' | 'unauthenticated' | 'expired' | 'not_configured';
  capabilityStatus: CapabilityStatus;
  healthStatus: 'healthy' | 'degraded' | 'unavailable' | 'unknown';
  supportedActions: string[];
  unsupportedNotes: string;
  grantedPermissions: string[];
  requiresOAuth: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
  hasStoredSecret: boolean;
  updatedAt: string;
  // v0.4 observability fields (optional-safe for backwards compatibility)
  credentialConfigured?: boolean;
  verified?: boolean;
  disabled?: boolean;
  lastProbeAt?: string | null;
  nextProbeAt?: string | null;
  lastProbeLatencyMs?: number | null;
  lastVerifiedAt?: string | null;
  lastFailureCategory?: string | null;
  permissionLevel?: 'none' | 'read_only' | 'approval_gated';
  requiresAdultAccount?: boolean;
  nextRecommendedAction?: string;
}

export interface BudgetLineItem {
  id: string;
  budgetId: string;
  category: string;
  label: string;
  allocatedNgn: number;
  committedNgn: number;
  actualNgn: number;
  alertThresholdPct: number;
  isReserve: boolean;
  notes: string;
}

export interface ExpenseRecord {
  id: string;
  budgetId: string;
  lineItemId: string | null;
  category: string;
  vendor: string;
  description: string;
  amountNgn: number;
  status: 'proposed' | 'awaiting_approval' | 'approved' | 'rejected' | 'recorded';
  approvalId: string | null;
  recordedBy: string;
  createdAt: string;
}

export interface AIProviderStatus {
  id: AIProviderId;
  label: string;
  configured: boolean;
  connected?: boolean;
  verified?: boolean;
  capabilityStatus: CapabilityStatus;
  selectedModel: string;
  availableModels: string[];
  healthStatus: 'healthy' | 'unavailable' | 'unknown';
  lastVerifiedAt?: string | null;
  lastHealthCheckAt?: string | null;
  lastFailureCategory?: string | null;
  lastError: string | null;
  requiresAdultAccount?: boolean;
  nextRecommendedAction?: string;
  note: string;
}

export interface DatabaseDiagnostics {
  dialect: 'sqlite' | 'postgres';
  engine: string;
  healthy: boolean;
  latencyMs: number | null;
  pool: { total: number; idle: number; waiting: number };
  migrations: {
    expected: string[];
    applied: string[];
    pending: string[];
    checksumDrifts: string[];
    schemaCompatible: boolean;
    missingTables: string[];
    missingLeaseColumns: string[];
  };
  backup: {
    configured: boolean;
    provider: string | null;
    schedule: string | null;
    retentionDays: number | null;
    note: string;
  };
  recovery: {
    workerId: string;
    leaseDurationMs: number;
    heartbeatIntervalMs: number;
    expiredRunningTasks: number;
    blockedUnknownEffectTasks: number;
    killSwitchActive: boolean | null;
  };
  checkedAt: string;
}

export const CARAVAN_FUNDING_CATEGORIES = [
  'Grants',
  'Loans',
  'Equity investment',
  'Scholarships',
  'Fellowships',
  'Competitions and prizes',
  'Procurement opportunities',
  'Accelerators and incubators',
  'Research funding',
  'Development programmes',
  'Guarantees and subsidies',
] as const;

export const INITIAL_BUDGET_ALLOCATION_NGN = [
  { category: 'meta_ads', label: 'Meta advertising', allocatedNgn: 25000, isReserve: false },
  { category: 'google_ads', label: 'Google advertising', allocatedNgn: 15000, isReserve: false },
  { category: 'content_creative', label: 'Content and creative', allocatedNgn: 15000, isReserve: false },
  { category: 'partnership_outreach', label: 'Partnership outreach', allocatedNgn: 20000, isReserve: false },
  { category: 'conversion_optimisation', label: 'Conversion optimisation', allocatedNgn: 10000, isReserve: false },
  { category: 'reserve', label: 'Reserve', allocatedNgn: 15000, isReserve: true },
] as const;
