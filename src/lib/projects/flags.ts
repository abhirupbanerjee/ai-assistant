export const integrated = () =>
  process.env.PROJECT_DEFINITIONS_ENABLED === 'true' && process.env.PRIVATE_PROJECTS_ENABLED !== 'false';
