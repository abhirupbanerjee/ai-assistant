'use client';

import { useState, useEffect, useCallback, useRef, useMemo, Fragment } from 'react';
import { Search, Wrench, Eye, Check, RefreshCw, AlertCircle, Brain, Sparkles, AlertTriangle, ArrowDownUp } from 'lucide-react';
import type { ClaudeCheck } from '@/lib/services/claude-compatibility';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';

// ============ Types ============

interface LLMProvider {
  id: string;
  name: string;
  apiKeyConfigured: boolean;
  apiBase: string | null;
  enabled: boolean;
  kind?: 'direct' | 'aggregator' | 'local' | null;
}

type CatalogStatus = 'active' | 'new' | 'pending_changes' | 'retired';

interface PendingChange {
  field: string;
  oldValue: string | number | null;
  newValue: string | number | null;
}

interface DiscoveredModel {
  compatibility?: ClaudeCheck;
  id: string;
  name: string;
  provider: string;
  toolCapable: boolean;
  visionCapable: boolean;
  parallelToolCapable?: boolean;
  thinkingCapable?: boolean;
  forcedToolCapable?: boolean;
  maxInputTokens: number | null;
  maxOutputTokens: number;
  isEnabled: boolean;
  // Phase 0 catalog fields
  status?: CatalogStatus;
  pendingChanges?: PendingChange[];
  snapshotHash?: string | null;
}

function canAdd(model: DiscoveredModel) {
  return !model.isEnabled && (model.provider !== 'anthropic' || model.compatibility?.status === 'passed');
}

interface DiscoveryResult {
  success: boolean;
  provider: string;
  models: DiscoveredModel[];
  error?: string;
}

interface ModelDiscoveryModalProps {
  isOpen: boolean;
  onClose: () => void;
  providers: LLMProvider[];
  initialProvider?: string | null;
  onModelsAdded: () => void;
}

// ============ Component ============

export default function ModelDiscoveryModal({
  isOpen,
  onClose,
  providers,
  initialProvider,
  onModelsAdded,
}: ModelDiscoveryModalProps) {
  // State
  const [selectedProvider, setSelectedProvider] = useState<string>(initialProvider || providers[0]?.id || '');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discoveryResults, setDiscoveryResults] = useState<Map<string, DiscoveryResult>>(new Map());
  const [selectedModels, setSelectedModels] = useState<Map<string, DiscoveredModel>>(new Map());
  const [modelsToRemove, setModelsToRemove] = useState<Set<string>>(new Set());
  const [outputTokenOverrides, setOutputTokenOverrides] = useState<Map<string, number>>(new Map());
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);

  // Ref tracks current discoveryResults for cache checks inside effects without stale closures
  const discoveryResultsRef = useRef(discoveryResults);
  discoveryResultsRef.current = discoveryResults;

  // Current provider's discovery result
  const discoveryResult = discoveryResults.get(selectedProvider) ?? null;

  // Reset state when modal opens
  useEffect(() => {
    if (isOpen) {
      setSelectedProvider(initialProvider || providers[0]?.id || '');
      setSearchQuery('');
      setDiscoveryResults(new Map());
      setSelectedModels(new Map());
      setModelsToRemove(new Set());
      setOutputTokenOverrides(new Map());
      setSyncResult(null);
      setError(null);
    }
  }, [isOpen, initialProvider, providers]);

  // Phase 0: Sync catalog from provider (drift detection)
  const handleSync = useCallback(async (providerId: string) => {
    setIsSyncing(true);
    setSyncResult(null);
    setError(null);
    try {
      const res = await fetch(`/api/admin/model-catalog/sync?provider=${providerId}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Sync failed');
      }
      const r = data;
      setSyncResult(`Synced: ${r.newModels?.length || 0} new, ${r.changedModels?.length || 0} changed, ${r.retiredModels?.length || 0} retired`);
      // Re-discover models after sync to reflect catalog updates.
      // Clear the cache first so discoverModels actually hits the API,
      // then explicitly trigger a fresh fetch.
      setDiscoveryResults(prev => {
        const next = new Map(prev);
        next.delete(providerId);
        return next;
      });
      discoverModels(providerId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setIsSyncing(false);
    }
  }, []);

  // Discover models from provider (fetches only if not already cached)
  const discoverModels = useCallback(async (providerId: string) => {
    if (!providerId) return;

    setIsLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/admin/llm/discover?provider=${providerId}`);
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Failed to discover models');
      }

      setDiscoveryResults(prev => new Map(prev).set(providerId, data));
      // A refresh can invalidate a selection or change the limits we will save.
      setSelectedModels(prev => {
        const next = new Map(prev);
        const current = new Map<string, DiscoveredModel>((data.models ?? []).map((m: DiscoveredModel) => [m.id, m]));
        for (const [id, selected] of prev) {
          if (selected.provider !== providerId) continue;
          const model = current.get(id);
          if (!model || !canAdd(model)) next.delete(id);
          else next.set(id, model);
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to discover models');
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Load models when provider changes; skip fetch if already cached
  useEffect(() => {
    if (!isOpen || !selectedProvider) return;
    setError(null);
    if (!discoveryResultsRef.current.has(selectedProvider)) {
      discoverModels(selectedProvider);
    }
  }, [isOpen, selectedProvider, discoverModels]);

  // Filter models by search query
  const filteredModels = discoveryResult?.models.filter(model =>
    model.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    model.id.toLowerCase().includes(searchQuery.toLowerCase())
  ) || [];

  // Phase 0: Group models by catalog status for display
  const groupedModels = useMemo(() => {
    const groups: Record<CatalogStatus, DiscoveredModel[]> = {
      active: [],
      new: [],
      pending_changes: [],
      retired: [],
    };
    for (const model of filteredModels) {
      const status = model.status ?? (model.isEnabled ? 'active' : 'new');
      groups[status].push(model);
    }
    return groups;
  }, [filteredModels]);

  const statusGroupConfig: { status: CatalogStatus; label: string; icon: typeof Check; color: string }[] = [
    { status: 'active', label: 'Active', icon: Check, color: 'text-green-600' },
    { status: 'new', label: 'New', icon: Sparkles, color: 'text-blue-600' },
    { status: 'pending_changes', label: 'Pending Changes', icon: AlertTriangle, color: 'text-yellow-600' },
    { status: 'retired', label: 'Retired', icon: ArrowDownUp, color: 'text-gray-500' },
  ];

  // Toggle model selection (for new models to add) — stores full model object
  const toggleModel = (model: DiscoveredModel) => {
    if (!canAdd(model)) return;
    const next = new Map(selectedModels);
    if (next.has(model.id)) {
      next.delete(model.id);
    } else {
      next.set(model.id, model);
    }
    setSelectedModels(next);
  };

  // Toggle model removal (for enabled models)
  const toggleRemoveModel = (modelId: string) => {
    const newSet = new Set(modelsToRemove);
    if (newSet.has(modelId)) {
      newSet.delete(modelId);
    } else {
      newSet.add(modelId);
    }
    setModelsToRemove(newSet);
  };

  // Select all visible non-enabled models in current provider
  const selectAll = () => {
    const next = new Map(selectedModels);
    filteredModels.filter(canAdd).forEach(m => next.set(m.id, m));
    setSelectedModels(next);
  };

  // Clear selection for current provider's visible models only
  const clearSelection = () => {
    const currentIds = new Set(filteredModels.map(m => m.id));
    const next = new Map(selectedModels);
    for (const id of next.keys()) {
      if (currentIds.has(id)) next.delete(id);
    }
    setSelectedModels(next);
  };

  // Update output tokens for a model
  const setModelOutputTokens = (modelId: string, tokens: number) => {
    const newOverrides = new Map(outputTokenOverrides);
    newOverrides.set(modelId, tokens);
    setOutputTokenOverrides(newOverrides);
  };

  // Get output tokens for a model (override or default)
  const getModelOutputTokens = (model: DiscoveredModel): number => {
    const tokens = outputTokenOverrides.get(model.id) ?? model.maxOutputTokens;
    return model.provider === 'anthropic' ? Math.max(1, Math.min(tokens, model.maxOutputTokens)) : tokens;
  };

  // Save changes (add new models and remove deselected ones) across all providers
  const handleSaveChanges = async () => {
    if (selectedModels.size === 0 && modelsToRemove.size === 0) return;

    setIsSaving(true);
    setError(null);

    try {
      // Add new models from all providers
      if (selectedModels.size > 0) {
        const modelsToAdd = Array.from(selectedModels.values()).map(m => ({
          id: m.id,
          providerId: m.provider,
          displayName: m.name,
          toolCapable: m.toolCapable,
          visionCapable: m.visionCapable,
          parallelToolCapable: m.parallelToolCapable,
          thinkingCapable: m.thinkingCapable,
          forcedToolCapable: m.forcedToolCapable,
          maxInputTokens: m.maxInputTokens,
          maxOutputTokens: getModelOutputTokens(m),
        }));

        const res = await fetch('/api/admin/llm/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ models: modelsToAdd }),
        });

        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || 'Failed to add models');
        }
      }

      // Remove deselected models
      for (const modelId of modelsToRemove) {
        const res = await fetch(`/api/admin/llm/models/${modelId}`, {
          method: 'DELETE',
        });

        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || 'Failed to remove model');
        }
      }

      onModelsAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save changes');
    } finally {
      setIsSaving(false);
    }
  };

  // Get available providers
  const availableProviders = providers.filter(p => {
    // Must be enabled
    if (!p.enabled) return false;
    // Ollama local needs apiBase (not apiKey)
    if (p.id === 'ollama') return !!p.apiBase;
    // Ollama Cloud needs API key configured
    if (p.id === 'ollama-cloud') return p.apiKeyConfigured;
    // Other providers need API key
    return p.apiKeyConfigured;
  });

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Add Models"
      maxWidth="max-w-3xl"
    >
      <div className="space-y-4">
        {/* Provider Tabs */}
        <div className="flex gap-2 border-b pb-2">
          {availableProviders.map(provider => (
            <button
              key={provider.id}
              onClick={() => setSelectedProvider(provider.id)}
              className={`px-4 py-2 text-sm font-medium rounded-t-lg transition-colors ${
                selectedProvider === provider.id
                  ? 'bg-blue-50 text-blue-700 border-b-2 border-blue-600'
                  : 'text-gray-600 hover:bg-gray-50'
              }`}
            >
              {provider.name}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search models..."
            className="w-full pl-10 pr-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
        </div>

        {/* Error Message */}
        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-center gap-2 text-red-700">
            <AlertCircle size={16} />
            <span className="text-sm">{error}</span>
          </div>
        )}

        {/* Loading State */}
        {isLoading && (
          <div className="py-12 flex flex-col items-center gap-3">
            <Spinner size="lg" />
            <p className="text-sm text-gray-500">Discovering models from {availableProviders.find(p => p.id === selectedProvider)?.name}...</p>
          </div>
        )}

        {/* Discovery Error */}
        {!isLoading && discoveryResult && !discoveryResult.success && (
          <div className="py-8 text-center">
            <AlertCircle size={32} className="mx-auto text-red-400 mb-2" />
            <p className="text-red-600 font-medium">Failed to discover models</p>
            <p className="text-sm text-gray-500 mt-1">{discoveryResult.error}</p>
            <Button
              variant="secondary"
              onClick={() => {
                setDiscoveryResults(prev => {
                  const next = new Map(prev);
                  next.delete(selectedProvider);
                  return next;
                });
                discoverModels(selectedProvider);
              }}
              className="mt-4"
            >
              <RefreshCw size={14} className="mr-2" />
              Retry
            </Button>
          </div>
        )}

        {/* Models List */}
        {!isLoading && discoveryResult?.success && (
          <>
            {selectedProvider === 'anthropic' && (
              <div className="flex items-center justify-between gap-3 text-xs text-gray-600">
                <span>New Claude models must pass Anthropic’s input checks before enabling. No responses are generated.</span>
                <button type="button" className="shrink-0 text-blue-700 hover:underline"
                  disabled={isSyncing || isSaving} onClick={() => discoverModels(selectedProvider)}>
                  Recheck models
                </button>
              </div>
            )}
            {/* Selection controls + Sync button */}
            <div className="flex items-center justify-between text-sm">
              <div className="text-gray-500">
                Found {discoveryResult.models.length} models
                {filteredModels.length !== discoveryResult.models.length && ` (${filteredModels.length} shown)`}
              </div>
              <div className="flex items-center gap-3">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => handleSync(selectedProvider)}
                  disabled={isSyncing}
                  loading={isSyncing}
                >
                  <RefreshCw size={12} className="mr-1" />
                  Sync from provider
                </Button>
                <span className="text-gray-300">|</span>
                <button
                  onClick={selectAll}
                  className="text-blue-600 hover:text-blue-800"
                >
                  Select all
                </button>
                <span className="text-gray-300">|</span>
                <button
                  onClick={clearSelection}
                  className="text-gray-500 hover:text-gray-700"
                >
                  Clear
                </button>
              </div>
            </div>

            {/* Sync result */}
            {syncResult && (
              <div className="p-2 bg-green-50 border border-green-200 rounded-lg flex items-center gap-2 text-green-700 text-sm">
                <Check size={14} className="flex-shrink-0" />
                <span>{syncResult}</span>
              </div>
            )}

            {/* Models table — grouped by catalog status (Phase 0) */}
            <div className="max-h-80 overflow-y-auto border rounded-lg">
              {filteredModels.length === 0 ? (
                <div className="p-8 text-center text-gray-500">
                  {searchQuery ? 'No models match your search' : 'No models available'}
                </div>
              ) : (
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                        Select
                      </th>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                        Model
                      </th>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                        Capabilities
                      </th>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                        Max Output
                      </th>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {statusGroupConfig.map(({ status, label, icon: StatusIcon, color }) => {
                      const groupModels = groupedModels[status];
                      if (groupModels.length === 0) return null;
                      return (
                        <Fragment key={status}>
                          {/* Status group header row */}
                          <tr className="bg-gray-50/75">
                            <td colSpan={5} className="px-4 py-1.5">
                              <span className={`inline-flex items-center gap-1 text-xs font-semibold ${color}`}>
                                <StatusIcon size={12} />
                                {label} ({groupModels.length})
                              </span>
                            </td>
                          </tr>
                          {/* Model rows */}
                          {groupModels.map(model => (
                            <tr
                              key={model.id}
                              className={`${!model.isEnabled && !canAdd(model) ? 'cursor-not-allowed' : 'cursor-pointer'} ${
                                model.isEnabled && modelsToRemove.has(model.id)
                                  ? 'bg-red-50 hover:bg-red-100'
                                  : model.isEnabled
                                  ? 'hover:bg-gray-100'
                                  : selectedModels.has(model.id)
                                  ? 'bg-blue-50 hover:bg-blue-100'
                                  : 'hover:bg-blue-50'
                              }`}
                              onClick={() => model.isEnabled ? toggleRemoveModel(model.id) : toggleModel(model)}
                            >
                              <td className="px-4 py-3">
                                <input
                                  type="checkbox"
                                  aria-label={model.name}
                                  disabled={!model.isEnabled && !canAdd(model)}
                                  checked={model.isEnabled ? !modelsToRemove.has(model.id) : selectedModels.has(model.id)}
                                  onChange={() => model.isEnabled ? toggleRemoveModel(model.id) : toggleModel(model)}
                                  onClick={(e) => e.stopPropagation()}
                                  className={`rounded border-gray-300 focus:ring-blue-500 ${
                                    model.isEnabled ? 'text-green-600' : 'text-blue-600'
                                  }`}
                                />
                              </td>
                              <td className="px-4 py-3">
                                <div className="font-medium text-sm text-gray-900">
                                  {model.name}
                                  {model.status === 'new' && (
                                    <span className="ml-1 text-blue-500 text-xs">🆕</span>
                                  )}
                                </div>
                                <div className="text-xs text-gray-400">{model.id}</div>
                                {model.compatibility && (
                                  <p className={`mt-1 max-w-xs whitespace-normal text-xs ${
                                    model.compatibility.status === 'passed' ? 'text-green-700' : 'text-amber-800'
                                  }`}>
                                    {model.compatibility.status === 'passed' ? 'Input checks passed' : model.compatibility.message}
                                  </p>
                                )}
                                {/* Pending changes diff (self-describing providers only; hidden for Fireworks) */}
                                {model.pendingChanges && model.pendingChanges.length > 0 && (
                                  <div className="mt-1 space-y-0.5">
                                    {model.pendingChanges.map((change, i) => (
                                      <div key={i} className="text-xs text-yellow-600 flex items-center gap-1">
                                        <AlertTriangle size={10} />
                                        <span>{change.field}: {change.oldValue ?? '—'} → {change.newValue ?? '—'}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-2">
                                  {model.toolCapable && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-purple-100 text-purple-700" title="Tools">
                                      <Wrench size={10} className="mr-0.5" />
                                    </span>
                                  )}
                                  {model.visionCapable && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-blue-100 text-blue-700" title="Vision">
                                      <Eye size={10} className="mr-0.5" />
                                    </span>
                                  )}
                                  {model.thinkingCapable && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-emerald-100 text-emerald-700" title="Thinking">
                                      <Brain size={10} className="mr-0.5" />
                                    </span>
                                  )}
                                  {model.maxInputTokens && (
                                    <span className="text-xs text-gray-500">
                                      {(model.maxInputTokens / 1000).toFixed(0)}K
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                                {model.isEnabled ? (
                                  <span className="text-xs text-gray-500">
                                    {model.maxOutputTokens ? `${(model.maxOutputTokens / 1000).toFixed(0)}K` : '—'}
                                  </span>
                                ) : (
                                  <input
                                    type="number"
                                    value={getModelOutputTokens(model)}
                                    onChange={(e) => setModelOutputTokens(model.id, parseInt(e.target.value) || 0)}
                                    className="w-20 px-2 py-1 text-xs border rounded focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
                                    min={1}
                                    disabled={!canAdd(model)}
                                    max={model.provider === 'anthropic' ? model.maxOutputTokens : 100000}
                                  />
                                )}
                              </td>
                              <td className="px-4 py-3">
                                {model.isEnabled ? (
                                  modelsToRemove.has(model.id) ? (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs bg-red-100 text-red-700">
                                      Will Remove
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs bg-green-100 text-green-700">
                                      <Check size={10} className="mr-1" />
                                      Enabled
                                    </span>
                                  )
                                ) : (
                                  selectedModels.has(model.id) ? (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs bg-blue-100 text-blue-700">
                                      Will Add
                                    </span>
                                  ) : (
                                    <span className="text-xs text-gray-400">—</span>
                                  )
                                )}
                              </td>
                            </tr>
                          ))}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}

        {/* Footer */}
        <div className="flex items-center justify-between pt-4 border-t">
          <div className="text-sm text-gray-500">
            {(selectedModels.size > 0 || modelsToRemove.size > 0) && (
              <>
                {selectedModels.size > 0 && `${selectedModels.size} to add`}
                {selectedModels.size > 0 && modelsToRemove.size > 0 && ', '}
                {modelsToRemove.size > 0 && `${modelsToRemove.size} to remove`}
              </>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              onClick={handleSaveChanges}
              disabled={(selectedModels.size === 0 && modelsToRemove.size === 0) || isSaving || isLoading || isSyncing}
              loading={isSaving}
            >
              Save Changes
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
