import type { ProviderBindingSelection, SourcePolicy } from '../../types/hosted-connectors';

export interface SelectionIdentity { threadId: string | null; epoch: number; edit: number }
export interface SourceOperation {
  readonly signal: AbortSignal;
  isCurrent(): boolean;
  assertCurrent(): void;
  cancel(): void;
}

/** Abort is advisory: identity checks also protect against already-resolved fetch/JSON work. */
export class OperationCoordinator {
  private mounted = true;
  private operations = new Map<string, SourceOperation>();

  activate() { this.mounted = true; }
  dispose() {
    this.mounted = false;
    for (const operation of this.operations.values()) operation.cancel();
    this.operations.clear();
  }
  cancel(lane: string) { this.operations.get(lane)?.cancel(); this.operations.delete(lane); }
  pending(lane: string) { return this.operations.get(lane)?.isCurrent() ?? false; }
  start(lane: string, valid: () => boolean = () => true): SourceOperation {
    this.cancel(lane);
    const controller = new AbortController();
    const operation: SourceOperation = {
      signal: controller.signal,
      isCurrent: () => this.mounted && !controller.signal.aborted && this.operations.get(lane) === operation && valid(),
      assertCurrent: () => {
        if (!operation.isCurrent()) throw new Error('Source operation canceled; conversation or selection changed');
      },
      cancel: () => controller.abort(),
    };
    this.operations.set(lane, operation);
    if (!this.mounted) operation.cancel();
    return operation;
  }
  finish(lane: string, operation: SourceOperation) {
    if (this.operations.get(lane) === operation) this.operations.delete(lane);
  }
}

export async function guardedJson<T>(operation: SourceOperation, response: { json(): Promise<T> }): Promise<T> {
  operation.assertCurrent();
  const data = await response.json();
  operation.assertCurrent();
  return data;
}

export class SourceSelectionCoordinator extends OperationCoordinator {
  private epoch = 0;
  private edit = 0;
  private previousThread: string | null = null;
  constructor(private threadId: string | null) { super(); }

  /** Called on render, not just in a passive effect, so a switched thread is immediately fenced. */
  observeThread(threadId: string | null) {
    if (threadId === this.threadId) return;
    this.previousThread = this.threadId;
    this.threadId = threadId;
    this.epoch++;
    this.cancel('load');
    this.cancel('save');
    // Only a pending prepare's exact null -> target handoff may survive this transition.
    if (!this.pending('prepare')) this.cancel('prepare');
  }
  identity(): SelectionIdentity { return { threadId: this.threadId, epoch: this.epoch, edit: this.edit }; }
  shouldLoad(selection: { threadId: string | null; ready: boolean; identity: SelectionIdentity }) {
    return !this.pending('prepare') && !(selection.threadId === this.threadId && selection.ready &&
      selection.identity.epoch === this.epoch && selection.identity.edit === this.edit);
  }
  targetIdentity(target: string): SelectionIdentity {
    return { threadId: target, epoch: this.epoch + (this.threadId === target ? 0 : 1), edit: this.edit };
  }
  accepts(identity: SelectionIdentity, target: string): boolean {
    if (identity.edit !== this.edit) return false;
    if (identity.epoch === this.epoch && identity.threadId === this.threadId) {
      return identity.threadId === target || identity.threadId === null;
    }
    return identity.threadId === null && this.previousThread === null && this.threadId === target && identity.epoch + 1 === this.epoch;
  }
  edited() {
    this.edit++;
    this.cancel('load'); this.cancel('save'); this.cancel('prepare');
    return this.identity();
  }
  beginPrepare(identity: SelectionIdentity, target: string) {
    if (!this.accepts(identity, target)) throw new Error('Source settings changed or belong to another conversation');
    this.cancel('load');
    const operation = this.start('prepare', () => this.accepts(identity, target));
    operation.assertCurrent();
    return operation;
  }
}

export const autoSourcePolicy = (): Extract<SourcePolicy, { mode: 'auto' }> => ({ version: 1, mode: 'auto', webEnabled: true });
export const incompleteSourceSelection = (policy: SourcePolicy, bindings: ProviderBindingSelection) =>
  policy.mode === 'selected' && (!policy.sources.length || policy.sources.some(provider => !bindings[provider]));

/** Keep the legacy Notion-only alias, never replace it with a Drive binding. */
export function sourceSelectionPayload(policy: SourcePolicy, bindings: ProviderBindingSelection, expectedRevision: number) {
  const providerBindings: ProviderBindingSelection = policy.mode === 'selected'
    ? Object.fromEntries(policy.sources.filter(provider => bindings[provider]).map(provider => [provider, bindings[provider]])) : {};
  return { policy: structuredClone(policy), providerBindings, bindingId: providerBindings.notion ?? null, expectedRevision };
}
