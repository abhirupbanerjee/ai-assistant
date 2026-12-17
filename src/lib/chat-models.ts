import { AUTO_MODEL_SENTINEL } from './auto-model-constants';
import { getActiveModels } from './db/compat/enabled-models';
import { getRoutesSettings } from './db/compat/config';
import { isRoute3Model, isRoute5Model } from './llm-fallback';

// Use the same candidate set for the menu, the API and the Auto scorer.
export async function getChatModels() {
  const [models, routes] = await Promise.all([getActiveModels(), getRoutesSettings()]);
  return models.filter(({ id }) =>
    isRoute5Model(id)
      ? routes.route5Enabled
      : isRoute3Model(id)
        ? routes.route3Enabled
        : routes.route2Enabled,
  );
}

export function threadSelection(
  selected: string | null,
  models: readonly { id: string; isDefault: boolean }[],
) {
  const globalDefault = models.find((m) => m.isDefault)?.id ?? null;
  // A missing default can occur after switching routes. Keep explicit choices
  // visible for correction, including disabled overrides. Never persist a pick.
  const effectiveModel = selected || globalDefault || (models.length ? AUTO_MODEL_SENTINEL : null);
  const effectiveModelValid =
    models.length > 0 &&
    (effectiveModel === AUTO_MODEL_SENTINEL || models.some((m) => m.id === effectiveModel));
  return { selectedModel: selected, effectiveModel, effectiveModelValid, globalDefault };
}
