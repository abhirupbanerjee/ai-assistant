'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronUp, ChevronDown, Settings2, Wrench, Eye, Star,
  MoreVertical, Trash2, EyeOff, Edit2, Check, FileText, Languages,
  Image, Mic, Database, Search, ExternalLink, CheckCircle, RotateCcw, Sparkles, Info,
  Zap, Brain, Loader2,
} from 'lucide-react';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';
import Modal from '@/components/ui/Modal';
import ProviderCard from './ProviderCard';
import ModelDiscoveryModal from './ModelDiscoveryModal';
import AutoModelLeaderboard from './AutoModelLeaderboard';

// ============ Types ============

interface LLMProvider {
  id: string;
  name: string;
  apiKey: string;
  apiKeyConfigured: boolean;
  apiBase: string | null;
  enabled: boolean;
  kind?: 'direct' | 'aggregator' | 'local' | null;
  createdAt: string;
  updatedAt: string;
}

interface EnabledModel {
  id: string;
  providerId: string;
  displayName: string;
  toolCapable: boolean;
  visionCapable: boolean;
  parallelToolCapable: boolean;
  thinkingCapable: boolean;
  forcedToolCapable: boolean;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  inputCostPer1M?: number | null;
  outputCostPer1M?: number | null;
  isDefault: boolean;
  enabled: boolean;
  catalogStatus?: 'new' | 'active' | 'retired';
  providerEnabled?: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

function needsActivation(model: EnabledModel) {
  return model.catalogStatus === 'new' || model.catalogStatus === 'retired';
}

interface DetailsResult {
  found: boolean;
  toolCapable: boolean;
  visionCapable: boolean;
  parallelToolCapable: boolean;
  thinkingCapable: boolean;
  forcedToolCapable: boolean;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  inputCostPer1M: number | null;
  outputCostPer1M: number | null;
  confidence: 'high' | 'medium' | 'low';
  source: 'fireworks' | 'web_search' | 'llm_knowledge' | 'pattern_match';
  sources: string[];
}

type SectionId = 'providers' | 'models' | 'auto-leaderboard';

// ============ Route Classification (Phase 0: driven by providers.kind) ============
//
// After Phase 0, route classification comes from the `providers.kind` field
// returned by the API. The frontend reads this from the API response rather
// than from a hardcoded frontend constant.
//
// Fallback sets are kept for backward compatibility during migration (when
// `kind` is not yet populated in the DB). Once migration is verified, the
// fallbacks can be removed.

const FALLBACK_ROUTE_2_PROVIDERS = new Set(['openai', 'anthropic', 'moonshot', 'deepseek', 'mistral', 'gemini']);
const FALLBACK_ROUTE_3_PROVIDERS = new Set(['ollama']);
const FALLBACK_ROUTE_5_PROVIDERS = new Set(['fireworks', 'ollama-cloud']);

/**
 * Build kind-based route classification from loaded providers.
 * Returns a map from provider ID → route number (2, 3, or 5).
 */
function buildRouteMap(providers: LLMProvider[]): Map<string, number> {
  const routeMap = new Map<string, number>();
  for (const p of providers) {
    if (p.kind === 'direct') {
      routeMap.set(p.id, 2);
    } else if (p.kind === 'local') {
      routeMap.set(p.id, 3);
    } else if (p.kind === 'aggregator') {
      routeMap.set(p.id, 5);
    } else if (FALLBACK_ROUTE_5_PROVIDERS.has(p.id)) {
      routeMap.set(p.id, 5);
    } else if (FALLBACK_ROUTE_3_PROVIDERS.has(p.id)) {
      routeMap.set(p.id, 3);
    } else if (FALLBACK_ROUTE_2_PROVIDERS.has(p.id)) {
      routeMap.set(p.id, 2);
    } else {
      routeMap.set(p.id, 2); // default to route 2
    }
  }
  return routeMap;
}

/**
 * Determine a model's route from the provider's kind (or fallback patterns).
 */
function isRoute5Model(modelId: string, routeMap?: Map<string, number>): boolean {
  // Check by provider prefix if routeMap is available
  if (routeMap) {
    for (const [providerId, route] of routeMap) {
      if (route === 5 && (modelId.startsWith(`${providerId}/`) || modelId.startsWith(`${providerId}-`))) {
        return true;
      }
    }
  }
  // Fallback pattern match (backward compat)
  return modelId.startsWith('fireworks/') || modelId.startsWith('ollama-cloud/') || modelId.endsWith('-cloud') || modelId.includes(':cloud');
}

function isRoute3Model(modelId: string, routeMap?: Map<string, number>): boolean {
  if (routeMap) {
    for (const [providerId, route] of routeMap) {
      if (route === 3 && (modelId.startsWith(`${providerId}/`) || modelId.startsWith(`${providerId}-`))) {
        return true;
      }
    }
  }
  return modelId.startsWith('ollama-') || modelId.startsWith('ollama/');
}

function isRoute2Model(modelId: string, routeMap?: Map<string, number>): boolean {
  if (routeMap) {
    for (const [providerId, route] of routeMap) {
      if (route === 2 && (modelId.startsWith(`${providerId}/`) || modelId.startsWith(`${providerId}-`))) {
        return true;
      }
    }
  }
  // Fallback pattern match (backward compat)
  return modelId.startsWith('anthropic/') || modelId.startsWith('claude-')
    || modelId.startsWith('moonshot/')
    || modelId.startsWith('deepseek-') || modelId.startsWith('deepseek/')
    || modelId.startsWith('mistral/') || modelId.startsWith('mistral-')
    || modelId.startsWith('codestral/') || modelId.startsWith('codestral-')
    || modelId.startsWith('pixtral/') || modelId.startsWith('pixtral-')
    || modelId.startsWith('gemini/') || modelId.startsWith('gemini-')
    || modelId.startsWith('openai/') || modelId.startsWith('gpt-')
    || modelId.startsWith('o1') || modelId.startsWith('o3') || modelId.startsWith('o4');
}

function isRoute2Provider(providerId: string, routeMap?: Map<string, number>): boolean {
  if (routeMap && routeMap.has(providerId)) {
    return routeMap.get(providerId) === 2;
  }
  return FALLBACK_ROUTE_2_PROVIDERS.has(providerId);
}

function isRoute3Provider(providerId: string, routeMap?: Map<string, number>): boolean {
  if (routeMap && routeMap.has(providerId)) {
    return routeMap.get(providerId) === 3;
  }
  return FALLBACK_ROUTE_3_PROVIDERS.has(providerId);
}

function isRoute5Provider(providerId: string, routeMap?: Map<string, number>): boolean {
  if (routeMap && routeMap.has(providerId)) {
    return routeMap.get(providerId) === 5;
  }
  return FALLBACK_ROUTE_5_PROVIDERS.has(providerId);
}

// ============ Component ============

export default function UnifiedLLMSettings({ readOnly = false }: { readOnly?: boolean }) {
  // Section expand/collapse
  const [expandedSections, setExpandedSections] = useState<Set<SectionId>>(
    new Set(['providers', 'models'])
  );

  // Provider & model state
  const [providers, setProviders] = useState<LLMProvider[]>([]);
  const [enabledModels, setEnabledModels] = useState<EnabledModel[]>([]);

  const [savingFallback, setSavingFallback] = useState(false);
  const [fallbackOptions, setFallbackOptions] = useState<Array<{
    id: string; displayName: string; costPerMillionEach: number | null;
  }> | null>(null);
  const [fallbackModelId, setFallbackModelId] = useState<string | null>(null);


  // UI state
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Model actions state
  const [showDiscoveryModal, setShowDiscoveryModal] = useState(false);
  const [selectedProviderForDiscovery, setSelectedProviderForDiscovery] = useState<string | null>(null);
  const [activeModelMenu, setActiveModelMenu] = useState<string | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const [editingModel, setEditingModel] = useState<string | null>(null);
  const [editedDisplayName, setEditedDisplayName] = useState('');
  const [editingMaxOutput, setEditingMaxOutput] = useState<string | null>(null);
  const [editedMaxOutput, setEditedMaxOutput] = useState<number>(0);
  const [editingMaxOutputError, setEditingMaxOutputError] = useState<string | null>(null);
  const [editingMaxInput, setEditingMaxInput] = useState<string | null>(null);
  const [editedMaxInput, setEditedMaxInput] = useState<number>(0);
  const [editingMaxInputError, setEditingMaxInputError] = useState<string | null>(null);

  // Cost editing state
  const [editingInputCost, setEditingInputCost] = useState<string | null>(null);
  const [editedInputCost, setEditedInputCost] = useState<number | ''>('');
  const [editingInputCostError, setEditingInputCostError] = useState<string | null>(null);
  const [editingOutputCost, setEditingOutputCost] = useState<string | null>(null);
  const [editedOutputCost, setEditedOutputCost] = useState<number | ''>('');
  const [editingOutputCostError, setEditingOutputCostError] = useState<string | null>(null);

  // Routes settings for route-aware gating
  const [routesSettings, setRoutesSettings] = useState<{
    route2Enabled: boolean;
    route3Enabled: boolean;
    route5Enabled: boolean;
    primaryRoute: 'route2' | 'route3' | 'route5';
  } | null>(null);

  // Inline action errors
  const [fallbackError, setFallbackError] = useState<{ modelId: string; msg: string } | null>(null);
  const [toggleError, setToggleError] = useState<{ modelId: string; field: string; msg: string } | null>(null);

  // Get Details state
  const [fetchingDetails, setFetchingDetails] = useState<string | null>(null);
  const [detailsPreview, setDetailsPreview] = useState<{ modelId: string; data: DetailsResult; applyError?: string } | null>(null);
// Bulk "Clear All" state
const [showClearAllConfirm, setShowClearAllConfirm] = useState(false);
const [clearingAll, setClearingAll] = useState(false);
const [clearAllError, setClearAllError] = useState<string | null>(null);

// Model list filters
type ModelStatusFilter = 'all' | 'enabled' | 'disabled';
const [modelStatusFilter, setModelStatusFilter] = useState<ModelStatusFilter>('all');
const [modelProviderFilter, setModelProviderFilter] = useState<string>('all');



  // ============ Route Gating (derived) ============

  const allRoutesEnabled = routesSettings?.route2Enabled && routesSettings?.route3Enabled && routesSettings?.route5Enabled;
  const route2Disabled = routesSettings ? !routesSettings.route2Enabled : false;
  const route3Disabled = routesSettings ? !routesSettings.route3Enabled : false;
  const route5Disabled = routesSettings ? !routesSettings.route5Enabled : false;

  // Phase 0: Build route map from providers.kind (API-driven, not hardcoded)
  const routeMap = useMemo(() => buildRouteMap(providers), [providers]);

  const isModelOnDisabledRoute = (modelId: string) => {
    if (!routesSettings || allRoutesEnabled) return false;
    // NOTE: Route 5 MUST be checked first
    if (isRoute5Model(modelId, routeMap)) return route5Disabled;
    if (isRoute3Model(modelId, routeMap)) return route3Disabled;
    return route2Disabled;
  };

  const isProviderOnDisabledRoute = (providerId: string) => {
    if (!routesSettings || allRoutesEnabled) return false;
    // NOTE: Route 5 MUST be checked first
    if (isRoute5Provider(providerId, routeMap)) return route5Disabled;
    if (isRoute3Provider(providerId, routeMap)) return route3Disabled;
    return route2Disabled;
  };

  // ============ Helpers ============

  const toggleSection = (id: SectionId) => {
    setExpandedSections(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const formatDate = (date: Date | string | undefined) => {
    if (!date) return 'Never';
    const d = typeof date === 'string' ? new Date(date) : date;
    return d.toLocaleString();
  };

  const showSuccess = (msg: string) => {
    setSuccess(msg);
    setTimeout(() => setSuccess(null), 3000);
  };

  const getProviderName = (providerId: string) => {
    const provider = providers.find(p => p.id === providerId);
    return provider?.name || providerId;
  };

  const configuredProviders = providers.filter(p => {
    // Ollama local is configured if apiBase exists (no API key needed)
    if (p.id === 'ollama') return !!p.apiBase;
    // Ollama Cloud is configured only if API key exists
    if (p.id === 'ollama-cloud') return p.apiKeyConfigured;
    // Other providers need API key
    return p.apiKeyConfigured;
  });

  // ============ Data Loading ============

  const fetchProviders = useCallback(async () => {
    const res = await fetch('/api/admin/llm/providers');
    if (!res.ok) throw new Error('Failed to fetch providers');
    const data = await res.json();
    setProviders(data.providers || []);
  }, []);

  const fetchFallback = useCallback(async () => {
    const fallback = await fetch('/api/admin/settings/llm-fallback');
    if (!fallback.ok) {
      setFallbackOptions(null);
      return;
    }
    const data = await fallback.json();
    setFallbackModelId(data.settings.universalFallback);
    setFallbackOptions(data.eligibleFallbackModels);
  }, []);

  const fetchModels = useCallback(async () => {
    const res = await fetch('/api/admin/llm/models');
    if (!res.ok) throw new Error('Failed to fetch models');
    setEnabledModels((await res.json()).models || []);
    await fetchFallback().catch(() => setFallbackOptions(null));
  }, [fetchFallback]);

  const fetchRoutesSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/settings/routes');
      if (!res.ok) return;
      const data = await res.json();
      setRoutesSettings(data.settings);
    } catch {
      // Non-critical — degrade gracefully (no gating)
    }
  }, []);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      await Promise.all([fetchProviders(), fetchModels(), fetchRoutesSettings()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings');
    } finally {
      setIsLoading(false);
    }
  }, [fetchProviders, fetchModels, fetchRoutesSettings]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // ============ Provider Actions ============

  const handleProviderUpdate = async (providerId: string, updates: { apiKey?: string; apiBase?: string; enabled?: boolean }) => {
    try {
      const res = await fetch(`/api/admin/llm/providers/${providerId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      if (!res.ok) throw new Error('Failed to update provider');
      await Promise.all([fetchProviders(), fetchModels()]);
      showSuccess('Provider updated successfully');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update provider');
    }
  };

  const handleTestProvider = async (providerId: string): Promise<{ success: boolean; message: string }> => {
    try {
      const res = await fetch(`/api/admin/llm/providers/${providerId}/test`, { method: 'POST' });
      const data = await res.json();
      return { success: data.success, message: data.message };
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Connection test failed' };
    }
  };

  // ============ Model Actions ============

  const handleSetDefault = async (modelId: string) => {
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isDefault: true }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Failed to set default model');
      await fetchModels();
      showSuccess('Default model updated');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to set default model');
    }
    setActiveModelMenu(null);
    setMenuAnchor(null);
  };

  const handleToggleModel = async (modelId: string, enabled: boolean) => {
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Failed to update model');
      await fetchModels();
      showSuccess(enabled ? 'Model enabled' : 'Model disabled');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update model');
    }
    setActiveModelMenu(null);
    setMenuAnchor(null);
  };

  const handleDeleteModel = async (modelId: string) => {
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to remove model');
      setDetailsPreview(prev => prev?.modelId === modelId ? null : prev);
      await fetchModels();
      showSuccess('Model removed');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove model');
    }
    setActiveModelMenu(null);
    setMenuAnchor(null);
  };

  // Models eligible for the "Clear All" action — everything except the default
  // and the configured universal fallback. The server re-validates this, but
  // computing it on the client lets us disable the button and show an accurate
  // count in the confirmation modal.
  const clearableModels = enabledModels.filter(
    m => fallbackOptions !== null && !m.isDefault && m.id !== fallbackModelId && m.providerEnabled !== false
  );

  // Build the list of providers that have enabled models (for the provider filter dropdown)
  const modelProvidersWithModels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const m of enabledModels) {
      if (!seen.has(m.providerId)) {
        seen.set(m.providerId, getProviderName(m.providerId));
      }
    }
    return Array.from(seen.entries()).map(([id, name]) => ({ id, name }));
  }, [enabledModels, providers]);

  // Apply status + provider filters to the enabled models list
  const filteredEnabledModels = useMemo(() => {
    return enabledModels.filter(m => {
      // Provider filter
      if (modelProviderFilter !== 'all' && m.providerId !== modelProviderFilter) return false;
      // Status filter (respect route-off and provider-off as "disabled")
      const routeOff = isModelOnDisabledRoute(m.id);
      const isDisabled = !m.enabled || needsActivation(m) || m.providerEnabled === false || routeOff;
      if (modelStatusFilter === 'enabled' && isDisabled) return false;
      if (modelStatusFilter === 'disabled' && !isDisabled) return false;
      return true;
    });
  }, [enabledModels, modelStatusFilter, modelProviderFilter, routesSettings, routeMap]);

  const handleClearAllModels = async () => {
    setClearAllError(null);
    const idsToDelete = clearableModels.map(m => m.id);
    if (idsToDelete.length === 0) {
      setShowClearAllConfirm(false);
      return;
    }
    setClearingAll(true);
    try {
      const res = await fetch('/api/admin/llm/models/batch', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: idsToDelete }),
      });
      const data = await res.json().catch(() => ({})) as { message?: string; error?: string; deleted?: number };
      if (!res.ok) {
        throw new Error(data.error || `Failed (${res.status})`);
      }
      await fetchModels();
      setShowClearAllConfirm(false);
      showSuccess(data.message || `Removed ${data.deleted ?? idsToDelete.length} models`);
    } catch (err) {
      setClearAllError(err instanceof Error ? err.message : 'Failed to clear models');
    } finally {
      setClearingAll(false);
    }
  };

  const handleEditDisplayName = async (modelId: string) => {
    if (!editedDisplayName.trim()) return;
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: editedDisplayName.trim() }),
      });
      if (!res.ok) throw new Error('Failed to update display name');
      await fetchModels();
      setEditingModel(null);
      setEditedDisplayName('');
      showSuccess('Display name updated');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update display name');
    }
  };

  const handleEditMaxOutput = async (modelId: string) => {
    if (editedMaxOutput < 100 || editedMaxOutput > 2000000) {
      setEditingMaxOutputError('Must be between 100 and 2,000,000');
      return;
    }
    setEditingMaxOutputError(null);
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxOutputTokens: editedMaxOutput }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(errData.error || `Failed (${res.status})`);
      }
      await fetchModels();
      setEditingMaxOutput(null);
      setEditedMaxOutput(0);
      showSuccess('Max output tokens updated');
    } catch (err) {
      setEditingMaxOutputError(err instanceof Error ? err.message : 'Failed to update');
    }
  };

  const handleModelsAdded = async () => {
    await fetchModels();
    setShowDiscoveryModal(false);
    setSelectedProviderForDiscovery(null);
    showSuccess('Models updated successfully');
  };

  // ============ New Model Capability Actions ============

  const handleToggleCapability = async (modelId: string, field: 'toolCapable' | 'visionCapable' | 'parallelToolCapable' | 'thinkingCapable' | 'forcedToolCapable', current: boolean) => {
    setToggleError(null);
    // Optimistic update
    setEnabledModels(prev => prev.map(m => m.id === modelId ? { ...m, [field]: !current } : m));
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: !current }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({})) as { error?: string };
        // Revert optimistic update on server error
        setEnabledModels(prev => prev.map(m => m.id === modelId ? { ...m, [field]: current } : m));
        setToggleError({ modelId, field, msg: errData.error || `Failed to save (${res.status})` });
        return;
      }
      // Update model state directly from response — avoids a second round-trip and
      // prevents fetchModels() failures from incorrectly reverting a successful save.
      const { model: updated } = await res.json() as { model: EnabledModel };
      setEnabledModels(prev => prev.map(m => m.id === modelId ? { ...m, ...updated } : m));
      if (field === 'toolCapable' || field === 'visionCapable') {
        await fetchFallback().catch(() => setFallbackOptions(null));
      }
      const labels: Record<string, string> = { toolCapable: 'Tools', visionCapable: 'Vision', parallelToolCapable: 'Parallel', thinkingCapable: 'Thinking', forcedToolCapable: 'Forced Tools' };
      showSuccess(`${labels[field] || field} ${!current ? 'enabled' : 'disabled'}`);
    } catch (err) {
      // Revert on network/parse error
      setEnabledModels(prev => prev.map(m => m.id === modelId ? { ...m, [field]: current } : m));
      setToggleError({ modelId, field, msg: err instanceof Error ? err.message : 'Failed to update' });
    }
  };

  const handleEditMaxInput = async (modelId: string) => {
    if (editedMaxInput < 1000 || editedMaxInput > 10000000) {
      setEditingMaxInputError('Must be between 1,000 and 10,000,000');
      return;
    }
    setEditingMaxInputError(null);
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxInputTokens: editedMaxInput }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(errData.error || `Failed (${res.status})`);
      }
      await fetchModels();
      setEditingMaxInput(null);
      setEditedMaxInput(0);
      showSuccess('Max input tokens updated');
    } catch (err) {
      setEditingMaxInputError(err instanceof Error ? err.message : 'Failed to update');
    }
  };

  const handleEditInputCost = async (modelId: string) => {
    const value = typeof editedInputCost === 'number' ? editedInputCost : Number.parseFloat(editedInputCost as string);
    if (Number.isNaN(value) || value < 0) {
      setEditingInputCostError('Must be a positive number');
      return;
    }
    setEditingInputCostError(null);
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inputCostPer1M: value }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(errData.error || `Failed (${res.status})`);
      }
      await fetchModels();
      setEditingInputCost(null);
      setEditedInputCost('');
      showSuccess('Input cost updated');
    } catch (err) {
      setEditingInputCostError(err instanceof Error ? err.message : 'Failed to update');
    }
  };

  const handleEditOutputCost = async (modelId: string) => {
    const value = typeof editedOutputCost === 'number' ? editedOutputCost : Number.parseFloat(editedOutputCost as string);
    if (Number.isNaN(value) || value < 0) {
      setEditingOutputCostError('Must be a positive number');
      return;
    }
    setEditingOutputCostError(null);
    try {
      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outputCostPer1M: value }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(errData.error || `Failed (${res.status})`);
      }
      await fetchModels();
      setEditingOutputCost(null);
      setEditedOutputCost('');
      showSuccess('Output cost updated');
    } catch (err) {
      setEditingOutputCostError(err instanceof Error ? err.message : 'Failed to update');
    }
  };

  const handleSetFallback = async (modelId: string | null) => {
    if (savingFallback || !fallbackOptions) return;
    setSavingFallback(true);
    setFallbackError(null);
    setError(null);
    try {
      const res = await fetch('/api/admin/settings/llm-fallback', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ universalFallback: modelId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update fallback model');
      setFallbackModelId(data.settings.universalFallback);
      showSuccess(modelId ? 'Preferred fallback saved' : 'Automatic low-cost fallback enabled');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update fallback model';
      if (modelId) setFallbackError({ modelId, msg });
      setError(msg);
    } finally {
      setSavingFallback(false);
    }
    setActiveModelMenu(null);
    setMenuAnchor(null);
  };

  const handleGetDetails = async (modelId: string) => {
    setFetchingDetails(modelId);
    setDetailsPreview(null);
    setActiveModelMenu(null);
    setMenuAnchor(null);
    try {
      const res = await fetch(`/api/admin/llm/models/get-details?id=${encodeURIComponent(modelId)}`, { method: 'POST' });
      const data = await res.json() as DetailsResult;
      if (!res.ok) throw new Error('Failed to get model details');
      setDetailsPreview({ modelId, data });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to get model details');
    } finally {
      setFetchingDetails(null);
    }
  };

  const handleApplyDetails = async (modelId: string, data: DetailsResult, mode: 'tokens' | 'costs') => {
    setDetailsPreview(prev => prev ? { ...prev, applyError: undefined } : prev);
    try {
      // Only apply token limits or costs from Get Details — tool/vision capabilities are
      // managed manually via the toggle buttons to avoid overwriting admin settings.
      const updates: Record<string, unknown> = {};
      if (mode === 'tokens') {
        if (data.maxInputTokens !== null) updates.maxInputTokens = data.maxInputTokens;
        if (data.maxOutputTokens !== null) updates.maxOutputTokens = data.maxOutputTokens;
      }
      if (mode === 'costs') {
        if (data.inputCostPer1M !== null) updates.inputCostPer1M = data.inputCostPer1M;
        if (data.outputCostPer1M !== null) updates.outputCostPer1M = data.outputCostPer1M;
      }

      if (Object.keys(updates).length === 0) {
        setDetailsPreview(null);
        return;
      }

      const res = await fetch(`/api/admin/llm/models/${modelId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(errData.error || `Failed to apply (${res.status})`);
      }
      await fetchModels();
      setDetailsPreview(null);
      showSuccess(mode === 'tokens' ? 'Token limits applied' : 'Costs applied');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to apply details';
      setDetailsPreview(prev => prev ? { ...prev, applyError: msg } : prev);
    }
  };

  // ============ Section Header Component ============

  const SectionHeader = ({ id, title, subtitle, children }: {
    id: SectionId; title: string; subtitle: string; children?: React.ReactNode;
  }) => (
    <div
      className="px-6 py-4 border-b cursor-pointer hover:bg-gray-50 transition-colors"
      onClick={() => toggleSection(id)}
    >
      <div className="admin-toolbar flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button className="p-1 hover:bg-gray-100 rounded">
            {expandedSections.has(id)
              ? <ChevronUp size={18} className="text-gray-500" />
              : <ChevronDown size={18} className="text-gray-500" />}
          </button>
          <div>
            <h3 className="font-semibold text-gray-900">{title}</h3>
            <p className="text-sm text-gray-500">{subtitle}</p>
          </div>
        </div>
        {children && <div className="admin-actions flex items-center gap-2" onClick={(e) => e.stopPropagation()}>{children}</div>}
      </div>
    </div>
  );

  // ============ Render ============

  if (isLoading) {
    return <div className="flex items-center justify-center py-12"><Spinner size="lg" /></div>;
  }

  return (
    <div className={`space-y-6 ${readOnly ? '[&_input]:pointer-events-none [&_select]:pointer-events-none [&_textarea]:pointer-events-none [&_input]:opacity-75 [&_select]:opacity-75' : ''}`}>
      {/* Header */}
      <div>
        <h2 className="text-xl font-semibold text-gray-900">LLM Settings</h2>
        <p className="text-sm text-gray-500 mt-1">
          {readOnly ? 'Current provider and model configuration (view only).' : 'Manage providers and models. Click capabilities to toggle, click token values to edit.'}
        </p>
      </div>

      {/* Alerts */}
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between">
          <p className="text-sm text-red-700">{error}</p>
          <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700">×</button>
        </div>
      )}
      {success && (
        <div className="p-3 bg-green-50 border border-green-200 rounded-lg flex items-center gap-2">
          <CheckCircle size={16} className="text-green-600" />
          <p className="text-sm text-green-700">{success}</p>
        </div>
      )}

      {/* Route gating banner */}
      {routesSettings && !allRoutesEnabled && (
        <div className="flex items-start gap-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
          <Info size={18} className="text-blue-600 mt-0.5 shrink-0" />
          <div className="text-sm text-blue-800">
            <span className="font-medium">
              {[
                route2Disabled && 'Route 2 (Direct Providers)',
                route3Disabled && 'Route 3 (Ollama)',
              ].filter(Boolean).join(', ')}{' '}
              {[route2Disabled, route3Disabled].filter(Boolean).length > 1 ? 'are' : 'is'} disabled.
            </span>
            {' '}Providers and models for disabled routes are view-only. Default and fallback models must be selected from enabled routes.{' '}
            <a href="/admin?tab=settings&section=routes" className="text-blue-600 underline hover:text-blue-800">
              Go to Routes
            </a>
          </div>
        </div>
      )}

      <section className="bg-white rounded-lg border shadow-sm p-4 space-y-2">
        <label htmlFor="fallback-model" className="block font-medium">Fallback model</label>
        {fallbackOptions ? (
          <>
            <select id="fallback-model" className="border rounded p-2 w-full max-w-xl text-sm"
              value={fallbackModelId ?? ''} disabled={savingFallback}
              onChange={event => handleSetFallback(event.target.value || null)}>
              <option value="">Automatic · lowest estimated cost</option>
              {fallbackModelId && !fallbackOptions.some(m => m.id === fallbackModelId) &&
                <option disabled value={fallbackModelId}>{fallbackModelId} (unavailable)</option>}
              {fallbackOptions.map(m => (
                <option key={m.id} value={m.id}>
                  {m.displayName}{m.displayName !== m.id ? ' (' + m.id + ')' : ''} · {m.costPerMillionEach == null
                    ? 'price unknown' : '$' + Number(m.costPerMillionEach.toFixed(6))}
                </option>
              ))}
            </select>
            <p className="text-xs text-gray-600">
              Choose a preferred backup or use automatic selection. If the preferred model is unavailable,
              automatic selection uses the lowest known total price for 1M input and 1M output tokens.
              Only healthy, active models with tools and vision on enabled routes qualify.
            </p>
            {fallbackModelId && !fallbackOptions.some(m => m.id === fallbackModelId) &&
              <p role="status" className="text-sm text-amber-800">The saved preference is unavailable. Automatic selection applies.</p>}
            {!fallbackOptions.some(m => m.costPerMillionEach != null) &&
              <p className="text-sm text-amber-800">No priced backup is available for automatic selection.</p>}
          </>
        ) : <p className="text-sm text-amber-800">Fallback settings unavailable.</p>}
      </section>

      {/* ============ Section 1: Providers ============ */}
      <div className="bg-white rounded-lg border shadow-sm">
        <SectionHeader id="providers" title="Providers" subtitle="Configure API keys for LLM providers" />
        {expandedSections.has('providers') && (
          <div className="p-6 space-y-4">
            {providers.map(provider => {
              const routeDisabled = isProviderOnDisabledRoute(provider.id);
              return (
                <div key={provider.id} className={routeDisabled ? 'opacity-50 pointer-events-none' : ''}>
                  <ProviderCard
                    provider={provider}
                    onUpdate={(updates) => handleProviderUpdate(provider.id, updates)}
                    onTest={() => handleTestProvider(provider.id)}
                    onSync={async () => {
                      try {
                        const res = await fetch(`/api/admin/model-catalog/sync?provider=${provider.id}`, { method: 'POST' });
                        if (!res.ok) {
                          const data = await res.json();
                          throw new Error(data.error || 'Sync failed');
                        }
                        const result = await res.json();
                        const r = result;
                        const summary = `${r.newModels?.length || 0} new, ${r.changedModels?.length || 0} changed, ${r.retiredModels?.length || 0} retired`;
                        showSuccess(`Synced ${provider.id}: ${summary}`);
                        await loadData();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Sync failed');
                      }
                    }}
                  />
                  {routeDisabled && (
                    <p className="text-xs text-gray-400 mt-1 ml-5">
                      {isRoute5Provider(provider.id, routeMap) ? 'Route 5' : isRoute3Provider(provider.id, routeMap) ? 'Route 3' : isRoute2Provider(provider.id, routeMap) ? 'Route 2' : 'Route 1'} is disabled
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ============ Section 2: Enabled Models ============ */}
      <div className="bg-white rounded-lg border shadow-sm">
        <SectionHeader id="models" title="Enabled Models" subtitle="Models available for users in the chat dropdown">
          {!readOnly && (
            <>
              <Button
                variant="danger"
                onClick={() => { setClearAllError(null); setShowClearAllConfirm(true); }}
                disabled={clearableModels.length === 0}
                title={clearableModels.length === 0 ? 'No models available to clear (only default/fallback remain)' : `Remove ${clearableModels.length} model${clearableModels.length === 1 ? '' : 's'} (keeps default & fallback)`}
              >
                <Trash2 size={16} className="mr-2" />
                Clear All
              </Button>
              <Button
                onClick={() => {
                  setSelectedProviderForDiscovery(null);
                  setShowDiscoveryModal(true);
                }}
                disabled={configuredProviders.length === 0}
              >
                <Settings2 size={16} className="mr-2" />
                Manage Models
              </Button>
            </>
          )}
        </SectionHeader>
        {expandedSections.has('models') && (
          <>
            {enabledModels.length > 0 && (
              <div className="flex items-center gap-3 px-4 py-2 border-b border-gray-200 bg-gray-50/50 flex-wrap">
                <label className="flex items-center gap-1.5 text-sm text-gray-600">
                  <span className="font-medium">Status:</span>
                  <select
                    value={modelStatusFilter}
                    onChange={(e) => setModelStatusFilter(e.target.value as ModelStatusFilter)}
                    className="rounded-md border border-gray-300 text-sm py-1 px-2 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="all">All</option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-sm text-gray-600">
                  <span className="font-medium">Provider:</span>
                  <select
                    value={modelProviderFilter}
                    onChange={(e) => setModelProviderFilter(e.target.value)}
                    className="rounded-md border border-gray-300 text-sm py-1 px-2 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="all">All Providers</option>
                    {modelProvidersWithModels.map(p => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <span className="text-sm text-gray-400 ml-auto">
                  {filteredEnabledModels.length} of {enabledModels.length} models
                </span>
              </div>
            )}
            <div className="overflow-x-auto">
              {enabledModels.length === 0 ? (
                <div className="p-8 text-center text-gray-500">
                  <p>No models enabled yet.</p>
                  <p className="text-sm mt-1">Configure a provider above and click &quot;Manage Models&quot; to get started.</p>
                </div>
              ) : filteredEnabledModels.length === 0 ? (
                <div className="p-8 text-center text-gray-500">
                  <p>No models match the current filters.</p>
                  <p className="text-sm mt-1">Adjust the status or provider filter above to see more models.</p>
                </div>
              ) : (
                <table className="admin-records min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Provider</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Model</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Tools</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Vision</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Parallel</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Thinking</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Forced</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        <span title="Total context window capacity (input + output). This is stored for reference and does not currently affect inference.">Context Window <Info size={12} className="inline-block text-gray-400 ml-0.5" /></span>
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Max Output</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Input Cost (1M)</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Output Cost (1M)</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                      {!readOnly && <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {filteredEnabledModels.map(model => {
                      const routeOff = isModelOnDisabledRoute(model.id);
                      return (
                      <React.Fragment key={model.id}>
                      <tr className={`${
                        routeOff ? 'bg-gray-50 opacity-40' :
                        !model.enabled || needsActivation(model) || model.providerEnabled === false ? 'bg-gray-50 opacity-60' : ''
                      }`}>
                        {/* Provider */}
                        <td data-label="Provider" className="px-4 py-3 whitespace-nowrap text-sm text-gray-900">{getProviderName(model.providerId)}</td>

                        {/* Model name */}
                        <td data-title="" className="px-4 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {editingModel === model.id ? (
                              <div className="flex items-center gap-2">
                                <input type="text" value={editedDisplayName} onChange={(e) => setEditedDisplayName(e.target.value)}
                                  className="px-2 py-1 text-sm border rounded focus:ring-2 focus:ring-blue-500" autoFocus />
                                <button onClick={() => handleEditDisplayName(model.id)} className="p-1 text-green-600 hover:bg-green-50 rounded"><Check size={16} /></button>
                                <button onClick={() => { setEditingModel(null); setEditedDisplayName(''); }} className="p-1 text-gray-400 hover:bg-gray-100 rounded">×</button>
                              </div>
                            ) : (
                              <>
                                <span className="text-sm font-medium text-gray-900">{model.displayName}</span>
                                {model.isDefault && <span title="Default model"><Star size={13} className="text-yellow-500 fill-yellow-500 shrink-0" /></span>}
                                {fallbackModelId === model.id && <span title="Fallback model"><RotateCcw size={13} className="text-gray-400 shrink-0" /></span>}
                              </>
                            )}
                          </div>
                          <span className="text-xs text-gray-400">{model.id}</span>
                          {fetchingDetails === model.id && (
                            <span className="text-xs text-blue-500 mt-0.5 block">Fetching details…</span>
                          )}
                        </td>

                        {/* Tools toggle */}
                        <td data-label="Tools" className="px-4 py-3 whitespace-nowrap">
                          <button
                            onClick={() => !readOnly && !routeOff && handleToggleCapability(model.id, 'toolCapable', model.toolCapable)}
                            disabled={readOnly || routeOff}
                            title={routeOff ? 'Route is disabled' : model.toolCapable ? 'Tool calling enabled — click to disable' : 'Tool calling disabled — click to enable'}
                            className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                              model.toolCapable
                                ? 'bg-purple-100 text-purple-700 hover:bg-purple-200'
                                : 'bg-gray-100 text-gray-400 hover:bg-gray-200'
                            } ${readOnly || routeOff ? 'cursor-default' : 'cursor-pointer'}`}
                          >
                            <Wrench size={11} className="mr-1" />{model.toolCapable ? 'On' : 'Off'}
                          </button>
                          {toggleError?.modelId === model.id && toggleError.field === 'toolCapable' && (
                            <p className="text-xs text-red-500 mt-0.5">{toggleError.msg}</p>
                          )}
                        </td>

                        {/* Vision toggle */}
                        <td data-label="Vision" className="px-4 py-3 whitespace-nowrap">
                          <button
                            onClick={() => !readOnly && !routeOff && handleToggleCapability(model.id, 'visionCapable', model.visionCapable)}
                            disabled={readOnly || routeOff}
                            title={routeOff ? 'Route is disabled' : model.visionCapable ? 'Vision enabled — click to disable' : 'Vision disabled — click to enable'}
                            className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                              model.visionCapable
                                ? 'bg-blue-100 text-blue-700 hover:bg-blue-200'
                                : 'bg-gray-100 text-gray-400 hover:bg-gray-200'
                            } ${readOnly || routeOff ? 'cursor-default' : 'cursor-pointer'}`}
                          >
                            <Eye size={11} className="mr-1" />{model.visionCapable ? 'On' : 'Off'}
                          </button>
                          {toggleError?.modelId === model.id && toggleError.field === 'visionCapable' && (
                            <p className="text-xs text-red-500 mt-0.5">{toggleError.msg}</p>
                          )}
                        </td>

                        {/* Parallel toggle */}
                        <td data-label="Parallel" className="px-4 py-3 whitespace-nowrap">
                          <button
                            onClick={() => !readOnly && !routeOff && handleToggleCapability(model.id, 'parallelToolCapable', model.parallelToolCapable)}
                            disabled={readOnly || routeOff}
                            title={routeOff ? 'Route is disabled' : model.parallelToolCapable ? 'Parallel tool calls enabled — click to disable' : 'Parallel tool calls disabled — click to enable'}
                            className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                              model.parallelToolCapable
                                ? 'bg-green-100 text-green-700 hover:bg-green-200'
                                : 'bg-gray-100 text-gray-400 hover:bg-gray-200'
                            } ${readOnly || routeOff ? 'cursor-default' : 'cursor-pointer'}`}
                          >
                            <Zap size={11} className="mr-1" />{model.parallelToolCapable ? 'On' : 'Off'}
                          </button>
                          {toggleError?.modelId === model.id && toggleError.field === 'parallelToolCapable' && (
                            <p className="text-xs text-red-500 mt-0.5">{toggleError.msg}</p>
                          )}
                        </td>

                        {/* Thinking toggle */}
                        <td data-label="Thinking" className="px-4 py-3 whitespace-nowrap">
                          <button
                            onClick={() => !readOnly && !routeOff && handleToggleCapability(model.id, 'thinkingCapable', model.thinkingCapable)}
                            disabled={readOnly || routeOff}
                            title={routeOff ? 'Route is disabled' : model.thinkingCapable ? 'Thinking/reasoning enabled — click to disable (informational only)' : 'Thinking/reasoning disabled — click to enable (informational only)'}
                            className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                              model.thinkingCapable
                                ? 'bg-purple-100 text-purple-700 hover:bg-purple-200'
                                : 'bg-gray-100 text-gray-400 hover:bg-gray-200'
                            } ${readOnly || routeOff ? 'cursor-default' : 'cursor-pointer'}`}
                          >
                            <Brain size={11} className="mr-1" />{model.thinkingCapable ? 'On' : 'Off'}
                          </button>
                          {toggleError?.modelId === model.id && toggleError.field === 'thinkingCapable' && (
                            <p className="text-xs text-red-500 mt-0.5">{toggleError.msg}</p>
                          )}
                        </td>

                        {/* Forced Tools toggle */}
                        <td data-label="Forced" className="px-4 py-3 whitespace-nowrap">
                          <button
                            onClick={() => !readOnly && !routeOff && handleToggleCapability(model.id, 'forcedToolCapable', model.forcedToolCapable)}
                            disabled={readOnly || routeOff}
                            title={routeOff ? 'Route is disabled' : model.forcedToolCapable ? 'Forced tool choice enabled — click to disable' : 'Forced tool choice disabled — click to enable'}
                            className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                              model.forcedToolCapable
                                ? 'bg-orange-100 text-orange-700 hover:bg-orange-200'
                                : 'bg-gray-100 text-gray-400 hover:bg-gray-200'
                            } ${readOnly || routeOff ? 'cursor-default' : 'cursor-pointer'}`}
                          >
                            <Wrench size={11} className="mr-1" />{model.forcedToolCapable ? 'On' : 'Off'}
                          </button>
                          {toggleError?.modelId === model.id && toggleError.field === 'forcedToolCapable' && (
                            <p className="text-xs text-red-500 mt-0.5">{toggleError.msg}</p>
                          )}
                        </td>

                        {/* Context Window — inline edit */}
                        <td data-label="Context window" className="px-4 py-3 whitespace-nowrap">
                          {editingMaxInput === model.id ? (
                            <div>
                              <div className="flex items-center gap-1">
                                <input type="number" value={editedMaxInput} onChange={(e) => { setEditedMaxInput(Number.parseInt(e.target.value) || 0); setEditingMaxInputError(null); }}
                                  className={`w-24 px-2 py-1 text-sm border rounded focus:ring-2 focus:ring-blue-500 ${editingMaxInputError ? 'border-red-400' : ''}`} min={1000} max={10000000} autoFocus />
                                <button onClick={() => handleEditMaxInput(model.id)} className="p-1 text-green-600 hover:bg-green-50 rounded"><Check size={14} /></button>
                                <button onClick={() => { setEditingMaxInput(null); setEditedMaxInput(0); setEditingMaxInputError(null); }} className="p-1 text-gray-400 hover:bg-gray-100 rounded">×</button>
                              </div>
                              {editingMaxInputError && <p className="text-xs text-red-600 mt-0.5">{editingMaxInputError}</p>}
                            </div>
                          ) : (
                            <button
                              onClick={() => !readOnly && !routeOff && (setEditingMaxInput(model.id), setEditedMaxInput(model.maxInputTokens || 128000))}
                              disabled={readOnly || routeOff}
                              className={`text-sm text-gray-600 ${readOnly || routeOff ? '' : 'hover:text-blue-600 hover:underline'}`}
                              title={routeOff ? 'Route is disabled' : readOnly ? undefined : 'Click to edit'}
                            >
                              {model.maxInputTokens ? `${(model.maxInputTokens / 1000).toFixed(0)}K` : '\u2014'}
                            </button>
                          )}
                        </td>

                        {/* Max Output — inline edit */}
                        <td data-label="Max output" className="px-4 py-3 whitespace-nowrap">
                          {editingMaxOutput === model.id ? (
                            <div>
                              <div className="flex items-center gap-1">
                                <input type="number" value={editedMaxOutput} onChange={(e) => { setEditedMaxOutput(Number.parseInt(e.target.value) || 0); setEditingMaxOutputError(null); }}
                                  className={`w-24 px-2 py-1 text-sm border rounded focus:ring-2 focus:ring-blue-500 ${editingMaxOutputError ? 'border-red-400' : ''}`} min={100} max={2000000} autoFocus />
                                <button onClick={() => handleEditMaxOutput(model.id)} className="p-1 text-green-600 hover:bg-green-50 rounded"><Check size={14} /></button>
                                <button onClick={() => { setEditingMaxOutput(null); setEditedMaxOutput(0); setEditingMaxOutputError(null); }} className="p-1 text-gray-400 hover:bg-gray-100 rounded">×</button>
                              </div>
                              {editingMaxOutputError && <p className="text-xs text-red-600 mt-0.5">{editingMaxOutputError}</p>}
                            </div>
                          ) : (
                            <button
                              onClick={() => !readOnly && !routeOff && (setEditingMaxOutput(model.id), setEditedMaxOutput(model.maxOutputTokens || 16000))}
                              disabled={readOnly || routeOff}
                              className={`text-sm text-gray-600 ${readOnly || routeOff ? '' : 'hover:text-blue-600 hover:underline'}`}
                              title={routeOff ? 'Route is disabled' : readOnly ? undefined : 'Click to edit'}
                            >
                              {model.maxOutputTokens ? `${(model.maxOutputTokens / 1000).toFixed(0)}K` : '—'}
                            </button>
                          )}
                        </td>

                        {/* Input Cost — inline edit */}
                        <td data-label="Input cost (1M)" className="px-4 py-3 whitespace-nowrap">
                          {editingInputCost === model.id ? (
                            <div>
                              <div className="flex items-center gap-1">
                                <input type="number" step="0.0001" value={editedInputCost} onChange={(e) => { setEditedInputCost(e.target.value === '' ? '' : Number.parseFloat(e.target.value)); setEditingInputCostError(null); }}
                                  className={`w-24 px-2 py-1 text-sm border rounded focus:ring-2 focus:ring-blue-500 ${editingInputCostError ? 'border-red-400' : ''}`} min={0} autoFocus />
                                <button onClick={() => handleEditInputCost(model.id)} className="p-1 text-green-600 hover:bg-green-50 rounded"><Check size={14} /></button>
                                <button onClick={() => { setEditingInputCost(null); setEditedInputCost(''); setEditingInputCostError(null); }} className="p-1 text-gray-400 hover:bg-gray-100 rounded">×</button>
                              </div>
                              {editingInputCostError && <p className="text-xs text-red-600 mt-0.5">{editingInputCostError}</p>}
                            </div>
                          ) : (
                            <button
                              onClick={() => !readOnly && !routeOff && (setEditingInputCost(model.id), setEditedInputCost(model.inputCostPer1M == null ? '' : Number(model.inputCostPer1M)))}
                              disabled={readOnly || routeOff}
                              className={`text-sm text-gray-600 ${readOnly || routeOff ? '' : 'hover:text-blue-600 hover:underline'}`}
                              title={routeOff ? 'Route is disabled' : readOnly ? undefined : 'Click to edit'}
                            >
                              {model.inputCostPer1M !== undefined && model.inputCostPer1M !== null ? `$${Number(model.inputCostPer1M).toFixed(4)}` : '—'}
                            </button>
                          )}
                        </td>

                        {/* Output Cost — inline edit */}
                        <td data-label="Output cost (1M)" className="px-4 py-3 whitespace-nowrap">
                          {editingOutputCost === model.id ? (
                            <div>
                              <div className="flex items-center gap-1">
                                <input type="number" step="0.0001" value={editedOutputCost} onChange={(e) => { setEditedOutputCost(e.target.value === '' ? '' : Number.parseFloat(e.target.value)); setEditingOutputCostError(null); }}
                                  className={`w-24 px-2 py-1 text-sm border rounded focus:ring-2 focus:ring-blue-500 ${editingOutputCostError ? 'border-red-400' : ''}`} min={0} autoFocus />
                                <button onClick={() => handleEditOutputCost(model.id)} className="p-1 text-green-600 hover:bg-green-50 rounded"><Check size={14} /></button>
                                <button onClick={() => { setEditingOutputCost(null); setEditedOutputCost(''); setEditingOutputCostError(null); }} className="p-1 text-gray-400 hover:bg-gray-100 rounded">×</button>
                              </div>
                              {editingOutputCostError && <p className="text-xs text-red-600 mt-0.5">{editingOutputCostError}</p>}
                            </div>
                          ) : (
                            <button
                              onClick={() => !readOnly && !routeOff && (setEditingOutputCost(model.id), setEditedOutputCost(model.outputCostPer1M == null ? '' : Number(model.outputCostPer1M)))}
                              disabled={readOnly || routeOff}
                              className={`text-sm text-gray-600 ${readOnly || routeOff ? '' : 'hover:text-blue-600 hover:underline'}`}
                              title={routeOff ? 'Route is disabled' : readOnly ? undefined : 'Click to edit'}
                            >
                              {model.outputCostPer1M !== undefined && model.outputCostPer1M !== null ? `$${Number(model.outputCostPer1M).toFixed(4)}` : '—'}
                            </button>
                          )}
                        </td>

                        {/* Status */}
                        <td data-label="Status" className="px-4 py-3 whitespace-nowrap">
                          {routeOff ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-500"
                              title={`${isRoute5Model(model.id, routeMap) ? 'Route 5' : isRoute3Model(model.id, routeMap) ? 'Route 3' : isRoute2Model(model.id, routeMap) ? 'Route 2' : 'Route 1'} is disabled`}>Route Off</span>
                          ) : model.providerEnabled === false ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-yellow-100 text-yellow-700" title="Provider is disabled">Provider Off</span>
                          ) : needsActivation(model) ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800"
                              title="Unavailable in chat until explicitly enabled">
                              {model.catalogStatus === 'retired' ? 'Retired' : 'New'}
                            </span>
                          ) : model.enabled ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-700">Active</span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-600">Disabled</span>
                          )}
                          {fallbackError?.modelId === model.id && (
                            <p className="text-xs text-red-500 mt-0.5 max-w-[140px]">{fallbackError.msg}</p>
                          )}
                        </td>

                        {/* Actions */}
                        {!readOnly && (
                          <td data-actions="" className="px-4 py-3 whitespace-nowrap text-right">
                            <button
                              aria-label={`Actions for ${model.displayName}`}
                              onClick={(e) => {
                                if (activeModelMenu === model.id) {
                                  setActiveModelMenu(null);
                                  setMenuAnchor(null);
                                } else {
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const MENU_HEIGHT = 320; // 7 items × ~40px + separators
                                  const spaceBelow = window.innerHeight - rect.bottom;
                                  setActiveModelMenu(model.id);
                                  setMenuAnchor(
                                    spaceBelow < MENU_HEIGHT
                                      ? { bottom: window.innerHeight - rect.top + 4, right: window.innerWidth - rect.right }
                                      : { top: rect.bottom + 4, right: window.innerWidth - rect.right }
                                  );
                                }
                              }}
                              className="p-1 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded">
                              <MoreVertical size={16} />
                            </button>
                          </td>
                        )}
                      </tr>

                      {/* Get Details preview row */}
                      {detailsPreview?.modelId === model.id && (
                        <tr key={`${model.id}-preview`} className="bg-purple-50">
                          <td colSpan={!readOnly ? 10 : 9} className="px-4 py-3">
                            <div className="admin-toolbar flex items-start justify-between gap-4">
                              <div>
                                <div className="flex items-center gap-2 mb-1">
                                  {detailsPreview.data.source === 'fireworks' && <span className="text-xs font-medium text-blue-700">Fireworks standard rates · app output budget</span>}
                                  {detailsPreview.data.source === 'web_search' && (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-purple-700 bg-purple-100 px-2 py-0.5 rounded">
                                      <Sparkles size={10} />Web search
                                    </span>
                                  )}
                                  {detailsPreview.data.source === 'pattern_match' && (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 bg-gray-100 px-2 py-0.5 rounded">
                                      ⚙ Pattern match (fallback)
                                    </span>
                                  )}
                                  {detailsPreview.data.source === 'llm_knowledge' && (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 bg-blue-100 px-2 py-0.5 rounded">
                                      <Sparkles size={10} />AI knowledge
                                    </span>
                                  )}
                                  <span className="text-xs text-gray-500 capitalize">{detailsPreview.data.confidence} confidence</span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-700">
                                  <span className="text-gray-400">Tools: {detailsPreview.data.toolCapable ? '✓' : '✗'}</span>
                                  <span className="text-gray-400">Vision: {detailsPreview.data.visionCapable ? '✓' : '✗'}</span>
                                  <span className="text-gray-400">Parallel: {detailsPreview.data.parallelToolCapable ? '✓' : '✗'}</span>
                                  <span className="text-gray-400">Thinking: {detailsPreview.data.thinkingCapable ? '✓' : '✗'}</span>
                                  {detailsPreview.data.maxInputTokens ? (
                                    <span>Context: <strong>{(detailsPreview.data.maxInputTokens / 1000).toFixed(0)}K</strong></span>
                                  ) : null}
                                  {detailsPreview.data.maxOutputTokens ? (
                                    <span>Max Output: <strong>{(detailsPreview.data.maxOutputTokens / 1000).toFixed(0)}K</strong></span>
                                  ) : null}
                                  {detailsPreview.data.inputCostPer1M != null ? (
                                    <span>In: <strong>${detailsPreview.data.inputCostPer1M.toFixed(2)}</strong><span className="text-gray-400 text-xs">/1M</span></span>
                                  ) : null}
                                  {detailsPreview.data.outputCostPer1M != null ? (
                                    <span>Out: <strong>${detailsPreview.data.outputCostPer1M.toFixed(2)}</strong><span className="text-gray-400 text-xs">/1M</span></span>
                                  ) : null}
                                </div>
                                <p className="text-xs text-gray-400 mt-0.5">
                                  {(detailsPreview.data.maxInputTokens || detailsPreview.data.maxOutputTokens) ? 'Token limits found. ' : ''}
                                  {(detailsPreview.data.inputCostPer1M != null || detailsPreview.data.outputCostPer1M != null) ? 'Costs found. ' : ''}
                                  {!detailsPreview.data.maxInputTokens && !detailsPreview.data.maxOutputTokens && detailsPreview.data.inputCostPer1M == null && detailsPreview.data.outputCostPer1M == null ? 'No token limits or costs found. ' : ''}
                                  Toggle tools/vision manually.
                                </p>
                                {detailsPreview.data.sources.length > 0 && (
                                  <div className="text-xs text-gray-400 mt-1 truncate max-w-lg">
                                    Source: {detailsPreview.data.sources[0]}
                                  </div>
                                )}
                                {detailsPreview.applyError && (
                                  <div className="text-xs text-red-600 mt-1">{detailsPreview.applyError}</div>
                                )}
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <Button
                                  onClick={() => handleApplyDetails(model.id, detailsPreview.data, 'tokens')}
                                  disabled={!detailsPreview.data.maxInputTokens && !detailsPreview.data.maxOutputTokens}
                                >
                                  Apply Token Limits
                                </Button>
                                <Button
                                  onClick={() => handleApplyDetails(model.id, detailsPreview.data, 'costs')}
                                  disabled={detailsPreview.data.inputCostPer1M == null && detailsPreview.data.outputCostPer1M == null}
                                >
                                  Apply Costs
                                </Button>
                                <Button variant="secondary" onClick={() => setDetailsPreview(null)}>
                                  Dismiss
                                </Button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                      </React.Fragment>
                    )})}
                  </tbody>
                </table>
              )}
            </div>
            {enabledModels.length > 0 && (
              <div className="admin-actions px-6 py-3 border-t bg-gray-50 text-xs text-gray-500 flex items-center gap-4">
                <span className="flex items-center gap-1"><Star size={12} className="text-yellow-500 fill-yellow-500" /> Default model</span>
                <span className="flex items-center gap-1"><RotateCcw size={12} className="text-gray-400" /> Fallback model</span>
                <span className="flex items-center gap-1"><Wrench size={12} className="text-purple-500" /> Tool support</span>
                <span className="flex items-center gap-1"><Eye size={12} className="text-blue-500" /> Vision support</span>
              </div>
            )}
          </>
        )}
      </div>

      {/* ============ Section 2.5: Auto Model Leaderboard ============ */}
      <div className="bg-white rounded-lg border shadow-sm">
        <SectionHeader id="auto-leaderboard" title="Auto Model Leaderboard"
          subtitle="Diagnostic view — see which model the auto-selector picks for each task type" />
        {expandedSections.has('auto-leaderboard') && (
          <AutoModelLeaderboard />
        )}
      </div>

      {/* Model Discovery Modal */}
      <ModelDiscoveryModal
        isOpen={showDiscoveryModal}
        onClose={() => { setShowDiscoveryModal(false); setSelectedProviderForDiscovery(null); }}
        providers={configuredProviders}
        initialProvider={selectedProviderForDiscovery}
        onModelsAdded={handleModelsAdded}
      />

      {/* Clear All Models confirmation modal */}
      <Modal
        isOpen={showClearAllConfirm}
        onClose={() => { if (!clearingAll) setShowClearAllConfirm(false); }}
        title="Clear All Models"
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-gray-700">
            This will remove{' '}
            <strong className="text-red-600">{clearableModels.length}</strong>{' '}
            model{clearableModels.length === 1 ? '' : 's'} from the enabled list.
          </p>
          <div className="rounded-md bg-yellow-50 border border-yellow-200 p-3 text-xs text-yellow-800 space-y-1">
            <p className="font-medium">The following are preserved and will NOT be removed:</p>
            <ul className="list-disc pl-5 space-y-0.5">
              <li>The default model (required for chat).</li>
              <li>The configured universal fallback model.</li>
            </ul>
          </div>
          {clearAllError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between">
              <p className="text-sm text-red-700">{clearAllError}</p>
              <button onClick={() => setClearAllError(null)} className="text-red-500 hover:text-red-700">×</button>
            </div>
          )}
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              onClick={() => setShowClearAllConfirm(false)}
              disabled={clearingAll}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleClearAllModels}
              loading={clearingAll}
              disabled={clearableModels.length === 0}
            >
              <Trash2 size={16} className="mr-2" />
              Remove {clearableModels.length} Model{clearableModels.length === 1 ? '' : 's'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Model action menu — portal into document.body to escape stacking contexts */}
      {activeModelMenu && menuAnchor && (() => {
        const m = enabledModels.find(mo => mo.id === activeModelMenu);
        if (!m) return null;
        const menuRouteOff = isModelOnDisabledRoute(m.id);
        const canDisable = m.enabled && !needsActivation(m);
        return createPortal(
          <>
            {/* Backdrop: captures outside clicks; unmounts with menu so no post-close scroll lock */}
            <div
              className="fixed inset-0 z-[49]"
              onClick={() => { setActiveModelMenu(null); setMenuAnchor(null); }}
            />
            <div
            style={{ position: 'fixed', top: menuAnchor.top, bottom: menuAnchor.bottom, right: menuAnchor.right, maxHeight: '80vh', overflowY: 'auto' }}
            className="w-52 bg-white rounded-lg shadow-lg border z-[50]">
            <button onClick={() => handleGetDetails(m.id)}
              className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 flex items-center gap-2">
              <Sparkles size={14} className="text-purple-500" />Get Details
            </button>
            <div className="border-t my-1" />
            {!m.isDefault && (
              menuRouteOff ? (
                <div className="w-full px-4 py-2 text-left text-sm text-gray-300 flex items-center gap-2 cursor-not-allowed"
                  title="Model's route is disabled">
                  <Star size={14} />Set as Default
                </div>
              ) : (
                <button onClick={() => handleSetDefault(m.id)}
                  className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 flex items-center gap-2">
                  <Star size={14} />Set as Default
                </button>
              )
            )}
            {fallbackModelId === m.id ? (
              <button onClick={() => handleSetFallback(null)}
                className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 flex items-center gap-2">
                <RotateCcw size={14} />Use Automatic
              </button>
            ) : (
              menuRouteOff ? (
                <div className="w-full px-4 py-2 text-left text-sm text-gray-300 flex items-center gap-2 cursor-not-allowed"
                  title="Model's route is disabled">
                  <RotateCcw size={14} />Set as Fallback
                </div>
              ) : (
                <button disabled={savingFallback || !fallbackOptions?.some(option => option.id === m.id)} onClick={() => handleSetFallback(m.id)}
                  className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 flex items-center gap-2">
                  <RotateCcw size={14} />Set as Fallback
                </button>
              )
            )}
            <div className="border-t my-1" />
            <button onClick={() => { setEditingModel(m.id); setEditedDisplayName(m.displayName); setActiveModelMenu(null); setMenuAnchor(null); }}
              className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 flex items-center gap-2">
              <Edit2 size={14} />Edit Display Name
            </button>
            <button onClick={() => handleToggleModel(m.id, !canDisable)}
              className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 flex items-center gap-2">
              {canDisable ? <><EyeOff size={14} />Disable</> : <><Eye size={14} />Enable</>}
            </button>
            <button onClick={() => handleDeleteModel(m.id)}
              className="w-full px-4 py-2 text-left text-sm hover:bg-red-50 text-red-600 flex items-center gap-2">
              <Trash2 size={14} />Remove
            </button>
          </div>
          </>,
          document.body
        );
      })()}
    </div>
  );
}
