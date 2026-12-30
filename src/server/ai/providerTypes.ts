import { z } from 'zod';
import type { AIProviderId, AgentId, AutonomyMode, StatementClassification } from '../../shared/types.js';
import { AgentIdSchema, StatementTypeSchema } from '../../shared/schemas.js';

export const PlannedStepSchema = z.object({
  title: z.string().min(2).max(200),
  agentId: AgentIdSchema,
  actionType: z.string().min(2).max(100),
  requiredPermissions: z.array(z.string().max(100)).max(10).default([]),
  description: z.string().max(1000).default(''),
  estimatedCostNgn: z.number().min(0).default(0),
});

export const ExecutionPlanSchema = z.object({
  objective: z.string().min(3).max(240),
  summary: z.string().min(3).max(2000),
  classification: StatementTypeSchema.default('recommendation'),
  primaryAgentId: AgentIdSchema,
  primaryActionType: z.string().min(2).max(100),
  requiredPermissions: z.array(z.string().max(100)).max(10).default([]),
  estimatedCostNgn: z.number().min(0).default(0),
  steps: z.array(PlannedStepSchema).min(1).max(8),
  warnings: z.array(z.string().max(400)).default([]),
});

export type ExecutionPlan = z.infer<typeof ExecutionPlanSchema>;

export interface AIRequest {
  systemPrompt: string;
  userPrompt: string;
  model: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  context?: {
    mode: AutonomyMode;
    workspaceId: string;
    availableAgents: AgentId[];
  };
}

export interface AIResponse {
  provider: AIProviderId;
  model: string;
  rawText: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
}

export interface StructuredPlanResult {
  plan: ExecutionPlan;
  provider: AIProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  usedFallback: boolean;
  classification: StatementClassification;
  note: string;
}

export interface ChatAttachmentInput {
  name: string;
  mimeType: string;
  sizeBytes: number;
  base64Data: string;
}

export interface WebSourceOutput {
  title: string;
  url: string;
  domain: string;
  snippet?: string;
}

export interface RelatedPhotoOutput {
  title: string;
  imageUrl: string;
  sourceUrl: string;
  attribution: string;
}

export interface GeneratedMediaOutput {
  kind: 'image';
  mimeType: string;
  dataUrl: string;
  prompt: string;
  model: string;
  caption?: string;
}

export interface ChatAIResponse extends AIResponse {
  sources?: WebSourceOutput[];
  searchQueries?: string[];
}

export interface AIProviderAdapter {
  id: AIProviderId;
  label: string;
  availableModels: string[];
  defaultModel: string;
  isConfigured(): boolean;
  generate(request: AIRequest): Promise<AIResponse>;
}

