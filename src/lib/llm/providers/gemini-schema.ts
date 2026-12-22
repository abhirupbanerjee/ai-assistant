// Gemini's OpenAPI Schema decoder rejects draft-7 keywords in nested blocks.
// Compile a provider copy only. The original validators still enforce strict bounds.
export function geminiSchema(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const schema = value as Record<string, unknown>;
  const result = { ...schema };
  for (const key of ['properties', '$defs', 'definitions', 'patternProperties']) {
    const map = schema[key];
    if (map && typeof map === 'object') {
      result[key] = Object.fromEntries(Object.entries(map).map(([name, child]) => [name, geminiSchema(child)]));
    }
  }
  for (const key of ['anyOf', 'oneOf', 'allOf', 'items', 'additionalProperties', 'not']) {
    const child = schema[key];
    if (child !== undefined) result[key] = Array.isArray(child) ? child.map(geminiSchema) : geminiSchema(child);
  }
  if ('const' in schema) {
    const literal = schema.const;
    if (typeof literal === 'number') result.minimum = result.maximum = literal;
    else result.enum = [literal];
    delete result.const;
  }
  for (const bound of ['Minimum', 'Maximum']) {
    const key = 'exclusive' + bound;
    const limit = schema[key];
    if (typeof limit !== 'number') continue;
    const inclusive = bound.toLowerCase();
    const prior = result[inclusive];
    const min = bound === 'Minimum';
    result[inclusive] = typeof prior === 'number' ? (min ? Math.max : Math.min)(prior, limit) : limit;
    result.description = ((result.description || '') + ' Must be strictly ' +
      (min ? 'greater' : 'less') + ' than ' + limit + '.').trim();
    delete result[key];
  }
  delete result.$schema;
  return result;
}
