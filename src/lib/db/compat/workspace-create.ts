import type { Insertable } from 'kysely';
import type { WorkspacesTable } from '../db-types';
import type { CreateWorkspaceInput, CreatorRole } from '@/types/workspace';

/** Pure insert builder: keep new writes compatible with the Phase B NOT NULL constraint. */
export function buildWorkspaceInsert(
  input: CreateWorkspaceInput,
  metadata: { id: string; slug: string; createdBy: string; role: CreatorRole },
  defaultOrganizationId: number | null,
): Insertable<WorkspacesTable> {
  const organizationId = input.organization_id ?? defaultOrganizationId;
  if (organizationId == null || !Number.isSafeInteger(organizationId) || organizationId <= 0) {
    throw new Error('Workspace creation requires a valid organization; ensure the organization tenancy backfill has completed');
  }

  return {
    id: metadata.id,
    slug: metadata.slug,
    organization_id: organizationId,
    name: input.name,
    type: input.type,
    is_enabled: 1,
    access_mode: input.access_mode || 'category',
    primary_color: input.primary_color || '#2563eb',
    logo_url: input.logo_url || null,
    chat_title: input.chat_title || null,
    greeting_message: input.greeting_message || 'How can I help you today?',
    suggested_prompts: input.suggested_prompts ? JSON.stringify(input.suggested_prompts) : null,
    footer_text: input.footer_text || null,
    llm_provider: input.llm_provider || null,
    llm_model: input.llm_model || null,
    temperature: input.temperature ?? null,
    system_prompt: input.system_prompt || null,
    allowed_domains: JSON.stringify(input.allowed_domains || []),
    daily_limit: input.daily_limit ?? 1000,
    session_limit: input.session_limit ?? 50,
    voice_enabled: input.voice_enabled ? 1 : 0,
    file_upload_enabled: input.file_upload_enabled ? 1 : 0,
    max_file_size_mb: input.max_file_size_mb ?? 5,
    web_search_enabled: input.web_search_enabled !== false ? 1 : 0,
    auth_required: input.auth_required ? 1 : 0,
    sources_enabled: (input.sources_enabled ?? true) ? 1 : 0,
    created_by: metadata.createdBy,
    created_by_role: metadata.role,
  };
}
