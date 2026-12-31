'use client';

/**
 * Image Generation Tool Configuration Component
 *
 * Admin UI for configuring the image_gen tool:
 * - Provider selection (Google Gemini or OpenAI)
 * - Provider-specific settings
 * - Image processing options
 * - Prompt enhancement settings
 */

import {
  models,
  resolveImageModel,
  getGoogleCost,
  openAIDefaults,
  openAIModels,
  openAISize,
  ratios,
  complexities,
  qualities,
} from '@/lib/image-gen/catalog';
import type { Resolution } from '@/types/image-gen';
import React from 'react';
import { Info, Sparkles, Settings2 } from 'lucide-react';

interface ImageGenConfigProps {
  config: Record<string, unknown>;
  onChange: (config: Record<string, unknown>) => void;
  disabled: boolean;
}

export default function ImageGenConfig({ config, onChange, disabled }: ImageGenConfigProps) {
  const handleChange = (key: string, value: unknown) => {
    onChange({ ...config, [key]: value });
  };

  const handleProviderChange = (provider: 'gemini' | 'openai', key: string, value: unknown) => {
    const providers = (config.providers as Record<string, Record<string, unknown>>) || {};
    onChange({
      ...config,
      providers: {
        ...providers,
        [provider]: {
          ...(provider === 'openai' ? openAIDefaults : {}),
          ...providers[provider],
          [key]: value,
        },
      },
    });
  };

  const handleImageProcessingChange = (key: string, value: unknown) => {
    const imageProcessing = (config.imageProcessing as Record<string, unknown>) || {};
    onChange({
      ...config,
      imageProcessing: {
        ...imageProcessing,
        [key]: value,
      },
    });
  };

  const providers = (config.providers as Record<string, Record<string, unknown>>) || {};
  const geminiConfig = providers.gemini || {};
  const useOpenAI = config.activeProvider === 'openai';
  const openai = { ...openAIDefaults, ...providers.openai };
  const selected = [
    resolveImageModel(String(geminiConfig.defaultModel || 'gemini-3.1-flash-image')),
    resolveImageModel(String(geminiConfig.proModel || 'gemini-3-pro-image')),
  ];
  const resolution = (config.defaultResolution || '1K') as Resolution;
  const imageProcessing = (config.imageProcessing as Record<string, unknown>) || {};

  return (
    <div className="space-y-6">
      {/* Active Provider */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          Image provider for this organization
        </label>
        <select
          value={(config.activeProvider as string) || 'gemini'}
          onChange={(e) =>
            onChange({
              ...config,
              activeProvider: e.target.value,
              providers: { ...providers, openai },
              defaultResolution:
                e.target.value === 'openai' && !openAISize(resolution, openai.aspectRatio)
                  ? '1K'
                  : resolution,
            })
          }
          className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500"
          disabled={disabled}
        >
          <option value="none">Disabled</option>
          <option value="gemini">Google Gemini</option>
          <option value="openai">OpenAI Images</option>
        </select>
        <p className="text-xs text-gray-500 mt-1">
          Settings apply to this organization. The tool enable switch is shared. Testing checks model listings
          only. Image generation is billed separately.
        </p>
      </div>

      {/* Provider Recommendation Tip */}
      <div className="p-3 bg-blue-50 rounded-lg flex items-start gap-2">
        <Info size={16} className="text-blue-600 mt-0.5 flex-shrink-0" />
        <div className="text-sm text-blue-800">
          Images stay with the selected provider. Reviewer fallback reuses the same file. Set the independent
          image reviewer under Settings → Artifacts.
        </div>
      </div>

      {useOpenAI && (
        <div className="grid grid-cols-2 gap-4 border rounded-lg p-4">
          {(['model', 'quality', 'complexity', 'aspectRatio'] as const).map((key) => {
            const choices =
              key === 'model'
                ? Object.keys(openAIModels)
                : key === 'quality'
                  ? qualities
                  : key === 'complexity'
                    ? complexities
                    : ratios;
            return (
              <label className="text-sm font-medium" key={key}>
                {
                  {
                    model: 'OpenAI image model',
                    quality: 'Rendering quality',
                    complexity: 'Complexity',
                    aspectRatio: 'Aspect ratio',
                  }[key]
                }
                <select
                  className="mt-1 w-full border rounded-lg px-3 py-2"
                  value={openai[key]}
                  disabled={disabled}
                  onChange={(e) => handleProviderChange('openai', key, e.target.value)}
                >
                  {choices.map((id) => (
                    <option key={id} value={id}>
                      {key === 'model' ? openAIModels[id as keyof typeof openAIModels] : id}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
          <label className="col-span-2 text-sm font-medium">
            SVG author model (optional)
            <input
              className="mt-1 w-full rounded-lg border px-3 py-2"
              placeholder="Project default"
              disabled={disabled}
              value={openai.svgModel ?? ''}
              onChange={(e) => handleProviderChange('openai', 'svgModel', e.target.value.trim())}
            />
            <span className="block text-xs text-gray-500">
              Only set a model ID if your OpenAI project has SVG model selection enabled.
            </span>
          </label>
        </div>
      )}
      {!useOpenAI && config.activeProvider !== 'none' && (
        <div className="border rounded-lg p-4">
          <div className="flex items-center justify-between mb-4">
            <div>
              <div className="flex items-center gap-2">
                <Sparkles size={18} className="text-purple-600" />
                <h4 className="font-medium text-gray-900">Google Gemini</h4>
              </div>
              <p className="text-xs text-gray-500">
                Nano Banana series — best for text, infographics, posters
              </p>
            </div>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={(geminiConfig.enabled as boolean) || false}
                onChange={(e) => handleProviderChange('gemini', 'enabled', e.target.checked)}
                disabled={disabled}
                className="rounded"
              />
              <span className="text-sm">Enabled</span>
            </label>
          </div>

          {(geminiConfig.enabled as boolean) && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Default Model (speed)</label>
                <select
                  value={selected[0] ?? ''}
                  onChange={(e) => handleProviderChange('gemini', 'defaultModel', e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg"
                  disabled={disabled}
                >
                  <option value="" disabled>
                    Unsupported model
                  </option>
                  {Object.entries(models).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Pro Model (text-heavy)</label>
                <select
                  value={selected[1] ?? ''}
                  onChange={(e) => handleProviderChange('gemini', 'proModel', e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg"
                  disabled={disabled}
                >
                  <option value="" disabled>
                    Unsupported model
                  </option>
                  {Object.entries(models).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Default Aspect Ratio</label>
                <select
                  value={(geminiConfig.aspectRatio as string) || '16:9'}
                  onChange={(e) => handleProviderChange('gemini', 'aspectRatio', e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg"
                  disabled={disabled}
                >
                  <option value="1:1">1:1 (Square)</option>
                  <option value="16:9">16:9 (Presentation)</option>
                  <option value="9:16">9:16 (Mobile)</option>
                  <option value="4:3">4:3 (Standard)</option>
                  <option value="3:4">3:4 (Portrait)</option>
                </select>
              </div>
            </div>
          )}
        </div>
      )}

      <label className="block text-sm">
        <input
          type="checkbox"
          className="mr-2"
          disabled={disabled}
          checked={config.defaultSvg === true}
          onChange={(e) => handleChange('defaultSvg', e.target.checked)}
        />
        Default to editable SVG for standalone images
        <span className="block text-xs text-gray-500">
          {useOpenAI
            ? 'SVG requires project access and incurs additional authoring charges.'
            : 'SVG requests use Nano Banana 3.'}{' '}
          Explicit PNG requests and slide media stay raster.
        </span>
      </label>

      {/* General Settings */}
      <div className="border-t pt-4">
        <h4 className="font-medium text-gray-900 mb-4 flex items-center gap-2">
          <Settings2 size={16} />
          General Settings
        </h4>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Default Style</label>
            <select
              value={(config.defaultStyle as string) || 'infographic'}
              onChange={(e) => handleChange('defaultStyle', e.target.value)}
              className="w-full px-3 py-2 border rounded-lg"
              disabled={disabled}
            >
              <option value="auto">Auto (System decides)</option>
              <option value="infographic">Infographic</option>

              <option value="poster">Poster</option>
              <option value="illustration">Illustration</option>
              <option value="photo">Photo</option>
              <option value="product-mockup">Product Mockup</option>
              <option value="icon">Icon</option>
              <option value="social-media">Social Media</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Default Resolution</label>
            <select
              value={(config.defaultResolution as string) || '1K'}
              onChange={(e) => handleChange('defaultResolution', e.target.value)}
              className="w-full px-3 py-2 border rounded-lg"
              disabled={disabled}
            >
              {(['512', '1K', '2K', '4K', '8K'] as const).map((r) => {
                const size = useOpenAI ? openAISize(r, openai.aspectRatio) : undefined;
                return (
                  <option
                    key={r}
                    value={r}
                    disabled={useOpenAI ? !size : selected.some((id) => !id || getGoogleCost(id, r) == null)}
                  >
                    {r}
                    {size ? ' · ' + size : ''}
                  </option>
                );
              })}
            </select>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={(config.enhancePrompts as boolean) ?? true}
              onChange={(e) => handleChange('enhancePrompts', e.target.checked)}
              disabled={disabled}
              className="rounded"
            />
            <span className="text-sm">Enhance Prompts</span>
            <span className="text-xs text-gray-500">
              (Add style-specific instructions for better results)
            </span>
          </label>

          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={(config.addSafetyPrefixes as boolean) ?? true}
              onChange={(e) => handleChange('addSafetyPrefixes', e.target.checked)}
              disabled={disabled}
              className="rounded"
            />
            <span className="text-sm">Add Safety Prefixes</span>
            <span className="text-xs text-gray-500">(Workplace-appropriate content)</span>
          </label>
        </div>
      </div>

      {/* Image Processing Settings */}
      <div className="border-t pt-4">
        <h4 className="font-medium text-gray-900 mb-4">Image Processing & Optimization</h4>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Max Dimension (pixels)</label>
            <input
              type="number"
              min={1024}
              max={4096}
              value={(imageProcessing.maxDimension as number) || 2048}
              onChange={(e) => handleImageProcessingChange('maxDimension', parseInt(e.target.value) || 2048)}
              className="w-full px-3 py-2 border rounded-lg"
              disabled={disabled}
            />
            <p className="text-xs text-gray-500 mt-1">Images larger than this will be resized (1024-4096)</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Output Format</label>
            <select
              value={(imageProcessing.format as string) || 'webp'}
              onChange={(e) => handleImageProcessingChange('format', e.target.value)}
              className="w-full px-3 py-2 border rounded-lg"
              disabled={disabled}
            >
              <option value="webp">WebP (Smallest, recommended)</option>
              <option value="png">PNG (Lossless)</option>
              <option value="jpeg">JPEG (Good compression)</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Quality (%)</label>
            <input
              type="number"
              min={0}
              max={100}
              value={(imageProcessing.quality as number) || 85}
              onChange={(e) => handleImageProcessingChange('quality', parseInt(e.target.value) || 85)}
              className="w-full px-3 py-2 border rounded-lg"
              disabled={disabled}
            />
            <p className="text-xs text-gray-500 mt-1">WebP/JPEG quality (0-100)</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Thumbnail Size (pixels)</label>
            <input
              type="number"
              min={100}
              max={800}
              value={(imageProcessing.thumbnailSize as number) || 400}
              onChange={(e) => handleImageProcessingChange('thumbnailSize', parseInt(e.target.value) || 400)}
              className="w-full px-3 py-2 border rounded-lg"
              disabled={disabled}
            />
          </div>
        </div>

        <div className="mt-4">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={(imageProcessing.generateThumbnail as boolean) ?? true}
              onChange={(e) => handleImageProcessingChange('generateThumbnail', e.target.checked)}
              disabled={disabled}
              className="rounded"
            />
            <span className="text-sm">Generate Thumbnails</span>
            <span className="text-xs text-gray-500">(Small previews for faster chat loading)</span>
          </label>
        </div>
      </div>

      <div className="p-3 bg-gray-50 rounded-lg text-sm">
        {useOpenAI ? (
          <p>
            Standard rates per million tokens are $5 for text input and $30 for image output. Recent reviews
            show estimates from returned usage. SVG authoring is billed separately.
          </p>
        ) : (
          <>
            <strong>Estimated output cost per raster image at {resolution}</strong>
            {Array.from(new Set(selected)).map((id) => {
              const cost = id && getGoogleCost(id, resolution);
              return (
                <p key={id ?? 'unknown'}>
                  {id ? models[id] : 'Unknown model'} · {cost == null ? 'Unavailable' : '$' + cost}
                </p>
              );
            })}
            <p>SVG uses Nano Banana 3 token rates.</p>
          </>
        )}
        <p>Listed rates exclude review and retries. The storage size limit applies after generation.</p>
      </div>
    </div>
  );
}
