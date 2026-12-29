import { z } from 'zod';

const HttpUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'Only http:// and https:// URLs are permitted.' },
  );

const OptionalHttpUrlSchema = HttpUrlSchema.or(z.literal('')).optional().default('');

export const AgentIdSchema = z.enum([
  'growth',
  'sales',
  'marketing',
  'research',
  'engineering',
  'finance',
  'customer_ops',
  'governance',
]);

export const TaskPrioritySchema = z.enum(['low', 'medium', 'high', 'critical']);
export const AutonomyModeSchema = z.enum(['observe', 'plan', 'execute', 'optimise', 'escalate']);
export const MemoryCategorySchema = z.enum(['personal', 'business', 'operational', 'knowledge']);
export const MemoryVerificationSchema = z.enum([
  'verified',
  'unverified',
  'assumption',
  'outdated',
  'rejected',
]);
export const StatementTypeSchema = z.enum([
  'fact',
  'user_instruction',
  'verified_result',
  'assumption',
  'prediction',
  'recommendation',
  'completed_action',
  'failed_action',
  'pending_approval',
]);

export const RegisterSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(10, 'Password must be at least 10 characters').max(200),
  displayName: z.string().min(2).max(100),
  isAdultAuthorizer: z.boolean().optional().default(false),
});

export const LoginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(200),
});

export const CommandInputSchema = z.object({
  command: z.string().min(3).max(2000),
  mode: AutonomyModeSchema.optional().default('execute'),
  priority: TaskPrioritySchema.optional().default('medium'),
  idempotencyKey: z.string().min(4).max(120).optional(),
  workspaceId: z.string().min(1).max(100).optional().default('caravan'),
});

export const CreateMemorySchema = z.object({
  category: MemoryCategorySchema,
  title: z.string().min(2).max(180),
  content: z.string().min(3).max(10000),
  statementType: StatementTypeSchema.default('fact'),
  source: z.string().min(2).max(300),
  confidence: z.number().finite().min(0).max(1).default(0.7),
  verificationStatus: MemoryVerificationSchema.default('unverified'),
  permissions: z.enum(['owner_only', 'workspace', 'agents_read']).default('workspace'),
  reviewAt: z.string().max(64).nullable().optional(),
  expiresAt: z.string().max(64).nullable().optional(),
  tags: z.array(z.string().max(40)).max(15).optional().default([]),
});

export const UpdateMemorySchema = CreateMemorySchema.partial();

export const IngestDocumentSchema = z.object({
  title: z.string().min(2).max(200),
  sourceUrl: HttpUrlSchema.nullable().optional(),
  content: z.string().min(1).max(50_000),
});

export const CreateProspectSchema = z.object({
  organisation: z.string().min(2).max(160),
  contactName: z.string().max(120).optional().default(''),
  contactEmail: z.string().email().or(z.literal('')).optional().default(''),
  category: z.string().min(2).max(80).default('Institutional Partner'),
  status: z
    .enum(['identified', 'researched', 'draft_ready', 'contacted', 'replied', 'partnered', 'opted_out', 'closed'])
    .default('identified'),
  notes: z.string().max(2000).optional().default(''),
  sourceUrl: OptionalHttpUrlSchema,
  followUpDate: z.string().max(64).nullable().optional(),
  optedOut: z.boolean().optional().default(false),
});

export const CreateFundingOpportunitySchema = z.object({
  title: z.string().min(3).max(200),
  provider: z.string().min(2).max(160),
  category: z.string().min(2).max(80),
  sourceUrl: HttpUrlSchema,
  eligibility: z.string().min(3).max(2000),
  applicantCategories: z.array(z.string().max(60)).max(12).default([]),
  deadline: z.string().max(64).nullable().optional(),
  fundingAmount: z.string().max(120).optional().default('Unspecified'),
  verificationStatus: z.enum(['pending', 'verified', 'outdated', 'rejected']).default('pending'),
  evidenceNotes: z.string().max(2000).optional().default(''),
});

export const CreateCampaignItemSchema = z.object({
  title: z.string().min(2).max(180),
  channel: z.enum(['instagram', 'linkedin', 'x', 'facebook', 'youtube', 'blog', 'email', 'other']),
  contentType: z.enum(['educational', 'announcement', 'campaign', 'case_study', 'brief', 'video_script']),
  bodyDraft: z.string().max(8000).default(''),
  scheduledFor: z.string().max(64).nullable().optional(),
  status: z.enum(['idea', 'draft', 'review', 'approved', 'scheduled', 'published', 'paused']).default('draft'),
});

export const CreateExpenseSchema = z.object({
  lineItemId: z.string().min(1).max(120).nullable().optional(),
  category: z.string().min(2).max(80),
  vendor: z.string().min(2).max(160),
  description: z.string().min(3).max(1000),
  amountNgn: z.number().finite().positive().max(100_000_000),
});

export const UpdateBudgetLineSchema = z.object({
  allocatedNgn: z.number().finite().min(0).max(100_000_000),
  alertThresholdPct: z.number().finite().min(1).max(100).optional(),
  notes: z.string().max(500).optional(),
});

export const ApprovalDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().max(1000).optional().default(''),
});

export const KillSwitchSchema = z.object({
  active: z.boolean(),
  reason: z.string().min(3).max(500),
});

export const UpdateSettingsSchema = z.object({
  preferredProvider: z.enum(['gemini', 'openai', 'anthropic', 'local_rule_planner']).optional(),
  preferredModel: z.string().max(120).optional(),
  temperature: z.number().finite().min(0).max(2).optional(),
  maxTokens: z.number().int().min(128).max(8192).optional(),
  globalAutonomyLevel: z.enum(['manual', 'assisted', 'supervised_autonomous']).optional(),
  voiceEnabled: z.boolean().optional(),
  notificationsEnabled: z.boolean().optional(),
  dailyAiCostCapUsd: z.number().finite().min(0).max(1000).optional(),
  reduceMotion: z.boolean().optional(),
});

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const ConnectIntegrationSchema = z.object({
  credentials: z
    .record(z.string().min(1).max(100), z.string().min(1).max(4000))
    .refine((obj) => Object.keys(obj).length > 0 && Object.keys(obj).length <= 20, {
      message: 'Provide between 1 and 20 credential fields.',
    })
    .refine((obj) => Object.keys(obj).every((k) => !FORBIDDEN_OBJECT_KEYS.has(k)), {
      message: 'Forbidden credential key name.',
    }),
  permissions: z.array(z.string().max(100)).max(30).optional(),
});
