// Deployment controls only. A tool payload cannot enable capabilities.
// Defaults derive from the parent so one switch can roll back a whole branch.
export function presentationFeatures(env: Record<string, string | undefined>) {
  function flag(name: string, parent = true) {
    const key = 'PRESENTATION_' + name;
    const value = env[key];
    if (value == null || value === '') return parent;
    if (value !== 'true' && value !== 'false') throw Error(key + ' must be true or false.');
    if (value === 'true' && !parent) throw Error(key + ' requires its parent presentation capability.');
    return value === 'true';
  }
  const planning = flag('EXHIBITS');
  const regions = flag('REGIONS', planning);
  return {
    planning,
    regions,
    graphs: flag('GRAPHS', regions),
    icons: flag('NATIVE_ICONS', regions),
    repair: flag('AUTO_REPAIR'),
    render: flag('RENDER_REVIEW'),
  };
}
export const capabilities = presentationFeatures(process.env);
