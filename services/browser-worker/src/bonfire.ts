// Only the public data powering this specific tab. No session or private project fields.
export const bonfireFeed = '/PublicPortal/getOpenPublicOpportunitiesSectionData';
export function isBonfirePortal(url: URL) {
  return (
    url.origin === 'https://bahamas.bonfirehub.com' &&
    /^\/portal\/?$/.test(url.pathname) &&
    (!url.search || url.search === '?tab=openOpportunities')
  );
}

export function bonfireListings(body: string, term: string, now = Date.now()) {
  const failure = { status: 'failed', reason: 'content' } as const;
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return failure;
  }
  const projects = data?.payload?.projects;
  if (
    data?.success !== 1 ||
    !projects ||
    typeof projects !== 'object' ||
    (Array.isArray(projects) && projects.length) ||
    Object.keys(projects).length > 200
  )
    return failure;
  const opportunities: { id: string; reference: string; name: string; closes: string }[] = [];
  const needle = term.trim().toLowerCase();
  for (const [id, raw] of Object.entries(projects)) {
    const row = raw as Record<string, unknown>;
    if (
      !row ||
      row.ProjectID !== id ||
      !/^\d{1,15}$/.test(id) ||
      row.ProjectVisibilityID !== '1' ||
      row.ProjectStatusID !== '2' ||
      typeof row.ProjectName !== 'string' ||
      !row.ProjectName.trim() ||
      row.ProjectName.length > 500 ||
      typeof row.ReferenceID !== 'string' ||
      row.ReferenceID.length > 160 ||
      typeof row.DateClose !== 'string' ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(row.DateClose)
    )
      return failure;
    // The portal converts DateClose from UTC when displaying each row.
    const closes = row.DateClose.replace(' ', 'T') + 'Z';
    const at = Date.parse(closes);
    if (!Number.isFinite(at) || new Date(at).toISOString() !== closes.replace('Z', '.000Z')) return failure;
    const name = row.ProjectName.replace(/\s+/g, ' ').trim();
    const reference = row.ReferenceID.trim();
    if (at > now && (!needle || [name, reference].some((v) => v.toLowerCase().includes(needle))))
      opportunities.push({ id, reference, name, closes });
  }
  opportunities.sort((a, b) => a.closes.localeCompare(b.closes) || a.id.localeCompare(b.id));
  const count = opportunities.length;
  const heading = count + (needle ? ' matching' : '') + ' open ' + (count === 1 ? 'opportunity' : 'opportunities');
  return {
    status: 'ok',
    title: 'The Government of The Bahamas · Bonfire',
    heading,
    opportunities,
    excerpt: [heading, ...opportunities.map((o) => o.reference + ' — ' + o.name + ' · ' + o.closes)]
      .join('\n')
      .slice(0, 400),
  } as const;
}
