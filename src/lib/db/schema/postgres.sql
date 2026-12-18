-- AI Assistant Database Schema (PostgreSQL)
-- Converted from SQLite schema for PostgreSQL compatibility

-- Tenant prerequisite (matches the runtime organization migration).
CREATE TABLE IF NOT EXISTS organizations (
  id SERIAL PRIMARY KEY, name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'ENTITY' CHECK (type IN ('DEFAULT','ENTITY','INDIVIDUAL')),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  credential_mode TEXT NOT NULL DEFAULT 'PLATFORM_MANAGED' CHECK (credential_mode IN ('PLATFORM_MANAGED','ORGANIZATION_BYOK')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','suspended','archived')),
  isolation_mode TEXT NOT NULL DEFAULT 'SOFT' CHECK (isolation_mode IN ('SOFT','HARD')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============ Users & Roles ============

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'admin', 'superuser', 'user')),
  added_by TEXT,
  password_hash TEXT,
  credentials_enabled INTEGER DEFAULT 1,
  active_organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- Drive binding tenant prerequisite (matches runtime organization migration).
CREATE TABLE IF NOT EXISTS organization_memberships (
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('org_admin', 'member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_organization_memberships_user ON organization_memberships(user_id);

-- ============ Categories ============

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  name TEXT UNIQUE NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  memory_enabled BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX IF NOT EXISTS idx_categories_slug ON categories(slug);

-- Super user category assignments (many-to-many)
CREATE TABLE IF NOT EXISTS super_user_categories (
  user_id INTEGER NOT NULL,
  category_id INTEGER NOT NULL,
  assigned_at TIMESTAMP DEFAULT NOW(),
  assigned_by TEXT NOT NULL,
  PRIMARY KEY (user_id, category_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

-- User category subscriptions (many-to-many)
CREATE TABLE IF NOT EXISTS user_subscriptions (
  user_id INTEGER NOT NULL,
  category_id INTEGER NOT NULL,
  is_active INTEGER DEFAULT 1,
  subscribed_at TIMESTAMP DEFAULT NOW(),
  subscribed_by TEXT NOT NULL,
  PRIMARY KEY (user_id, category_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_subscriptions_user ON user_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_subscriptions_category ON user_subscriptions(category_id);

-- Category-specific prompt addendum
CREATE TABLE IF NOT EXISTS category_prompts (
  category_id INTEGER PRIMARY KEY,
  prompt_addendum TEXT NOT NULL,
  starter_prompts TEXT DEFAULT NULL,
  welcome_title TEXT DEFAULT NULL,
  welcome_message TEXT DEFAULT NULL,
  updated_at TIMESTAMP DEFAULT NOW(),
  updated_by TEXT NOT NULL,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

-- ============ Skills ============

CREATE TABLE IF NOT EXISTS skills (
  id SERIAL PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  prompt_content TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('always', 'category', 'keyword')),
  trigger_value TEXT,
  category_restricted INTEGER DEFAULT 0,
  is_index INTEGER DEFAULT 0,
  priority INTEGER DEFAULT 100,
  is_active INTEGER DEFAULT 1,
  is_core INTEGER DEFAULT 0,
  created_by_role TEXT NOT NULL CHECK (created_by_role IN ('super_admin', 'admin', 'superuser')),
  token_estimate INTEGER,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  -- Tool routing columns
  match_type TEXT DEFAULT 'keyword' CHECK (match_type IN ('keyword', 'regex')),
  tool_name TEXT,
  force_mode TEXT CHECK (force_mode IN ('required', 'preferred', 'suggested')),
  tool_config_override TEXT,
  data_source_filter TEXT,
  compliance_config TEXT
);

CREATE INDEX IF NOT EXISTS idx_skills_trigger ON skills(trigger_type, is_active);
CREATE INDEX IF NOT EXISTS idx_skills_priority ON skills(priority);
CREATE INDEX IF NOT EXISTS idx_skills_core ON skills(is_core);

-- Links skills to categories (many-to-many)
CREATE TABLE IF NOT EXISTS category_skills (
  category_id INTEGER NOT NULL,
  skill_id INTEGER NOT NULL,
  PRIMARY KEY (category_id, skill_id),
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_category_skills_category ON category_skills(category_id);
CREATE INDEX IF NOT EXISTS idx_category_skills_skill ON category_skills(skill_id);

-- ============ Documents ============

CREATE TABLE IF NOT EXISTS documents (
  id SERIAL PRIMARY KEY,
  filename TEXT NOT NULL,
  filepath TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  is_global INTEGER DEFAULT 0,
  chunk_count INTEGER DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('processing', 'ready', 'error')),
  error_message TEXT,
  uploaded_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  folder_sync_id TEXT,
  original_relative_path TEXT,
  graph_extraction_status TEXT DEFAULT 'pending' CHECK (graph_extraction_status IN ('pending', 'processing', 'completed', 'failed', 'skipped'))
);

CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
CREATE INDEX IF NOT EXISTS idx_documents_is_global ON documents(is_global);
CREATE INDEX IF NOT EXISTS idx_documents_folder_sync ON documents(folder_sync_id);

-- Pre-computed per-document summaries for KB overview queries.
-- Used when a user asks "summarise the knowledge base" — the summaries
-- are fetched directly and synthesized at query time, bypassing
-- similarity search and the reranker entirely.
CREATE TABLE IF NOT EXISTS document_summaries (
  id SERIAL PRIMARY KEY,
  document_id INTEGER NOT NULL UNIQUE,
  summary_text TEXT NOT NULL,
  generated_at TIMESTAMP DEFAULT NOW(),
  model_used TEXT,
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

-- Document to category mapping (many-to-many)
CREATE TABLE IF NOT EXISTS document_categories (
  document_id INTEGER NOT NULL,
  category_id INTEGER,
  PRIMARY KEY (document_id, category_id),
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_document_categories_doc ON document_categories(document_id);
CREATE INDEX IF NOT EXISTS idx_document_categories_cat ON document_categories(category_id);

-- ============ Threads & Messages ============

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  selected_model TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  is_pinned INTEGER DEFAULT 0,
  is_summarized INTEGER DEFAULT 0,
  total_tokens INTEGER DEFAULT 0,
  organization_id INTEGER REFERENCES organizations(id),
  thread_kind TEXT NOT NULL DEFAULT 'owned',
  shared_by_user_id INTEGER REFERENCES users(id),
  shared_at TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_threads_user ON threads(user_id);
CREATE INDEX IF NOT EXISTS idx_threads_updated ON threads(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_pinned ON threads(is_pinned, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_selected_model ON threads(selected_model);

-- Direct thread sharing audit record (immutable, informational only).
CREATE TABLE IF NOT EXISTS thread_user_shares (
  id TEXT PRIMARY KEY,
  source_thread_id TEXT NOT NULL,
  recipient_thread_id TEXT NOT NULL UNIQUE,
  shared_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shared_with_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id INTEGER REFERENCES organizations(id),
  category_ids_snapshot JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_thread_user_shares_recipient ON thread_user_shares(shared_with_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_thread_user_shares_source ON thread_user_shares(source_thread_id, shared_by_user_id);

-- Thread category selection (many-to-many)
CREATE TABLE IF NOT EXISTS thread_categories (
  thread_id TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  PRIMARY KEY (thread_id, category_id),
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_thread_categories_thread ON thread_categories(thread_id);

-- Conversation messages
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  sources_json TEXT,
  attachments_json TEXT,
  tool_calls_json TEXT,
  tool_call_id TEXT,
  tool_name TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  token_count INTEGER,
  generated_documents_json TEXT,
  visualizations_json TEXT,
  generated_images_json TEXT,
  generated_diagrams_json TEXT,
  generated_podcasts_json TEXT,
  mode TEXT DEFAULT 'normal' CHECK (mode IN ('normal', 'autonomous')),
  plan_id TEXT,
  metadata_json TEXT,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at);

-- Thread file uploads (user-uploaded PDFs)
CREATE TABLE IF NOT EXISTS thread_uploads (
  id SERIAL PRIMARY KEY,
  thread_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  filepath TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  uploaded_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_thread_uploads_thread ON thread_uploads(thread_id);

-- Durable extracted-source storage for chat uploads (Phase B)
CREATE TABLE IF NOT EXISTS upload_documents (
  id              TEXT PRIMARY KEY,
  upload_id       INTEGER NOT NULL,
  thread_id       TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  organization_id INTEGER,
  filename        TEXT NOT NULL,
  content_hash    TEXT NOT NULL,
  mime_type       TEXT NOT NULL DEFAULT 'application/octet-stream',
  status          TEXT NOT NULL DEFAULT 'processing'
                  CHECK (status IN ('processing', 'ready', 'partial', 'failed')),
  error_message   TEXT,
  extractor       TEXT,
  page_count      INTEGER,
  char_count      INTEGER,
  outline         JSONB,
  overview        TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_upload_documents_thread ON upload_documents(thread_id);
CREATE INDEX IF NOT EXISTS idx_upload_documents_upload ON upload_documents(upload_id);

CREATE TABLE IF NOT EXISTS upload_sections (
  id             TEXT PRIMARY KEY,
  document_id    TEXT NOT NULL REFERENCES upload_documents(id) ON DELETE CASCADE,
  seq            INTEGER NOT NULL,
  page_start     INTEGER NOT NULL,
  page_end       INTEGER NOT NULL,
  char_start     INTEGER NOT NULL,
  char_end       INTEGER NOT NULL,
  text           TEXT NOT NULL,
  extract_status TEXT NOT NULL DEFAULT 'ok' CHECK (extract_status IN ('ok', 'failed', 'unavailable')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_upload_sections_doc ON upload_sections(document_id, seq);

-- Coverage-tracked exhaustive extraction findings (Phase E) — stored OUTSIDE
-- chat context; the knowledge_extract tool queries them on demand. The
-- seq/page/char ranges let artifacts cite their source ranges.
CREATE TABLE IF NOT EXISTS extraction_findings (
  id           TEXT PRIMARY KEY,
  document_id  TEXT NOT NULL REFERENCES upload_documents(id) ON DELETE CASCADE,
  seq_start    INTEGER NOT NULL,
  seq_end      INTEGER NOT NULL,
  page_start   INTEGER,
  page_end     INTEGER,
  char_start   INTEGER,
  char_end     INTEGER,
  kind         TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_extraction_findings_doc ON extraction_findings(document_id, kind, seq_start);

-- AI-generated files
CREATE TABLE IF NOT EXISTS thread_outputs (
  id SERIAL PRIMARY KEY,
  thread_id TEXT NOT NULL,
  message_id TEXT,
  filename TEXT NOT NULL,
  filepath TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK (file_type IN ('image', 'pdf', 'docx', 'xlsx', 'pptx', 'md', 'mp3', 'wav', 'html', 'zip')),
  file_size INTEGER NOT NULL,
  generation_config TEXT,
  expires_at TIMESTAMP,
  download_count INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_outputs_thread ON thread_outputs(thread_id);
CREATE INDEX IF NOT EXISTS idx_thread_outputs_expires ON thread_outputs(expires_at);

-- ============ Citation Trajectories ============

CREATE TABLE IF NOT EXISTS citation_trajectories (
  id SERIAL PRIMARY KEY,
  message_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  chunk_id TEXT NOT NULL,
  document_name TEXT NOT NULL,
  page_number INTEGER NOT NULL,
  raw_score REAL,
  reranked_score REAL,
  was_selected INTEGER NOT NULL,
  rank_before INTEGER,
  rank_after INTEGER,
  source_type TEXT DEFAULT 'vector' CHECK (source_type IN ('vector', 'graph', 'user_upload', 'web')),
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_citation_trajectories_message ON citation_trajectories(message_id);
CREATE INDEX IF NOT EXISTS idx_citation_trajectories_thread ON citation_trajectories(thread_id);
CREATE INDEX IF NOT EXISTS idx_citation_trajectories_source_type ON citation_trajectories(source_type);

-- ============ Personal & Category Memory Foundation ============

-- Personal memory is global to a user. The structured profile avoids semantic
-- retrieval for deterministic response preferences. Runtime behavior is added
-- in Phase 2; all feature flags remain disabled during this foundation phase.
CREATE TABLE IF NOT EXISTS personal_preference_profiles (
  user_id INTEGER PRIMARY KEY,
  preferred_language TEXT,
  translation_language TEXT,
  translation_mode TEXT NOT NULL DEFAULT 'never'
    CHECK (translation_mode IN ('never', 'when_requested', 'always')),
  tone TEXT NOT NULL DEFAULT 'default'
    CHECK (tone IN ('default', 'friendly', 'formal', 'direct', 'professional', 'custom')),
  -- User-authored custom persona (only meaningful when tone = 'custom').
  -- Never inferred: no `_source` columns accompany these fields.
  custom_tone_name TEXT,
  custom_tone_instruction TEXT,
  verbosity TEXT NOT NULL DEFAULT 'balanced'
    CHECK (verbosity IN ('brief', 'balanced', 'detailed')),
  complexity TEXT NOT NULL DEFAULT 'standard'
    CHECK (complexity IN ('simple', 'standard', 'technical', 'executive')),
  preferred_format TEXT NOT NULL DEFAULT 'auto'
    CHECK (preferred_format IN ('auto', 'bullets', 'steps', 'prose', 'table')),
  preferred_diagram_format TEXT NOT NULL DEFAULT 'auto'
    CHECK (preferred_diagram_format IN ('auto', 'mermaid', 'ascii', 'infographic')),
  preferred_document_format TEXT NOT NULL DEFAULT 'auto'
    CHECK (preferred_document_format IN ('auto', 'markdown', 'docx', 'pdf')),
  include_examples BOOLEAN,
  include_citations BOOLEAN,
  source TEXT NOT NULL DEFAULT 'user_set'
    CHECK (source IN ('user_set', 'inferred')),
  preferred_language_source TEXT NOT NULL DEFAULT 'inferred' CHECK (preferred_language_source IN ('user_set', 'inferred')),
  translation_language_source TEXT NOT NULL DEFAULT 'inferred' CHECK (translation_language_source IN ('user_set', 'inferred')),
  translation_mode_source TEXT NOT NULL DEFAULT 'inferred' CHECK (translation_mode_source IN ('user_set', 'inferred')),
  tone_source TEXT NOT NULL DEFAULT 'inferred' CHECK (tone_source IN ('user_set', 'inferred')),
  verbosity_source TEXT NOT NULL DEFAULT 'inferred' CHECK (verbosity_source IN ('user_set', 'inferred')),
  complexity_source TEXT NOT NULL DEFAULT 'inferred' CHECK (complexity_source IN ('user_set', 'inferred')),
  preferred_format_source TEXT NOT NULL DEFAULT 'inferred' CHECK (preferred_format_source IN ('user_set', 'inferred')),
  preferred_diagram_format_source TEXT NOT NULL DEFAULT 'inferred' CHECK (preferred_diagram_format_source IN ('user_set', 'inferred')),
  preferred_document_format_source TEXT NOT NULL DEFAULT 'inferred' CHECK (preferred_document_format_source IN ('user_set', 'inferred')),
  include_examples_source TEXT NOT NULL DEFAULT 'inferred' CHECK (include_examples_source IN ('user_set', 'inferred')),
  include_citations_source TEXT NOT NULL DEFAULT 'inferred' CHECK (include_citations_source IN ('user_set', 'inferred')),
  learning_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS personal_interests (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  topic TEXT NOT NULL,
  normalized_topic TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user_set'
    CHECK (source IN ('user_set', 'inferred')),
  confidence REAL NOT NULL DEFAULT 1.0
    CHECK (confidence >= 0.0 AND confidence <= 1.0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_used_at TIMESTAMPTZ,
  hit_count INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, normalized_topic),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_personal_interests_user_active
  ON personal_interests(user_id, is_active);

-- At most one unconfirmed learned value per preference field (eleven rows/user).
-- Candidates are deliberately separate from the effective profile so they can
-- never affect prompts before the user accepts them.
CREATE TABLE IF NOT EXISTS pending_personal_preference_candidates (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  field TEXT NOT NULL
    CHECK (field IN ('preferredLanguage', 'translationLanguage', 'translationMode', 'tone', 'verbosity', 'complexity', 'preferredFormat', 'preferredDiagramFormat', 'preferredDocumentFormat', 'includeExamples', 'includeCitations')),
  value JSONB NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.75
    CHECK (confidence >= 0.0 AND confidence <= 1.0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, field),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pending_personal_preferences_user
  ON pending_personal_preference_candidates(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS category_memories (
  id BIGSERIAL PRIMARY KEY,
  category_id INTEGER NOT NULL,
  memory_type TEXT NOT NULL
    CHECK (memory_type IN ('fact', 'terminology', 'decision', 'process', 'faq', 'caveat')),
  title TEXT NOT NULL,
  normalized_title TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'suggested', 'approved', 'archived', 'rejected')),
  source_reference TEXT,
  confidence REAL NOT NULL DEFAULT 1.0
    CHECK (confidence >= 0.0 AND confidence <= 1.0),
  valid_from TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_by INTEGER,
  approved_by INTEGER,
  moderation_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (category_id, normalized_title),
  CHECK (expires_at IS NULL OR valid_from IS NULL OR expires_at > valid_from),
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_category_memories_category_status
  ON category_memories(category_id, status);
CREATE INDEX IF NOT EXISTS idx_category_memories_active_window
  ON category_memories(category_id, valid_from, expires_at);

-- Append-only audit/revision stream. Each event captures the complete values
-- before and after a change so revisions can be reconstructed without relying
-- on mutable category-memory rows.
CREATE TABLE IF NOT EXISTS category_memory_events (
  id BIGSERIAL PRIMARY KEY,
  category_memory_id BIGINT NOT NULL,
  category_id INTEGER NOT NULL,
  revision_number INTEGER NOT NULL CHECK (revision_number > 0),
  action TEXT NOT NULL
    CHECK (action IN ('created', 'suggested', 'edited', 'approved', 'rejected', 'archived', 'restored', 'expiry_changed')),
  actor_id INTEGER,
  previous_value JSONB,
  new_value JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (category_memory_id, revision_number),
  FOREIGN KEY (category_memory_id) REFERENCES category_memories(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_category_memory_events_memory
  ON category_memory_events(category_memory_id, revision_number DESC);
CREATE INDEX IF NOT EXISTS idx_category_memory_events_category
  ON category_memory_events(category_id, created_at DESC);

-- Content-free assisted-learning telemetry and idempotency. Conversation and
-- candidate text are deliberately never stored in this table.
CREATE TABLE IF NOT EXISTS category_memory_extraction_events (
  id BIGSERIAL PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  source_message_id TEXT NOT NULL,
  source_surface TEXT NOT NULL DEFAULT 'main-chat' CHECK (source_surface = 'main-chat'),
  outcome TEXT NOT NULL DEFAULT 'pending'
    CHECK (outcome IN ('pending', 'no_candidate', 'candidate_created', 'duplicate_skip', 'access_revoked', 'error')),
  category_memory_id BIGINT REFERENCES category_memories(id) ON DELETE SET NULL,
  candidate_count INTEGER NOT NULL DEFAULT 0 CHECK (candidate_count BETWEEN 0 AND 1),
  duplicate_skips INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_skips BETWEEN 0 AND 1),
  redaction_count INTEGER NOT NULL DEFAULT 0 CHECK (redaction_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  UNIQUE (source_message_id)
);
CREATE INDEX IF NOT EXISTS idx_category_memory_extraction_metrics
  ON category_memory_extraction_events(category_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('category_memory_suggestion_submitted', 'category_memory_suggestion_approved', 'category_memory_suggestion_rejected')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  resource_type TEXT NOT NULL DEFAULT 'category_memory' CHECK (resource_type = 'category_memory'),
  resource_id BIGINT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, read_at, created_at DESC);

CREATE TABLE IF NOT EXISTS thread_summaries (
  id SERIAL PRIMARY KEY,
  thread_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  messages_summarized INTEGER NOT NULL,
  tokens_before INTEGER,
  tokens_after INTEGER,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_thread_summaries_thread ON thread_summaries(thread_id);

CREATE TABLE IF NOT EXISTS archived_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  sources_json TEXT,
  created_at TIMESTAMP NOT NULL,
  archived_at TIMESTAMP DEFAULT NOW(),
  summary_id INTEGER,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  FOREIGN KEY (summary_id) REFERENCES thread_summaries(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_archived_messages_thread ON archived_messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_archived_messages_summary ON archived_messages(summary_id);

-- ============ Settings ============

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMP DEFAULT NOW(),
  updated_by TEXT
);

-- ============ Storage Monitoring ============

CREATE TABLE IF NOT EXISTS storage_alerts (
  id SERIAL PRIMARY KEY,
  threshold_percent INTEGER NOT NULL,
  current_percent INTEGER NOT NULL,
  alerted_at TIMESTAMP DEFAULT NOW(),
  acknowledged_at TIMESTAMP,
  acknowledged_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_storage_alerts_pending ON storage_alerts(acknowledged_at)
  WHERE acknowledged_at IS NULL;

-- ============ LLM Configuration ============

CREATE TABLE IF NOT EXISTS llm_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  api_key TEXT,
  api_base TEXT,
  enabled INTEGER DEFAULT 1,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS enabled_models (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  tool_capable INTEGER DEFAULT 0,
  vision_capable INTEGER DEFAULT 0,
  parallel_tool_capable INTEGER DEFAULT 0,
  thinking_capable INTEGER DEFAULT 0,
  forced_tool_capable INTEGER DEFAULT 1,
  max_input_tokens INTEGER,
  max_output_tokens INTEGER,
  input_cost_per_1m NUMERIC(12,8),
  output_cost_per_1m NUMERIC(12,8),
  is_default INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (provider_id) REFERENCES llm_providers(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_enabled_models_provider ON enabled_models(provider_id);
CREATE INDEX IF NOT EXISTS idx_enabled_models_enabled ON enabled_models(enabled);
CREATE INDEX IF NOT EXISTS idx_enabled_models_default ON enabled_models(is_default);

-- Migration: add parallel_tool_capable for existing databases
ALTER TABLE enabled_models ADD COLUMN IF NOT EXISTS parallel_tool_capable INTEGER DEFAULT 0;

-- Migration: add forced_tool_capable for existing databases
ALTER TABLE enabled_models ADD COLUMN IF NOT EXISTS forced_tool_capable INTEGER DEFAULT 1;

-- Migration: add capability_scores JSONB column for Auto model selection
ALTER TABLE enabled_models ADD COLUMN IF NOT EXISTS capability_scores JSONB DEFAULT NULL;

-- ============ Tool Configs ============

CREATE TABLE IF NOT EXISTS tool_configs (
  id TEXT PRIMARY KEY,
  tool_name TEXT UNIQUE NOT NULL,
  is_enabled INTEGER DEFAULT 0,
  config_json TEXT NOT NULL,
  description_override TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tool_config_audit (
  id SERIAL PRIMARY KEY,
  tool_name TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'delete')),
  old_config TEXT,
  new_config TEXT,
  changed_by TEXT NOT NULL,
  changed_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tool_config_audit_name ON tool_config_audit(tool_name);
CREATE INDEX IF NOT EXISTS idx_tool_config_audit_time ON tool_config_audit(changed_at DESC);

CREATE TABLE IF NOT EXISTS category_tool_configs (
  id TEXT PRIMARY KEY,
  category_id INTEGER NOT NULL,
  tool_name TEXT NOT NULL,
  is_enabled INTEGER,
  branding_json TEXT,
  config_json TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  updated_by TEXT NOT NULL,
  UNIQUE(category_id, tool_name),
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_category_tool_configs_category ON category_tool_configs(category_id);
CREATE INDEX IF NOT EXISTS idx_category_tool_configs_tool ON category_tool_configs(tool_name);

-- ============ Tool Routing Rules ============

CREATE TABLE IF NOT EXISTS tool_routing_rules (
  id TEXT PRIMARY KEY,
  tool_name TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('keyword', 'regex')),
  patterns TEXT NOT NULL,
  force_mode TEXT NOT NULL DEFAULT 'required'
    CHECK (force_mode IN ('required', 'preferred', 'suggested')),
  priority INTEGER DEFAULT 100,
  category_ids TEXT DEFAULT NULL,
  is_active INTEGER DEFAULT 1,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tool_routing_rules_tool ON tool_routing_rules(tool_name);
CREATE INDEX IF NOT EXISTS idx_tool_routing_rules_active ON tool_routing_rules(is_active);
CREATE INDEX IF NOT EXISTS idx_tool_routing_rules_priority ON tool_routing_rules(priority);

-- ============ Task Plans ============

CREATE TABLE IF NOT EXISTS task_plans (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  category_slug TEXT,
  title TEXT,
  tasks_json TEXT NOT NULL,
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled', 'failed', 'stopped', 'paused')),
  total_tasks INTEGER DEFAULT 0,
  completed_tasks INTEGER DEFAULT 0,
  failed_tasks INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  completed_at TIMESTAMP,
  mode TEXT DEFAULT 'normal' CHECK (mode IN ('normal', 'autonomous')),
  budget_json TEXT DEFAULT '{"max_llm_calls": 100, "max_tokens": 500000}',
  budget_used_json TEXT DEFAULT '{"llm_calls": 0, "tokens_used": 0, "web_searches": 0}',
  model_config_json TEXT DEFAULT '{}',
  paused_at TIMESTAMP,
  pause_reason TEXT,
  resumed_at TIMESTAMP,
  stopped_at TIMESTAMP,
  stop_reason TEXT,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_plans_thread ON task_plans(thread_id);
CREATE INDEX IF NOT EXISTS idx_task_plans_status ON task_plans(status);
CREATE INDEX IF NOT EXISTS idx_task_plans_user ON task_plans(user_id);

-- ============ Plan Memories (Working Memory for Autonomous Mode) ============

CREATE TABLE IF NOT EXISTS plan_memories (
  id SERIAL PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES task_plans(id) ON DELETE CASCADE,
  wave INTEGER NOT NULL,
  task_ids INTEGER[] NOT NULL,
  summary TEXT NOT NULL,
  keywords TEXT[],
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_plan_memories_lookup ON plan_memories(plan_id, wave DESC);
CREATE INDEX IF NOT EXISTS idx_plan_memories_keywords ON plan_memories USING GIN(keywords);

-- ============ Data Sources ============

CREATE TABLE IF NOT EXISTS data_api_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'GET' CHECK(method IN ('GET', 'POST')),
  response_format TEXT DEFAULT 'json' CHECK(response_format IN ('json', 'csv')),
  authentication TEXT,
  headers TEXT,
  parameters TEXT,
  response_structure TEXT,
  sample_response TEXT,
  openapi_spec TEXT,
  config_method TEXT DEFAULT 'manual' CHECK(config_method IN ('manual', 'openapi')),
  status TEXT DEFAULT 'untested' CHECK(status IN ('active', 'inactive', 'error', 'untested')),
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  last_tested TIMESTAMP,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_data_api_status ON data_api_configs(status);
CREATE INDEX IF NOT EXISTS idx_data_api_name ON data_api_configs(name);

CREATE TABLE IF NOT EXISTS data_api_categories (
  api_id TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (api_id) REFERENCES data_api_configs(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (api_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_data_api_categories_api ON data_api_categories(api_id);
CREATE INDEX IF NOT EXISTS idx_data_api_categories_cat ON data_api_categories(category_id);

CREATE TABLE IF NOT EXISTS data_csv_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  file_path TEXT NOT NULL,
  original_filename TEXT,
  columns TEXT,
  sample_data TEXT,
  row_count INTEGER DEFAULT 0,
  file_size INTEGER DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_data_csv_name ON data_csv_configs(name);

CREATE TABLE IF NOT EXISTS data_csv_categories (
  csv_id TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (csv_id) REFERENCES data_csv_configs(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (csv_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_data_csv_categories_csv ON data_csv_categories(csv_id);
CREATE INDEX IF NOT EXISTS idx_data_csv_categories_cat ON data_csv_categories(category_id);

CREATE TABLE IF NOT EXISTS data_source_audit (
  id SERIAL PRIMARY KEY,
  source_type TEXT NOT NULL CHECK(source_type IN ('api', 'csv')),
  source_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('created', 'updated', 'tested', 'deleted')),
  changed_by TEXT NOT NULL,
  details TEXT,
  changed_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_data_source_audit_source ON data_source_audit(source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_data_source_audit_time ON data_source_audit(changed_at DESC);

-- ============ Function APIs ============

CREATE TABLE IF NOT EXISTS function_api_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  base_url TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'api_key' CHECK(auth_type IN ('api_key', 'bearer', 'basic', 'none')),
  auth_header TEXT,
  auth_credentials TEXT,
  default_headers TEXT,
  tools_schema TEXT NOT NULL,
  endpoint_mappings TEXT NOT NULL,
  timeout_seconds INTEGER DEFAULT 30,
  cache_ttl_seconds INTEGER DEFAULT 3600,
  is_enabled INTEGER DEFAULT 1,
  status TEXT DEFAULT 'untested' CHECK(status IN ('active', 'inactive', 'error', 'untested')),
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  last_tested TIMESTAMP,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_function_api_status ON function_api_configs(status);
CREATE INDEX IF NOT EXISTS idx_function_api_name ON function_api_configs(name);
CREATE INDEX IF NOT EXISTS idx_function_api_enabled ON function_api_configs(is_enabled);

CREATE TABLE IF NOT EXISTS function_api_categories (
  api_id TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (api_id) REFERENCES function_api_configs(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (api_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_function_api_categories_api ON function_api_categories(api_id);
CREATE INDEX IF NOT EXISTS idx_function_api_categories_cat ON function_api_categories(category_id);

-- ============ RAG Testing ============

CREATE TABLE IF NOT EXISTS rag_test_queries (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  category_ids TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rag_test_queries_created ON rag_test_queries(created_at DESC);

CREATE TABLE IF NOT EXISTS rag_test_results (
  id SERIAL PRIMARY KEY,
  query_id INTEGER,
  test_query TEXT NOT NULL,
  settings_snapshot TEXT NOT NULL,
  chunks_retrieved INTEGER NOT NULL,
  avg_similarity REAL NOT NULL,
  latency_ms INTEGER NOT NULL,
  top_chunks TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (query_id) REFERENCES rag_test_queries(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_rag_test_results_created ON rag_test_results(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rag_test_results_query ON rag_test_results(query_id);

-- ============ Thread Shares ============

CREATE TABLE IF NOT EXISTS thread_shares (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  share_token TEXT UNIQUE NOT NULL,
  created_by INTEGER NOT NULL,
  allow_download INTEGER DEFAULT 1,
  expires_at TIMESTAMP,
  view_count INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  last_viewed_at TIMESTAMP,
  revoked_at TIMESTAMP,
  FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_thread_shares_token ON thread_shares(share_token);
CREATE INDEX IF NOT EXISTS idx_thread_shares_thread ON thread_shares(thread_id);
CREATE INDEX IF NOT EXISTS idx_thread_shares_creator ON thread_shares(created_by);

CREATE TABLE IF NOT EXISTS share_access_log (
  id SERIAL PRIMARY KEY,
  share_id TEXT NOT NULL,
  accessed_by INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('view', 'download')),
  resource_type TEXT,
  resource_id TEXT,
  accessed_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (share_id) REFERENCES thread_shares(id) ON DELETE CASCADE,
  FOREIGN KEY (accessed_by) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_share_access_log_share ON share_access_log(share_id);
CREATE INDEX IF NOT EXISTS idx_share_access_log_accessed ON share_access_log(accessed_at DESC);

-- ============ Workspaces ============

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('embed', 'standalone')),
  is_enabled INTEGER DEFAULT 1,
  access_mode TEXT DEFAULT 'category' CHECK (access_mode IN ('category', 'explicit')),
  primary_color TEXT DEFAULT '#2563eb',
  logo_url TEXT,
  chat_title TEXT,
  greeting_message TEXT DEFAULT 'How can I help you today?',
  suggested_prompts TEXT,
  footer_text TEXT,
  llm_provider TEXT,
  llm_model TEXT,
  temperature REAL,
  system_prompt TEXT,
  allowed_domains TEXT DEFAULT '[]',
  daily_limit INTEGER DEFAULT 1000,
  session_limit INTEGER DEFAULT 50,
  voice_enabled INTEGER DEFAULT 0,
  file_upload_enabled INTEGER DEFAULT 0,
  max_file_size_mb INTEGER DEFAULT 5,
  created_by TEXT NOT NULL,
  created_by_role TEXT NOT NULL CHECK (created_by_role IN ('super_admin', 'admin', 'superuser')),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  auth_required INTEGER DEFAULT 0,
  web_search_enabled INTEGER DEFAULT 1,
  sources_enabled INTEGER DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_workspaces_slug ON workspaces(slug);
CREATE INDEX IF NOT EXISTS idx_workspaces_type ON workspaces(type);
CREATE INDEX IF NOT EXISTS idx_workspaces_enabled ON workspaces(is_enabled);

CREATE TABLE IF NOT EXISTS workspace_categories (
  workspace_id TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, category_id),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workspace_categories_workspace ON workspace_categories(workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_categories_category ON workspace_categories(category_id);

CREATE TABLE IF NOT EXISTS workspace_users (
  workspace_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  added_by TEXT NOT NULL,
  added_at TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (workspace_id, user_id),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workspace_users_workspace ON workspace_users(workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_users_user ON workspace_users(user_id);

CREATE TABLE IF NOT EXISTS workspace_sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  visitor_id TEXT,
  user_id INTEGER,
  referrer_url TEXT,
  ip_hash TEXT,
  message_count INTEGER DEFAULT 0,
  started_at TIMESTAMP DEFAULT NOW(),
  last_activity TIMESTAMP DEFAULT NOW(),
  expires_at TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_sessions_workspace ON workspace_sessions(workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_sessions_expires ON workspace_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_workspace_sessions_user ON workspace_sessions(user_id);

CREATE TABLE IF NOT EXISTS workspace_threads (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  title TEXT DEFAULT 'New Chat',
  is_archived INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (session_id) REFERENCES workspace_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workspace_threads_session ON workspace_threads(session_id);
CREATE INDEX IF NOT EXISTS idx_workspace_threads_workspace ON workspace_threads(workspace_id);

CREATE TABLE IF NOT EXISTS workspace_messages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  thread_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  sources_json TEXT,
  latency_ms INTEGER,
  tokens_used INTEGER,
  model TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (session_id) REFERENCES workspace_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (thread_id) REFERENCES workspace_threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workspace_messages_thread ON workspace_messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_workspace_messages_session ON workspace_messages(session_id);
CREATE INDEX IF NOT EXISTS idx_workspace_messages_workspace ON workspace_messages(workspace_id);

CREATE TABLE IF NOT EXISTS workspace_rate_limits (
  id SERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  window_start TIMESTAMP NOT NULL,
  request_count INTEGER DEFAULT 0,
  UNIQUE(workspace_id, ip_hash, window_start),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspace_analytics (
  id SERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  date DATE NOT NULL,
  sessions_count INTEGER DEFAULT 0,
  messages_count INTEGER DEFAULT 0,
  unique_visitors INTEGER DEFAULT 0,
  avg_response_time_ms INTEGER,
  total_tokens_used INTEGER DEFAULT 0,
  UNIQUE(workspace_id, date),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workspace_analytics_date ON workspace_analytics(workspace_id, date);

CREATE TABLE IF NOT EXISTS workspace_outputs (
  id SERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  thread_id TEXT,
  filename TEXT NOT NULL,
  filepath TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK (file_type IN ('pdf', 'docx', 'image', 'chart', 'md', 'xlsx', 'pptx', 'mp3', 'wav', 'html', 'zip')),
  file_size INTEGER NOT NULL,
  generation_config TEXT,
  expires_at TIMESTAMP,
  download_count INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (session_id) REFERENCES workspace_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (thread_id) REFERENCES workspace_threads(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_outputs_workspace ON workspace_outputs(workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_outputs_session ON workspace_outputs(session_id);
CREATE INDEX IF NOT EXISTS idx_workspace_outputs_thread ON workspace_outputs(thread_id);

-- ============ Folder Syncs ============

CREATE TABLE IF NOT EXISTS folder_syncs (
  id TEXT PRIMARY KEY,
  folder_name TEXT NOT NULL,
  original_path TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  category_ids TEXT,
  is_global INTEGER DEFAULT 0,
  total_files INTEGER DEFAULT 0,
  synced_files INTEGER DEFAULT 0,
  failed_files INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'syncing', 'error')),
  error_message TEXT,
  last_synced_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_folder_syncs_user ON folder_syncs(uploaded_by);
CREATE INDEX IF NOT EXISTS idx_folder_syncs_status ON folder_syncs(status);

CREATE TABLE IF NOT EXISTS folder_sync_files (
  id SERIAL PRIMARY KEY,
  folder_sync_id TEXT NOT NULL,
  document_id INTEGER,
  relative_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  file_hash TEXT,
  file_size INTEGER NOT NULL,
  last_modified INTEGER,
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'synced', 'skipped', 'error')),
  error_message TEXT,
  synced_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (folder_sync_id) REFERENCES folder_syncs(id) ON DELETE CASCADE,
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_folder_sync_files_sync ON folder_sync_files(folder_sync_id);
CREATE INDEX IF NOT EXISTS idx_folder_sync_files_doc ON folder_sync_files(document_id);
CREATE INDEX IF NOT EXISTS idx_folder_sync_files_hash ON folder_sync_files(file_hash);

-- ============ Compliance Results ============

CREATE TABLE IF NOT EXISTS compliance_results (
  id SERIAL PRIMARY KEY,
  message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  skill_ids TEXT,
  overall_score INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('pass', 'warn', 'hitl')),
  checks_performed TEXT NOT NULL,
  failed_checks TEXT,
  hitl_triggered INTEGER DEFAULT 0,
  hitl_questions TEXT,
  hitl_user_response TEXT,
  hitl_action TEXT,
  validated_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (conversation_id) REFERENCES threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_compliance_conversation ON compliance_results(conversation_id);
CREATE INDEX IF NOT EXISTS idx_compliance_decision ON compliance_results(decision, validated_at);
CREATE INDEX IF NOT EXISTS idx_compliance_hitl ON compliance_results(hitl_triggered, validated_at);
CREATE INDEX IF NOT EXISTS idx_compliance_message ON compliance_results(message_id);

-- ============ Agent Bots ============

-- Core agent bot entity
CREATE TABLE IF NOT EXISTS agent_bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  is_active INTEGER DEFAULT 1,
  created_by TEXT NOT NULL,
  created_by_role TEXT NOT NULL CHECK (created_by_role IN ('super_admin', 'admin', 'superuser')),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_bots_slug ON agent_bots(slug);
CREATE INDEX IF NOT EXISTS idx_agent_bots_active ON agent_bots(is_active);

-- Versioned configurations for agent bots
CREATE TABLE IF NOT EXISTS agent_bot_versions (
  id TEXT PRIMARY KEY,
  agent_bot_id TEXT NOT NULL,
  version_number INTEGER NOT NULL,
  version_label TEXT,
  is_default INTEGER DEFAULT 0,
  input_schema TEXT NOT NULL,
  output_config TEXT NOT NULL,
  system_prompt TEXT,
  llm_model TEXT,
  temperature REAL,
  max_tokens INTEGER,
  is_active INTEGER DEFAULT 1,
  include_sources INTEGER DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(agent_bot_id, version_number),
  FOREIGN KEY (agent_bot_id) REFERENCES agent_bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_versions_bot ON agent_bot_versions(agent_bot_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_versions_default ON agent_bot_versions(agent_bot_id, is_default);
CREATE INDEX IF NOT EXISTS idx_agent_bot_versions_active ON agent_bot_versions(is_active);

-- Version to categories mapping (many-to-many)
CREATE TABLE IF NOT EXISTS agent_bot_version_categories (
  version_id TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  PRIMARY KEY (version_id, category_id),
  FOREIGN KEY (version_id) REFERENCES agent_bot_versions(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_version_categories_version ON agent_bot_version_categories(version_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_version_categories_category ON agent_bot_version_categories(category_id);

-- Version to skills mapping (many-to-many)
CREATE TABLE IF NOT EXISTS agent_bot_version_skills (
  version_id TEXT NOT NULL,
  skill_id INTEGER NOT NULL,
  PRIMARY KEY (version_id, skill_id),
  FOREIGN KEY (version_id) REFERENCES agent_bot_versions(id) ON DELETE CASCADE,
  FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_version_skills_version ON agent_bot_version_skills(version_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_version_skills_skill ON agent_bot_version_skills(skill_id);

-- Version tool configurations with optional overrides
CREATE TABLE IF NOT EXISTS agent_bot_version_tools (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  is_enabled INTEGER DEFAULT 1,
  config_override TEXT,
  UNIQUE(version_id, tool_name),
  FOREIGN KEY (version_id) REFERENCES agent_bot_versions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_version_tools_version ON agent_bot_version_tools(version_id);

-- API keys for agent bot authentication
CREATE TABLE IF NOT EXISTS agent_bot_api_keys (
  id TEXT PRIMARY KEY,
  agent_bot_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  encrypted_key TEXT,
  permissions TEXT NOT NULL DEFAULT '["invoke"]',
  rate_limit_rpm INTEGER DEFAULT 60,
  rate_limit_rpd INTEGER DEFAULT 1000,
  expires_at TIMESTAMP,
  last_used_at TIMESTAMP,
  is_active INTEGER DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  revoked_at TIMESTAMP,
  FOREIGN KEY (agent_bot_id) REFERENCES agent_bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_api_keys_bot ON agent_bot_api_keys(agent_bot_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_api_keys_prefix ON agent_bot_api_keys(key_prefix);
CREATE INDEX IF NOT EXISTS idx_agent_bot_api_keys_active ON agent_bot_api_keys(is_active);

-- Jobs for tracking async execution
CREATE TABLE IF NOT EXISTS agent_bot_jobs (
  id TEXT PRIMARY KEY,
  agent_bot_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  api_key_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  input_json TEXT NOT NULL,
  input_files_json TEXT,
  output_type TEXT NOT NULL DEFAULT 'text',
  webhook_url TEXT,
  webhook_secret TEXT,
  priority INTEGER DEFAULT 100,
  started_at TIMESTAMP,
  completed_at TIMESTAMP,
  error_message TEXT,
  error_code TEXT,
  processing_time_ms INTEGER,
  token_usage_json TEXT,
  sources_json TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  expires_at TIMESTAMP,
  FOREIGN KEY (agent_bot_id) REFERENCES agent_bots(id) ON DELETE CASCADE,
  FOREIGN KEY (version_id) REFERENCES agent_bot_versions(id) ON DELETE CASCADE,
  FOREIGN KEY (api_key_id) REFERENCES agent_bot_api_keys(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_jobs_bot ON agent_bot_jobs(agent_bot_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_jobs_status ON agent_bot_jobs(status);
CREATE INDEX IF NOT EXISTS idx_agent_bot_jobs_api_key ON agent_bot_jobs(api_key_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_jobs_created ON agent_bot_jobs(created_at DESC);

-- Job outputs (generated files and content)
CREATE TABLE IF NOT EXISTS agent_bot_job_outputs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  output_type TEXT NOT NULL CHECK (output_type IN ('text', 'json', 'pdf', 'docx', 'xlsx', 'pptx', 'image', 'podcast', 'md', 'chart', 'diagram')),
  content TEXT,
  filename TEXT,
  filepath TEXT,
  file_size INTEGER,
  mime_type TEXT,
  metadata_json TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (job_id) REFERENCES agent_bot_jobs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_job_outputs_job ON agent_bot_job_outputs(job_id);

-- Job input files (uploaded documents)
CREATE TABLE IF NOT EXISTS agent_bot_job_files (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  stored_filepath TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  mime_type TEXT NOT NULL,
  extracted_text TEXT,
  extraction_status TEXT DEFAULT 'pending' CHECK (extraction_status IN ('pending', 'processing', 'ready', 'error')),
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (job_id) REFERENCES agent_bot_jobs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_job_files_job ON agent_bot_job_files(job_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_job_files_status ON agent_bot_job_files(extraction_status);

-- Usage tracking for rate limiting and analytics
CREATE TABLE IF NOT EXISTS agent_bot_usage (
  id SERIAL PRIMARY KEY,
  api_key_id TEXT NOT NULL,
  agent_bot_id TEXT NOT NULL,
  date DATE NOT NULL,
  hour INTEGER NOT NULL,
  request_count INTEGER DEFAULT 0,
  token_count INTEGER DEFAULT 0,
  error_count INTEGER DEFAULT 0,
  UNIQUE(api_key_id, date, hour),
  FOREIGN KEY (api_key_id) REFERENCES agent_bot_api_keys(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_bot_id) REFERENCES agent_bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_bot_usage_key ON agent_bot_usage(api_key_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_usage_bot ON agent_bot_usage(agent_bot_id);
CREATE INDEX IF NOT EXISTS idx_agent_bot_usage_date ON agent_bot_usage(date);

-- ============ Load Test Results ============

-- Stores k6 Cloud load test results for LLM retrieval
CREATE TABLE IF NOT EXISTS load_test_results (
  id SERIAL PRIMARY KEY,
  url TEXT NOT NULL,
  test_run_id TEXT,                -- k6 Cloud run ID
  output_url TEXT,                 -- k6 Cloud dashboard link
  users INTEGER NOT NULL,
  duration INTEGER NOT NULL,       -- test duration in seconds
  metrics_json TEXT NOT NULL,      -- JSON blob of all metrics (p50/p95/p99/avg, error rate, etc.)
  passed BOOLEAN DEFAULT FALSE,
  run_by TEXT,                     -- admin email who triggered the test
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_load_test_results_url ON load_test_results(url);
CREATE INDEX IF NOT EXISTS idx_load_test_results_created ON load_test_results(created_at DESC);

-- ============ Triggers (PostgreSQL syntax) ============

-- Update user updated_at timestamp
CREATE OR REPLACE FUNCTION update_user_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_user_timestamp ON users;
CREATE TRIGGER update_user_timestamp
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION update_user_timestamp();

-- Update thread updated_at timestamp
CREATE OR REPLACE FUNCTION update_thread_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_thread_timestamp ON threads;
CREATE TRIGGER update_thread_timestamp
  BEFORE UPDATE ON threads
  FOR EACH ROW
  EXECUTE FUNCTION update_thread_timestamp();

-- Update thread timestamp when message is added
CREATE OR REPLACE FUNCTION update_thread_on_message()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE threads SET updated_at = NOW() WHERE id = NEW.thread_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_thread_on_message ON messages;
CREATE TRIGGER update_thread_on_message
  AFTER INSERT ON messages
  FOR EACH ROW
  EXECUTE FUNCTION update_thread_on_message();

-- Update llm_providers updated_at timestamp
CREATE OR REPLACE FUNCTION update_llm_provider_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_llm_provider_timestamp ON llm_providers;
CREATE TRIGGER update_llm_provider_timestamp
  BEFORE UPDATE ON llm_providers
  FOR EACH ROW
  EXECUTE FUNCTION update_llm_provider_timestamp();

-- Update enabled_models updated_at timestamp
CREATE OR REPLACE FUNCTION update_enabled_model_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_enabled_model_timestamp ON enabled_models;
CREATE TRIGGER update_enabled_model_timestamp
  BEFORE UPDATE ON enabled_models
  FOR EACH ROW
  EXECUTE FUNCTION update_enabled_model_timestamp();

-- Ensure only one default model
CREATE OR REPLACE FUNCTION ensure_single_default_model()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.is_default = 1 THEN
    UPDATE enabled_models SET is_default = 0 WHERE id != NEW.id AND is_default = 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ensure_single_default_model ON enabled_models;
CREATE TRIGGER ensure_single_default_model
  AFTER UPDATE OF is_default ON enabled_models
  FOR EACH ROW
  WHEN (NEW.is_default = 1)
  EXECUTE FUNCTION ensure_single_default_model();

-- Update agent_bots updated_at timestamp
CREATE OR REPLACE FUNCTION update_agent_bot_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_agent_bot_timestamp ON agent_bots;
CREATE TRIGGER update_agent_bot_timestamp
  BEFORE UPDATE ON agent_bots
  FOR EACH ROW
  EXECUTE FUNCTION update_agent_bot_timestamp();

-- Update agent_bot_versions updated_at timestamp
CREATE OR REPLACE FUNCTION update_agent_bot_version_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_agent_bot_version_timestamp ON agent_bot_versions;
CREATE TRIGGER update_agent_bot_version_timestamp
  BEFORE UPDATE ON agent_bot_versions
  FOR EACH ROW
  EXECUTE FUNCTION update_agent_bot_version_timestamp();

-- Ensure only one default version per agent bot
CREATE OR REPLACE FUNCTION ensure_single_default_agent_bot_version()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.is_default = 1 THEN
    UPDATE agent_bot_versions SET is_default = 0
    WHERE agent_bot_id = NEW.agent_bot_id AND id != NEW.id AND is_default = 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ensure_single_default_agent_bot_version ON agent_bot_versions;
CREATE TRIGGER ensure_single_default_agent_bot_version
  AFTER UPDATE OF is_default ON agent_bot_versions
  FOR EACH ROW
  WHEN (NEW.is_default = 1)
  EXECUTE FUNCTION ensure_single_default_agent_bot_version();

-- ============ Token Usage Log ============

CREATE TABLE IF NOT EXISTS token_usage_log (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  category TEXT NOT NULL,
  model TEXT NOT NULL,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0,
  metadata_json TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_token_usage_log_created ON token_usage_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_token_usage_log_category ON token_usage_log(category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_token_usage_log_user ON token_usage_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_token_usage_log_model ON token_usage_log(model, created_at DESC);

-- ============ Model Latency Log (Auto selection) ============

CREATE TABLE IF NOT EXISTS model_latency_log (
  id BIGSERIAL PRIMARY KEY,
  model_id TEXT NOT NULL,
  latency_ms INTEGER NOT NULL,
  output_tokens INTEGER,
  success INTEGER NOT NULL DEFAULT 1,
  error_type TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_model_latency_model_time
  ON model_latency_log(model_id, created_at DESC);

-- ============ WhatsApp Channels ============

-- WhatsApp channel configuration for standalone workspaces
-- Each workspace can have at most one WhatsApp channel (UNIQUE on workspace_id)
CREATE TABLE IF NOT EXISTS workspace_whatsapp_channels (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL UNIQUE,
  phone_number_id TEXT NOT NULL UNIQUE,
  business_account_id TEXT,
  display_phone_number TEXT,
  access_token_encrypted TEXT NOT NULL,
  app_secret_encrypted TEXT NOT NULL,
  webhook_verify_token_hash TEXT NOT NULL,
  is_enabled INTEGER DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workspace_whatsapp_channels_workspace ON workspace_whatsapp_channels(workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_whatsapp_channels_phone ON workspace_whatsapp_channels(phone_number_id);

-- WhatsApp contacts mapped to workspace sessions/threads
-- Maps each WhatsApp phone number to a workspace session and thread for conversation continuity
CREATE TABLE IF NOT EXISTS workspace_whatsapp_contacts (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  display_name TEXT,
  workspace_session_id TEXT NOT NULL,
  workspace_thread_id TEXT NOT NULL,
  last_inbound_at TIMESTAMP,
  service_window_expires_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(channel_id, wa_id),
  FOREIGN KEY (channel_id) REFERENCES workspace_whatsapp_channels(id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_session_id) REFERENCES workspace_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_thread_id) REFERENCES workspace_threads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workspace_whatsapp_contacts_channel_wa ON workspace_whatsapp_contacts(channel_id, wa_id);
CREATE INDEX IF NOT EXISTS idx_workspace_whatsapp_contacts_session ON workspace_whatsapp_contacts(workspace_session_id);
CREATE INDEX IF NOT EXISTS idx_workspace_whatsapp_contacts_thread ON workspace_whatsapp_contacts(workspace_thread_id);

-- WhatsApp message log for idempotency and delivery tracking
CREATE TABLE IF NOT EXISTS workspace_whatsapp_messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  contact_id TEXT,
  workspace_message_id TEXT,
  meta_message_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'sent', 'delivered', 'read', 'failed')),
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text', 'image', 'document', 'audio', 'video', 'template')),
  text_content TEXT,
  error_message TEXT,
  raw_payload_json TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(channel_id, meta_message_id),
  FOREIGN KEY (channel_id) REFERENCES workspace_whatsapp_channels(id) ON DELETE CASCADE,
  FOREIGN KEY (contact_id) REFERENCES workspace_whatsapp_contacts(id) ON DELETE SET NULL,
  FOREIGN KEY (workspace_message_id) REFERENCES workspace_messages(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_whatsapp_messages_contact ON workspace_whatsapp_messages(contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_whatsapp_messages_meta ON workspace_whatsapp_messages(meta_message_id);
CREATE INDEX IF NOT EXISTS idx_workspace_whatsapp_messages_channel ON workspace_whatsapp_messages(channel_id, created_at DESC);

-- Update workspace_whatsapp_channels updated_at timestamp
CREATE OR REPLACE FUNCTION update_workspace_whatsapp_channel_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_workspace_whatsapp_channel_timestamp ON workspace_whatsapp_channels;
CREATE TRIGGER update_workspace_whatsapp_channel_timestamp
  BEFORE UPDATE ON workspace_whatsapp_channels
  FOR EACH ROW
  EXECUTE FUNCTION update_workspace_whatsapp_channel_timestamp();

-- Update workspace_whatsapp_contacts updated_at timestamp
CREATE OR REPLACE FUNCTION update_workspace_whatsapp_contact_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_workspace_whatsapp_contact_timestamp ON workspace_whatsapp_contacts;
CREATE TRIGGER update_workspace_whatsapp_contact_timestamp
  BEFORE UPDATE ON workspace_whatsapp_contacts
  FOR EACH ROW
  EXECUTE FUNCTION update_workspace_whatsapp_contact_timestamp();

-- ============ Slash Command Configs ============

CREATE TABLE IF NOT EXISTS slash_command_configs (
  id TEXT PRIMARY KEY,
  command_key TEXT UNIQUE NOT NULL,
  tool_name TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  aliases TEXT NOT NULL,
  hint TEXT NOT NULL,
  icon TEXT,
  format_hint TEXT,
  enabled INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  updated_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_slash_commands_enabled ON slash_command_configs(enabled);
CREATE INDEX IF NOT EXISTS idx_slash_commands_tool ON slash_command_configs(tool_name);

-- Update workspace_whatsapp_messages updated_at timestamp
CREATE OR REPLACE FUNCTION update_workspace_whatsapp_message_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_workspace_whatsapp_message_timestamp ON workspace_whatsapp_messages;
CREATE TRIGGER update_workspace_whatsapp_message_timestamp
  BEFORE UPDATE ON workspace_whatsapp_messages
  FOR EACH ROW
  EXECUTE FUNCTION update_workspace_whatsapp_message_timestamp();

-- ============ Graph-Augmented RAG (Phase 2) ============

-- Query logs for graph-augmented retrieval analytics
CREATE TABLE IF NOT EXISTS query_logs (
  id BIGSERIAL PRIMARY KEY,
  query TEXT NOT NULL,
  category_slugs TEXT,
  graph_enabled BOOLEAN DEFAULT FALSE,
  graph_skipped BOOLEAN DEFAULT FALSE,
  skip_reason TEXT,
  latency_ms INTEGER,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_query_logs_created ON query_logs(created_at DESC);

-- Per-query retrieval traces for Phase 3 query observer
CREATE TABLE IF NOT EXISTS retrieval_traces (
  id BIGSERIAL PRIMARY KEY,
  query_log_id BIGINT REFERENCES query_logs(id) ON DELETE CASCADE,
  seed_entity_ids TEXT,
  ppr_top_entities TEXT,
  traversal_paths TEXT,
  graph_chunk_ids TEXT,
  final_chunk_ids TEXT,
  rerank_scores TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_retrieval_traces_query ON retrieval_traces(query_log_id);

-- Extraction failures for graph-augmented RAG (Phase 2)
CREATE TABLE IF NOT EXISTS extraction_failures (
  id BIGSERIAL PRIMARY KEY,
  qdrant_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  document_name TEXT,
  error TEXT NOT NULL,
  retry_count INTEGER DEFAULT 0,
  max_retries INTEGER DEFAULT 3,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_extraction_failures_qdrant ON extraction_failures(qdrant_id);

-- ============ Self-Evolving Knowledge Base ============

-- User feedback on assistant answers
CREATE TABLE IF NOT EXISTS user_feedback (
  id          TEXT PRIMARY KEY,
  query       TEXT NOT NULL,
  answer      TEXT NOT NULL,
  rating      TEXT NOT NULL CHECK (rating IN ('positive', 'negative')),
  correction  TEXT,
  category_slugs JSONB,
  workspace_id TEXT,
  user_id     INTEGER NOT NULL,
  thread_id   TEXT,
  message_id  TEXT NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  processed   BOOLEAN DEFAULT FALSE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_feedback_unique ON user_feedback(user_id, message_id);
CREATE INDEX IF NOT EXISTS idx_user_feedback_thread ON user_feedback(thread_id);
CREATE INDEX IF NOT EXISTS idx_user_feedback_processed ON user_feedback(processed, created_at);

-- Per-user opt-in/out preferences
CREATE TABLE IF NOT EXISTS user_evolved_kb_settings (
  user_id         INTEGER PRIMARY KEY,
  allow_learning  BOOLEAN DEFAULT TRUE,
  show_provenance BOOLEAN DEFAULT TRUE,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Feature flag at instance level
CREATE TABLE IF NOT EXISTS evolved_kb_settings (
  id              TEXT PRIMARY KEY DEFAULT 'default',
  enabled         BOOLEAN DEFAULT FALSE,
  shadow_mode     BOOLEAN DEFAULT TRUE,
  shadow_mode_sample_rate REAL DEFAULT 0.1,
  auto_approve_threshold REAL DEFAULT 0.95,
  pending_ttl_days INTEGER DEFAULT 30,
  rejected_ttl_days INTEGER DEFAULT 30,
  superseded_ttl_days INTEGER DEFAULT 90,
  orphaned_ttl_days INTEGER DEFAULT 30,
  verifier_model  TEXT,
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO evolved_kb_settings (id, enabled, shadow_mode) VALUES ('default', FALSE, TRUE)
ON CONFLICT (id) DO NOTHING;

-- ============ Vector Index Generation Manager ============

-- Logical → physical collection mapping for the generation-based reindex
-- strategy (plans/RAG_updates.md, plans/RAG_updates-review.md §Phase 1).
-- Phase 1 establishes the schema only; runtime resolution lands in Phase 2.
CREATE TABLE IF NOT EXISTS vector_index_generations (
  id BIGSERIAL PRIMARY KEY,
  logical_name TEXT NOT NULL,
  physical_name TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  status TEXT NOT NULL DEFAULT 'building'
    CHECK (status IN ('building', 'validating', 'active', 'retired', 'failed')),
  embedding_model TEXT,
  dimensions INTEGER,
  chunking_version INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ,
  retire_after TIMESTAMPTZ,
  notes TEXT,
  UNIQUE (logical_name, generation)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_vector_index_generations_active
  ON vector_index_generations(logical_name) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_vector_index_generations_status
  ON vector_index_generations(status);

-- Authorized local artifact previews and durable owner reviews

CREATE TABLE IF NOT EXISTS artifact_previews (
  cache_key TEXT PRIMARY KEY,
  upload_id INTEGER REFERENCES thread_uploads(id) ON DELETE CASCADE,
  output_id INTEGER REFERENCES thread_outputs(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  partition_key TEXT NOT NULL, source_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','active','ready','failed')),
  token TEXT NOT NULL, lease_until TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  render_version TEXT, page_count INTEGER, byte_size INTEGER NOT NULL DEFAULT 0,
  converted BOOLEAN NOT NULL,
  CHECK ((upload_id IS NOT NULL)::integer + (output_id IS NOT NULL)::integer = 1)
);
CREATE INDEX IF NOT EXISTS artifact_previews_expiry ON artifact_previews(expires_at);
CREATE TABLE IF NOT EXISTS artifact_preview_converter (
  id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT, lease_until TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO artifact_preview_converter(id) VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS artifact_preview_comments (
  id TEXT PRIMARY KEY,
  upload_id INTEGER REFERENCES thread_uploads(id) ON DELETE CASCADE,
  output_id INTEGER REFERENCES thread_outputs(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  partition_key TEXT NOT NULL, source_version TEXT NOT NULL, render_version TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('general','page','selection')),
  comment_text TEXT NOT NULL, selected_text TEXT, surrounding_context TEXT, page_number INTEGER,
  client_token TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((upload_id IS NOT NULL)::integer + (output_id IS NOT NULL)::integer = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS artifact_comment_upload_token ON artifact_preview_comments(owner_id, upload_id, source_version, client_token) WHERE upload_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS artifact_comment_output_token ON artifact_preview_comments(owner_id, output_id, source_version, client_token) WHERE output_id IS NOT NULL;

-- Hosted connectors foundation: 2026-10-25-hosted-connectors-v1

CREATE TABLE IF NOT EXISTS mcp_connections (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'notion_mcp' CHECK (provider = 'notion_mcp'),
  resource TEXT NOT NULL CHECK (resource = 'https://mcp.notion.com/mcp'),
  issuer TEXT NOT NULL CHECK (issuer = 'https://mcp.notion.com'),
  status TEXT NOT NULL CHECK (status IN ('pending','connected','identity_unresolved','reconnect_required','disconnected')),
  remote_user_id TEXT, remote_workspace_id TEXT,
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0),
  token_revision INTEGER NOT NULL DEFAULT 0,
  registration_ciphertext TEXT, grant_ciphertext TEXT,
  expires_at TIMESTAMPTZ,
  refresh_lease TEXT, refresh_lease_until TIMESTAMPTZ,
  oauth_started_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, owner_id, organization_id),
  CHECK ((remote_user_id IS NULL) = (remote_workspace_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS mcp_connection_remote_identity ON mcp_connections(owner_id, organization_id, resource, remote_user_id, remote_workspace_id) WHERE remote_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS mcp_connection_owner ON mcp_connections(owner_id, organization_id);
CREATE TABLE IF NOT EXISTS mcp_oauth_pending (
  state_hash TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  generation INTEGER NOT NULL, session_hash TEXT NOT NULL,
  context_ciphertext TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ,
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mcp_oauth_pending_expiry ON mcp_oauth_pending(expires_at);
CREATE TABLE IF NOT EXISTS knowledge_bindings (
  id TEXT PRIMARY KEY, connection_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0), contract TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, owner_id, organization_id),
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS knowledge_runs (
  id TEXT PRIMARY KEY, binding_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  submission_id TEXT NOT NULL, contract TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','active','succeeded','failed','uncertain','canceled')),
  checkpoint TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, organization_id, submission_id), UNIQUE (id, owner_id, organization_id),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS chat_source_turns (
  id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
  organization_id INTEGER NOT NULL REFERENCES organizations(id),
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL, policy TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, organization_id, thread_id, submission_id), UNIQUE (id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS connector_evidence (
  id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  record TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (turn_id, owner_id, organization_id) REFERENCES chat_source_turns(id, owner_id, organization_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connector_evidence_turn ON connector_evidence(turn_id);
CREATE INDEX IF NOT EXISTS connector_evidence_expiry ON connector_evidence(expires_at);
CREATE TABLE IF NOT EXISTS connector_task_authorizations (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  contract TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (id, owner_id, organization_id),
  FOREIGN KEY (run_id, owner_id, organization_id) REFERENCES knowledge_runs(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS connector_mutations (
  id TEXT PRIMARY KEY, authorization_id TEXT NOT NULL, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  operation_key TEXT NOT NULL, manifest_digest TEXT NOT NULL, manifest TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('prepared','dispatched','queued','accepted_unverified','succeeded','failed_no_side_effect','partial','canceled_before_dispatch','uncertain')),
  claim_token TEXT, lease_until TIMESTAMPTZ, receipt TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (authorization_id, operation_key),
  FOREIGN KEY (authorization_id, owner_id, organization_id) REFERENCES connector_task_authorizations(id, owner_id, organization_id)
);
CREATE INDEX IF NOT EXISTS connector_mutations_unsettled ON connector_mutations(outcome, lease_until) WHERE outcome IN ('dispatched','queued','accepted_unverified','partial','uncertain');

-- Additive knowledge read/source policy v2

CREATE TABLE IF NOT EXISTS thread_source_policies (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id), organization_id INTEGER NOT NULL REFERENCES organizations(id),
  revision INTEGER NOT NULL CHECK (revision > 0), policy TEXT NOT NULL,
  binding_id TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id)
);
-- Additive per-provider selection; binding_id remains the Notion-only legacy alias.
ALTER TABLE thread_source_policies ADD COLUMN IF NOT EXISTS provider_bindings TEXT NOT NULL DEFAULT '{}';


-- Additive bounded Notion draft authoring v3

CREATE TABLE IF NOT EXISTS notion_write_grants (
  binding_id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  binding_revision INTEGER NOT NULL CHECK (binding_revision > 0), revision INTEGER NOT NULL CHECK (revision > 0),
  enabled BOOLEAN NOT NULL, root_ids TEXT NOT NULL, scope_digest TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS notion_draft_tasks (
  id TEXT NOT NULL, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  binding_id TEXT NOT NULL, connection_id TEXT NOT NULL, request_digest TEXT NOT NULL,
  envelope_ciphertext TEXT NOT NULL, manifest_ciphertext TEXT, manifest_digest TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('prepared','dispatched','queued','accepted_unverified','succeeded','failed_no_side_effect','partial','canceled_before_dispatch','uncertain')),
  receipt TEXT, expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, owner_id, organization_id),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id),
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS notion_draft_locks (
  connection_id TEXT NOT NULL, target_id TEXT NOT NULL, task_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  PRIMARY KEY (connection_id, target_id),
  FOREIGN KEY (task_id, owner_id, organization_id) REFERENCES notion_draft_tasks(id, owner_id, organization_id),
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS notion_app_drafts (
  connection_id TEXT NOT NULL, page_id TEXT NOT NULL, binding_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  generation INTEGER NOT NULL, binding_revision INTEGER NOT NULL, grant_revision INTEGER NOT NULL,
  record_ciphertext TEXT NOT NULL, PRIMARY KEY (connection_id, page_id),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id),
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id)
);

-- Existing per-user OAuth vault prerequisite (same stable IDs and uniqueness as runtime).
CREATE TABLE IF NOT EXISTS user_connected_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft', 'github', 'notion')),
  user_email TEXT NOT NULL,
  display_name TEXT,
  access_token TEXT,
  refresh_token TEXT,
  scopes TEXT NOT NULL,
  token_expiry TIMESTAMPTZ,
  revoked BOOLEAN DEFAULT FALSE,
  last_error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_connected_accounts_unique ON user_connected_accounts(user_email, provider);
CREATE INDEX IF NOT EXISTS idx_user_connected_accounts_user ON user_connected_accounts(user_email);
CREATE INDEX IF NOT EXISTS idx_user_connected_accounts_provider ON user_connected_accounts(provider);

CREATE UNIQUE INDEX IF NOT EXISTS idx_drive_category_tenant ON categories(id, organization_id);
CREATE TABLE IF NOT EXISTS drive_bindings (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  organization_id INTEGER NOT NULL REFERENCES organizations(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  provider TEXT NOT NULL CHECK (provider IN ('google_drive', 'onedrive')),
  category_id INTEGER NOT NULL,
  resource_ids TEXT NOT NULL CHECK (jsonb_typeof(resource_ids::jsonb) = 'array' AND jsonb_array_length(resource_ids::jsonb) BETWEEN 1 AND 12),
  account_id TEXT NOT NULL REFERENCES user_connected_accounts(id) ON DELETE CASCADE,
  account_fingerprint TEXT NOT NULL CHECK (account_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, owner_id, organization_id),
  FOREIGN KEY (category_id, organization_id) REFERENCES categories(id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, organization_id) REFERENCES organization_memberships(user_id, organization_id)
);
CREATE INDEX IF NOT EXISTS idx_drive_bindings_owner ON drive_bindings(owner_id, organization_id);
CREATE INDEX IF NOT EXISTS idx_drive_bindings_account ON drive_bindings(account_id);

-- Generic, read-only multi-provider execution bookkeeping.

CREATE TABLE IF NOT EXISTS strict_source_read_runs (
  id TEXT PRIMARY KEY, turn_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  submission_id TEXT NOT NULL, contract TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','active','succeeded','failed','canceled')),
  checkpoint TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (turn_id, owner_id, organization_id),
  UNIQUE (owner_id, organization_id, submission_id),
  FOREIGN KEY (turn_id, owner_id, organization_id) REFERENCES chat_source_turns(id, owner_id, organization_id) ON DELETE CASCADE
);

-- Additive strict-turn retry checkpoint (historical attempts stay non-replayable).

ALTER TABLE chat_source_turns ADD COLUMN IF NOT EXISTS request_digest TEXT;
ALTER TABLE chat_source_turns ADD COLUMN IF NOT EXISTS output_checkpoint TEXT;

-- A review project has one versioned aggregate. Compare-and-swap on version
-- serializes decisions, including decisions about more than one discipline.
CREATE TABLE IF NOT EXISTS dev_review_projects (
  id UUID PRIMARY KEY,
  org INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewer INTEGER REFERENCES users(id) ON DELETE SET NULL,
  risk INTEGER REFERENCES users(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  body JSONB NOT NULL,
  updated TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (owner <> reviewer AND owner <> risk AND reviewer <> risk),
  CHECK (org IS NOT NULL OR (reviewer IS NULL AND risk IS NULL))
);
CREATE INDEX IF NOT EXISTS dev_review_owner ON dev_review_projects(org,owner,updated DESC);
CREATE INDEX IF NOT EXISTS dev_review_assignment ON dev_review_projects(org,reviewer,updated DESC);
CREATE INDEX IF NOT EXISTS dev_review_risk ON dev_review_projects(org,risk,updated DESC);
CREATE TABLE IF NOT EXISTS dev_review_events (
  project UUID NOT NULL REFERENCES dev_review_projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  request UUID NOT NULL,
  actor INTEGER NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  snapshot JSONB NOT NULL,
  PRIMARY KEY (project,version),
  UNIQUE (project,request)
);
