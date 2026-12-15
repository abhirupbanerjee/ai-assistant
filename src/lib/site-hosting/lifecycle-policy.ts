import { assertStage, SiteError, type SiteStage } from './policy';

export interface LifecycleState {
  id: string;
  history_json: string;
  stage: SiteStage;
  draft_revision: string | null;
  live_revision: string | null;
  approved_revision: string | null;
}
export type SmokeStatus = 'not_run' | 'failed' | 'passed';

// Only the lifecycle writes event names. Free-text feedback is never evidence.
// Old rows, interrupted runs and history truncation all default to not run.
export function smokeStatus(state: LifecycleState): SmokeStatus {
  if (!state.draft_revision) return 'not_run';
  const history: { action: string; revision: string | null; note?: string }[] = JSON.parse(state.history_json);
  for (const event of history.reverse()) {
    if (event.revision !== state.draft_revision) continue;
    if (event.action === 'build' || event.action === 'feedback') break;
    if (event.action.startsWith('smoke_')) {
      if (event.note !== state.id) break;
      return event.action === 'smoke_passed' ? 'passed' : event.action === 'smoke_failed' ? 'failed' : 'not_run';
    }
  }
  return 'not_run';
}
/** Pure state machine shared by runtime mutations and unit tests. */
export function transitionSite(state: LifecycleState, action: string, revision?: unknown, ownerAction = false): Partial<LifecycleState> {
  switch (action) {
    case 'plan':
      assertStage(state.stage, ['plan', 'design']);
      return { stage: 'design', approved_revision: null };
    case 'design':
      assertStage(state.stage, ['design', 'build']);
      return { stage: 'build', approved_revision: null };
    case 'annotate':
    case 'build':
      if (action === 'annotate' && !ownerAction) throw new SiteError('EXPLICIT_OWNER_ACTION_REQUIRED', 403);
      assertStage(state.stage, action === 'annotate' ? ['preview', 'deploy', 'maintain'] : ['build', 'preview']);
      if (typeof revision !== 'string' || !revision) throw new SiteError('BUILD_REQUIRED', 409);
      return { stage: 'preview', draft_revision: revision, approved_revision: null };
    case 'feedback':
      assertStage(state.stage, ['preview', 'deploy']);
      return { stage: 'preview', approved_revision: null };
    case 'revise':
      return { stage: 'plan', draft_revision: null, approved_revision: null };
    case 'approve':
      if (!ownerAction) throw new SiteError('EXPLICIT_OWNER_ACTION_REQUIRED', 403);
      assertStage(state.stage, ['preview']);
      if (!state.draft_revision || revision !== state.draft_revision) throw new SiteError('REVISION_MISMATCH', 409);
      if (smokeStatus(state) !== 'passed') throw new SiteError('PREVIEW_SMOKE_REQUIRED', 409);
      return { stage: 'deploy', approved_revision: state.draft_revision };
    case 'deploy':
      if (!ownerAction) throw new SiteError('EXPLICIT_OWNER_ACTION_REQUIRED', 403);
      assertStage(state.stage, ['deploy']);
      if (!state.draft_revision || state.approved_revision !== state.draft_revision) throw new SiteError('PREVIEW_APPROVAL_REQUIRED', 409);
      if (smokeStatus(state) !== 'passed') throw new SiteError('PREVIEW_SMOKE_REQUIRED', 409);
      return { stage: 'maintain', live_revision: state.draft_revision };
    default: throw new SiteError('UNKNOWN_LIFECYCLE_ACTION');
  }
}
