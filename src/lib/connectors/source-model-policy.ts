/** Browser-safe presentation only. The server independently validates the model. */
export function strictSourceModelError(required: boolean, modelId: string | null | undefined, compatible: boolean): string | null {
  if (!required || modelId && modelId !== 'auto' && compatible) return null;
  return 'Selected sources only requires a supported named model. Auto model selection is not supported. Choose a supported model from the model menu, or explicitly switch Sources to Auto.';
}
