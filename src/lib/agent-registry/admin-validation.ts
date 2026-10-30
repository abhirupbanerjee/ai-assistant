import type { AgentRecord, CreateAgentInput, UpdateAgentInput } from '../db/compat/agents';
import type { ErrorCode } from '@/types';

export class AgentAdminError extends Error {
  constructor(message: string, public readonly status = 400, public readonly code: ErrorCode = 'VALIDATION_ERROR') {
    super(message);
  }
}

const roles = ['planner', 'executor', 'critic', 'researcher', 'presenter'];

export function parseAgentInput(value: unknown, mode: 'create'): CreateAgentInput;
export function parseAgentInput(value: unknown, mode: 'update'): UpdateAgentInput;
export function parseAgentInput(value: unknown, mode: 'create' | 'update'): CreateAgentInput | UpdateAgentInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AgentAdminError('Agent input must be an object');
  }
  const input = value as Record<string, unknown>;
  if (mode === 'create' && (typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{1,57}$/.test(input.id))) {
    throw new AgentAdminError('Agent ID must contain only letters, numbers, hyphens, and underscores (max 57 chars)');
  }
  if ((mode === 'create' || input.name !== undefined) && (typeof input.name !== 'string' || !input.name.trim())) {
    throw new AgentAdminError('Agent name is required');
  }
  if ((mode === 'create' || input.roleFamily !== undefined) && !roles.includes(input.roleFamily as string)) {
    throw new AgentAdminError(`roleFamily must be one of: ${roles.join(', ')}`);
  }
  if (input.categoryId != null && (!Number.isSafeInteger(input.categoryId) || (input.categoryId as number) <= 0)) {
    throw new AgentAdminError('categoryId must be a positive integer or null');
  }
  if (input.modelId != null && (typeof input.modelId !== 'string' || !input.modelId.trim())) {
    throw new AgentAdminError('modelId must be a non-empty string or null');
  }
  if (input.systemPrompt !== undefined && typeof input.systemPrompt !== 'string') {
    throw new AgentAdminError('systemPrompt must be a string');
  }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    throw new AgentAdminError('enabled must be a boolean');
  }
  if (input.toolAllowlist !== undefined && (!Array.isArray(input.toolAllowlist) || input.toolAllowlist.some(t => typeof t !== 'string' || !t.trim()))) {
    throw new AgentAdminError('toolAllowlist must be an array of non-empty strings');
  }
  if (input.config !== undefined && (!input.config || typeof input.config !== 'object' || Array.isArray(input.config))) {
    throw new AgentAdminError('config must be an object');
  }
  const fields = ['name', 'roleFamily', 'categoryId', 'modelId', 'systemPrompt', 'toolAllowlist', 'config', 'enabled'];
  if (mode === 'create') fields.push('id');
  const result = Object.fromEntries(fields.filter(key => input[key] !== undefined).map(key => [key, input[key]]));
  if (mode === 'update' && Object.keys(result).length === 0) {
    throw new AgentAdminError('At least one editable agent field is required');
  }
  if (typeof result.name === 'string') result.name = result.name.trim();
  return result as unknown as CreateAgentInput | UpdateAgentInput;
}

/** Catalog discovery alone does not satisfy agent.model_id's legacy foreign key. */
export function filterAgentModels<T extends { id: string; enabled: boolean; providerEnabled?: boolean }>(
  models: T[], legacyIds: ReadonlySet<string>,
): T[] {
  return models.filter(model => model.enabled && model.providerEnabled !== false && legacyIds.has(model.id));
}

export async function assertAgentReferences(
  input: UpdateAgentInput,
  existing: Pick<AgentRecord, 'modelId' | 'categoryId'> | undefined,
  lookup: { categoryExists: (id: number) => Promise<boolean>; modelIsSelectable: (id: string) => Promise<boolean> },
): Promise<void> {
  if (input.categoryId != null && input.categoryId !== existing?.categoryId && !(await lookup.categoryExists(input.categoryId))) {
    throw new AgentAdminError('Selected category no longer exists. Refresh and choose another category.');
  }
  // Retain existing disabled bindings during unrelated edits; validate only new bindings.
  if (input.modelId != null && input.modelId !== existing?.modelId && !(await lookup.modelIsSelectable(input.modelId))) {
    throw new AgentAdminError('Selected model is not available for agents. Enable it in AI setup and refresh the model list.');
  }
}

export function effectiveAgentModel(input: UpdateAgentInput, existing: Pick<AgentRecord, 'modelId'>): string | null {
  return input.modelId === undefined ? existing.modelId : input.modelId;
}

/** Handle database races as well as preflight validation, without exposing SQL details. */
export function agentMutationError(error: unknown, fallback: string): { status: number; error: string; code: ErrorCode } {
  if (error instanceof AgentAdminError) return { status: error.status, error: error.message, code: error.code };
  if (error instanceof SyntaxError) return { status: 400, error: 'Request body must be valid JSON', code: 'VALIDATION_ERROR' };
  const pg = error as { code?: string; constraint?: string } | null;
  if (pg?.code === '23505') return { status: 409, error: 'Agent ID already exists. Choose a different ID.', code: 'DUPLICATE_ERROR' };
  if (pg?.code === '23503' && pg.constraint === 'agent_model_id_fkey') {
    return { status: 400, error: 'Selected model is no longer available for agents. Refresh the model list.', code: 'VALIDATION_ERROR' };
  }
  if (pg?.code === '23503' && pg.constraint === 'agent_category_id_fkey') {
    return { status: 400, error: 'Selected category no longer exists. Refresh the category list.', code: 'VALIDATION_ERROR' };
  }
  return { status: 500, error: fallback, code: 'SERVICE_ERROR' };
}
