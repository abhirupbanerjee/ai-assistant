'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { Bot, Check, ChevronDown, Loader2, Wrench, Eye, AlertTriangle, Brain, Sparkles } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { AUTO_MODEL_SENTINEL } from '@/lib/auto-model-constants';
import { strictSourceModelError } from '@/lib/connectors/source-model-policy';

interface EnabledModel {
  id: string;
  providerId: string;
  displayName: string;
  toolCapable: boolean;
  visionCapable: boolean;
  thinkingCapable: boolean;
  maxInputTokens: number | null;
  isDefault: boolean;
  enabled: boolean;
  strictSourceCompatible?: boolean;
}

interface ModelSelectorProps {
  compactDisplay?: boolean;
  threadId: string | null;
  disabled?: boolean;
  pendingModelId?: string | null;
  onPendingModelChange?: (modelId: string | null) => void;
  onModelStatusChange?: (ready: boolean) => void;
  onModelInfoChange?: (model: EnabledModel | null, ready: boolean) => void;
  /** Display name of the last model Auto picked — shown as subtitle when Auto is selected */
  lastAutoPick?: string | null;
  requireStrictSourceModel?: boolean;
}

export default function ModelSelector({
  compactDisplay,
  threadId,
  disabled,
  pendingModelId,
  onPendingModelChange,
  onModelStatusChange,
  onModelInfoChange,
  lastAutoPick,
  requireStrictSourceModel = false,
}: ModelSelectorProps) {
  const [availableModels, setAvailableModels] = useState<EnabledModel[]>([]);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [effectiveModel, setEffectiveModel] = useState<string>('');
  const [effectiveModelValid, setEffectiveModelValid] = useState<boolean>(true);
  const [globalDefault, setGlobalDefault] = useState<string>('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isChanging, setIsChanging] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [showTooltip, setShowTooltip] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Notify parent of model readiness
  const updateModelStatus = useCallback((models: EnabledModel[], isValid: boolean, modelId?: string | null) => {
    // Ready if: models available AND effective model is valid (or no thread yet but models exist)
    const currentModel = modelId
      ? models.find((m) => m.id === modelId) ?? null
      : models.find((m) => m.isDefault) ?? null;
    const ready = models.length > 0 && isValid && !strictSourceModelError(requireStrictSourceModel,
      modelId || currentModel?.id, currentModel?.strictSourceCompatible === true);
    onModelStatusChange?.(ready);
    onModelInfoChange?.(ready ? currentModel : null, ready);
  }, [onModelInfoChange, onModelStatusChange, requireStrictSourceModel]);

  // Load thread model when thread changes
  const loadThreadModel = useCallback(async (signal: AbortSignal) => {
    setIsLoading(true);
    setLoadFailed(false);
    onModelStatusChange?.(false);
    try {
      if (!threadId) {
        // No thread yet (welcome screen) — just load the available model list
        const response = await fetch('/api/models',{signal,cache:'no-store'});
        if (!response.ok) throw Error('Model list unavailable');
        if (response.ok) {
          const data = await response.json();
          if (signal.aborted) return;
          const models = data.models || [];
          setAvailableModels(models);
          const defaultModel = models.find((m: EnabledModel) => m.isDefault);
          const pendingModel = pendingModelId
            ? models.find((m: EnabledModel) => m.id === pendingModelId)
            : null;
          // 'auto' sentinel is valid even though it's not in the models list
          let isAuto = pendingModelId === AUTO_MODEL_SENTINEL;
          let nextEffectiveModel = isAuto
            ? AUTO_MODEL_SENTINEL
            : (pendingModel?.id || defaultModel?.id || '');
          let nextSelectedModel = isAuto ? AUTO_MODEL_SENTINEL : (pendingModel?.id || null);

          // If nothing is selected and there is no valid default, fall back to Auto
          if (!nextEffectiveModel && models.length > 0) {
            isAuto = true;
            nextEffectiveModel = AUTO_MODEL_SENTINEL;
            nextSelectedModel = AUTO_MODEL_SENTINEL;
          }

          const isValid = isAuto
            ? true
            : (nextEffectiveModel
              ? models.some((m: EnabledModel) => m.id === nextEffectiveModel)
              : false);

          if (isAuto && pendingModelId !== AUTO_MODEL_SENTINEL && !requireStrictSourceModel) {
            onPendingModelChange?.(AUTO_MODEL_SENTINEL);
          }
          setSelectedModel(nextSelectedModel);
          setGlobalDefault(defaultModel?.id || '');
          setEffectiveModel(nextEffectiveModel);
          setEffectiveModelValid(isValid);
          updateModelStatus(models, isValid, nextEffectiveModel || null);
        }
      } else {
        const response = await fetch(`/api/threads/${threadId}/model`,{signal,cache:'no-store'});
        if (!response.ok) throw Error('Thread model unavailable');
        if (response.ok) {
          const data = await response.json();
          if (signal.aborted) return;
          const models = data.availableModels || [];
          const isValid = data.effectiveModelValid ?? true;
          setAvailableModels(models);
          setSelectedModel(data.selectedModel);
          setEffectiveModel(data.effectiveModel || '');
          setEffectiveModelValid(isValid);
          setGlobalDefault(data.globalDefault || '');
          updateModelStatus(models, isValid, data.effectiveModel || null);
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      setLoadFailed(true);
      setAvailableModels([]);
      console.error('Failed to load thread model:', error);
    } finally {
      if (!signal.aborted) setIsLoading(false);
    }
  }, [pendingModelId, threadId, updateModelStatus, onModelStatusChange, onPendingModelChange, requireStrictSourceModel]);

  useEffect(() => {
    const controller = new AbortController();
    void loadThreadModel(controller.signal);
    return () => controller.abort();
  }, [loadThreadModel, reload]);

  // Handle model change
  const handleModelChange = async (newModelId: string) => {
    if (isChanging) return;

    // Before a thread exists, keep the choice locally and let ChatWindow persist
    // it when the first message creates the thread.
    if (!threadId) {
      const modelToSet = newModelId === 'default' ? null : newModelId;
      // 'auto' sentinel is valid even though it's not in the models list
      let isAuto = modelToSet === AUTO_MODEL_SENTINEL;
      let nextEffectiveModel = isAuto
        ? AUTO_MODEL_SENTINEL
        : (modelToSet || globalDefault || availableModels.find((m) => m.isDefault)?.id || '');
      let nextSelectedModel = modelToSet;

      // If nothing is selected and there is no valid default, fall back to Auto
      if (!nextEffectiveModel && availableModels.length > 0) {
        isAuto = true;
        nextEffectiveModel = AUTO_MODEL_SENTINEL;
        nextSelectedModel = AUTO_MODEL_SENTINEL;
      }

      const isValid = isAuto
        ? true
        : (nextEffectiveModel
          ? availableModels.some((m) => m.id === nextEffectiveModel)
          : false);

      setSelectedModel(nextSelectedModel);
      setEffectiveModel(nextEffectiveModel);
      setEffectiveModelValid(isValid);
      onPendingModelChange?.(nextSelectedModel);
      updateModelStatus(availableModels, isValid, nextEffectiveModel || null);
      setShowDropdown(false);
      return;
    }

    setIsChanging(true);
    onModelStatusChange?.(false);
    try {
      // 'default' means null (use global default)
      const modelToSet = newModelId === 'default' ? null : newModelId;

      const response = await fetch(`/api/threads/${threadId}/model`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: modelToSet }),
      });

      if (response.ok) {
        const data = await response.json();
        setSelectedModel(data.selectedModel);
        setEffectiveModel(data.effectiveModel || '');
        // After changing model, check if the new effective model is in available list
        // 'auto' sentinel is valid even though it's not in the models list
        const isAuto = data.effectiveModel === AUTO_MODEL_SENTINEL;
        const isValid = isAuto
          ? true
          : availableModels.some(m => m.id === data.effectiveModel);
        setEffectiveModelValid(isValid);
        updateModelStatus(availableModels, isValid, data.effectiveModel || null);
      } else {
        const error = await response.json();
        console.error('Failed to change model:', error);
        updateModelStatus(availableModels, effectiveModelValid, effectiveModel);
      }
    } catch (error) {
      console.error('Error changing model:', error);
      updateModelStatus(availableModels, effectiveModelValid, effectiveModel);
    } finally {
      setIsChanging(false);
      setShowDropdown(false);
    }
  };

  // Determine if model is in an error state
  const hasModelError = !isLoading && (!effectiveModelValid || availableModels.length === 0);

  // Get display name for the current model
  const getCurrentModelDisplay = () => {
    if (isLoading) return 'Loading...';

    if (availableModels.length === 0) return 'No models';

    // Auto sentinel — show "Auto" label
    if (effectiveModel === AUTO_MODEL_SENTINEL) return 'Auto';

    if (!effectiveModel) {
      // No thread yet — show the default model name if available
      const defaultModel = availableModels.find((m) => m.isDefault);
      if (defaultModel) {
        const name = defaultModel.displayName || defaultModel.id;
        return name.length > 20 ? name.substring(0, 17) + '...' : name;
      }
      return 'Select model';
    }

    if (!effectiveModelValid) return 'Invalid model';

    const model = availableModels.find((m) => m.id === effectiveModel);
    if (model) {
      // Shorten display name for button
      const name = model.displayName || model.id;
      return name.length > 20 ? name.substring(0, 17) + '...' : name;
    }

    return effectiveModel.length > 20
      ? effectiveModel.substring(0, 17) + '...'
      : effectiveModel;
  };

  // Check if using non-default model (Auto counts as non-default for styling)
  const isNonDefault = selectedModel !== null;
  const isAutoSelected = effectiveModel === AUTO_MODEL_SENTINEL;
  const strictError = strictSourceModelError(requireStrictSourceModel, effectiveModel,
    availableModels.some(model => model.id === effectiveModel && model.strictSourceCompatible === true));

  return (
    <div className={compactDisplay ? 'desktop-model relative' : 'relative'} ref={dropdownRef}
      data-model-override={compactDisplay && selectedModel && (isAutoSelected || selectedModel !== globalDefault) ? 'true' : undefined}>
      {hasModelError && <div role="alert" className="mb-1 max-w-xs text-xs text-red-700">
        {loadFailed ? 'Model settings failed to load.' : !availableModels.length
          ? 'No models available. Ask an administrator to enable a route.'
          : 'This model is unavailable. Choose an enabled model to send.'}
        {loadFailed && <button type="button" className="ml-1 underline" onClick={()=>setReload(v=>v+1)}>Retry</button>}
        {!!availableModels.length && !requireStrictSourceModel && <button type="button" className="ml-1 underline"
          disabled={isChanging || disabled} onClick={()=>void handleModelChange(AUTO_MODEL_SENTINEL)}>Use Auto</button>}
      </div>}
      {strictError && !isLoading && !loadFailed && <p role="alert" className="mb-2 max-w-sm text-xs text-amber-800">{strictError}</p>}
      <button
        type="button"
        title={compactDisplay ? 'Model · '+getCurrentModelDisplay() : undefined}
        aria-label={compactDisplay ? 'Model · '+getCurrentModelDisplay() : undefined}
        onClick={() => setShowDropdown(!showDropdown)}
        disabled={disabled || isLoading || isChanging}
        onMouseEnter={() => !showDropdown && setShowTooltip(true)}
        onMouseLeave={() => setShowTooltip(false)}
        className={`border border-slate-200 px-2.5 py-2 rounded-full transition-colors flex items-center gap-1.5 text-sm ${
          hasModelError
            ? 'bg-red-50 text-red-600 hover:bg-red-100'
            : isAutoSelected
            ? 'text-slate-700 hover:bg-blue-50'
            : isNonDefault
            ? 'bg-blue-100 text-blue-700 hover:bg-blue-200'
            : 'text-gray-500 hover:bg-gray-100 hover:text-gray-700'
        } ${disabled || isLoading || isChanging ? 'opacity-50 cursor-not-allowed' : ''}`}
      >
        {isLoading || isChanging ? (
          <Loader2 size={16} className="animate-spin" />
        ) : hasModelError ? (
          <AlertTriangle size={16} className="text-red-500" />
        ) : isAutoSelected ? (
          <Sparkles size={16} />
        ) : (
          <Bot size={16} />
        )}
        <span className="flex flex-col leading-tight">
          <span className="max-w-[120px] truncate">
            {!compactDisplay && 'Model · '}{getCurrentModelDisplay()}
          </span>
          {isAutoSelected && lastAutoPick && (
            <span className="text-[10px] text-purple-500 max-w-[120px] truncate leading-none">
              → {lastAutoPick}
            </span>
          )}
        </span>
        <ChevronDown size={14} className={`transition-transform ${showDropdown ? 'rotate-180' : ''}`} />
      </button>

      {/* Tooltip */}
      {!compactDisplay && showTooltip && !showDropdown && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 bg-gray-900 text-white text-xs rounded-lg whitespace-nowrap z-50 shadow-lg">
          <span className="font-medium">Select model</span>
          <p className="text-gray-400 mt-0.5">
            {hasModelError
              ? 'Current model unavailable — select a valid model'
              : isAutoSelected ? (lastAutoPick ? `Auto: last picked ${lastAutoPick}` : 'Auto: best model picked per message')
              : isNonDefault ? `Using: ${effectiveModel}` : 'Using default model'}
          </p>
          <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-gray-900" />
        </div>
      )}

      {/* Dropdown */}
      {showDropdown && !isLoading && (
        <Modal isOpen onClose={()=>setShowDropdown(false)} title="Select model">
          {/* Warning if effective model is invalid */}
          {hasModelError && (
            <div className="px-3 py-2 bg-amber-50 border-b border-amber-100 text-xs text-amber-700 flex items-start gap-1.5">
              <AlertTriangle size={12} className="mt-0.5 flex-shrink-0" />
              <span>
                {availableModels.length === 0
                  ? 'No models available for the active route. Configure models in Admin Settings.'
                  : 'Current model belongs to a disabled route. Select a valid model below.'}
              </span>
            </div>
          )}

          {/* Auto option — always show when models are available */}
          {availableModels.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => handleModelChange(AUTO_MODEL_SENTINEL)}
                className={`w-full px-3 py-2 text-left text-sm flex items-center gap-2 hover:bg-gray-50 ${
                  isAutoSelected ? 'text-purple-700 bg-purple-50' : 'text-gray-700'
                }`}
              >
                <span className="w-5 h-5 rounded-full bg-purple-100 flex items-center justify-center">
                  <Sparkles size={12} className="text-purple-600" />
                </span>
                <span className="flex-1 truncate font-medium">
                  Auto (recommended)
                </span>
                {isAutoSelected && <Check size={16} className="flex-shrink-0 text-purple-600" />}
              </button>

              {/* Divider */}
              <div className="border-t border-gray-100 my-1" />
            </>
          )}

          {/* Default option — only show if global default is in the available list */}
          {availableModels.some(m => m.id === globalDefault) && (
            <>
              <button
                type="button"
                onClick={() => handleModelChange('default')}
                className={`w-full px-3 py-2 text-left text-sm flex items-center gap-2 hover:bg-gray-50 ${
                  !selectedModel ? 'text-blue-700 bg-blue-50' : 'text-gray-700'
                }`}
              >
                <span className="w-5 h-5 rounded-full bg-gray-200 flex items-center justify-center text-xs">
                  D
                </span>
                <span className="flex-1 truncate">
                  Default ({globalDefault || 'system default'})
                </span>
                {!selectedModel && <Check size={16} className="flex-shrink-0" />}
              </button>

              {/* Divider */}
              <div className="border-t border-gray-100 my-1" />
            </>
          )}

          {/* Available models */}
          <div className="max-h-[300px] overflow-y-auto">
            {availableModels.map((model) => (
              <button
                key={model.id}
                type="button"
                onClick={() => handleModelChange(model.id)}
                className={`w-full px-3 py-2 text-left text-sm flex items-center gap-2 hover:bg-gray-50 ${
                  selectedModel === model.id ? 'text-blue-700 bg-blue-50' : 'text-gray-700'
                }`}
              >
                <Bot size={16} className="flex-shrink-0 text-gray-400" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate">{model.displayName || model.id}</span>
                    {model.toolCapable && (
                      <span title="Tool capable">
                        <Wrench size={12} className="flex-shrink-0 text-amber-500" />
                      </span>
                    )}
                    {model.visionCapable && (
                      <span title="Vision capable">
                        <Eye size={12} className="flex-shrink-0 text-purple-500" />
                      </span>
                    )}
                    {model.thinkingCapable && (
                      <span title="Thinking capable">
                        <Brain size={12} className="flex-shrink-0 text-emerald-500" />
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-gray-400 truncate">{model.providerId}</div>
                  {requireStrictSourceModel && <span className="block text-xs text-gray-500">
                    {model.strictSourceCompatible ? 'Supports Selected sources' : 'Not supported for Selected sources'}
                  </span>}
                </div>
                {selectedModel === model.id && <Check size={16} className="flex-shrink-0" />}
              </button>
            ))}
          </div>

          {availableModels.length === 0 && (
            <div className="px-3 py-4 text-sm text-gray-500 text-center">
              No models available
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
