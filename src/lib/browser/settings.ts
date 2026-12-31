import { coerceAllowlist } from './routing';

export const switches = {
  autoEnabled: 'Auto routing', cloudEnabled: 'Cloud sessions', desktopEnabled: 'Desktop sharing',
  readOnly: 'Read-only cloud sessions', screenshotEnabled: 'Screenshots', desktopInternal: 'Allow listed internal desktop sites',
  temporaryDesktopAccess: 'Let members approve temporary Desktop sites (admins can already approve)',
  desktopScroll: 'Supervised desktop scrolling', fileTransfers: 'Reviewed cloud file transfers',
  profilesEnabled: 'Remember cloud sign-in with owner consent',
  backgroundEnabled: 'Read-only cloud comparisons in the background',
  comparisonsEnabled: 'Allow public page comparisons',
  schedulesEnabled: 'Allow scheduled comparisons',
  handoffsEnabled: 'Owner-reviewed Champ to Dev website handoffs',
  champEnabled: 'Champ responsibilities and private reports',
  champThreatFeed: 'Block threats with HaGeZi TIF Mini',
  champDisableRendering: 'CHAMP · Disable optional JavaScript rendering',
  devReviewsEnabled: 'Dev versioned design, source and cyber reviews',
  devReviewChatEnabled: 'Dev review transfers with Chat',
  devReviewChampEnabled: 'Dev review follow-up with Champ',
  sitePrototypesEnabled: 'Sites prototype workspace and website builder',
  devEnabled: 'Dev read-only project reviews',
  devChangesEnabled: 'Dev file changes and isolated Python builds and tests',
  devAuditsEnabled: 'Dev project audits and authorized performance comparisons',
  devWebsitesEnabled: 'Dev website creation and private revisions',
  devGitEnabled: 'Dev approved GitHub actions on configured repositories',
  devDesktopEnabled: 'Dev supervised desktop syntax checks',
  devSandboxEnabled: 'Dev isolated cloud syntax checks',
  responsiveReview: 'Cloud layout reviews for website owners',
};
// Draft only. Never include permissions for Git, external runners or unattended handoffs.
export const pilotSettings = {
  dev: {devEnabled:true, devChangesEnabled:true, devWebsitesEnabled:true, devAuditsEnabled:true},
  champ: {backgroundEnabled:true, comparisonsEnabled:true, schedulesEnabled:true, champEnabled:true},
} as const;
export const fields = {
  champBlockedHosts: 'Blocked public domains and their subdomains (comma-separated)',
  allowlist: 'Hosts for Desktop shares and saved sign-ins (example.org, *.example.org)', desktopOrganizations: 'Desktop organization IDs (empty allows all)',
  temporaryDesktopHosts: 'Restrict temporary Desktop approvals to exact hosts (empty allows public HTTPS names)',
  profileHosts: 'Remembered sign-in hosts (exact names only)',
  browserModels: 'Allowed chat model IDs (empty allows all)',
};
export const bounds = {
  profileHours: ['Maximum remembered sign-in lifetime in hours', 1, 168, 24],
  sessionTtlMinutes: ['Idle timeout in minutes', 1, 35791, 15],
  concurrentSessions: ['Concurrent sessions per organization', 1, 10000, 20],
  dailyStarts: ['Daily starts per organization, including layout reviews', 1, 1000000, 500],
  cloudStartCents: ['Estimated cost per cloud start in cents', 0, 1000000, 0],
  dailyBudgetCents: ['Daily cloud budget per organization in cents (0 disables)', 0, 100000000, 0],
  backgroundConcurrency: ['Concurrent background runs per organization', 1, 50, 2],
  backgroundUserStarts: ['Daily background page attempts per user', 1, 10000, 50],
  backgroundUserCents: ['Daily background budget per user in cents (0 disables)', 0, 10000000, 0],
  retentionDays: ['Audit and closed session retention in days', 1, 365, 30],
} as const;

export type Settings = Record<keyof typeof switches, boolean> & Record<keyof typeof fields, string> &
  Record<keyof typeof bounds, number> & { blockedCategories: number[] };

// Accept only bare names, explicit wildcard hosts and HTTP(S) roots.
// A path, credentials, query or port must never silently grant an entire site.
export function browserHosts(value: unknown, strict = true): string[] {
  const hosts = coerceAllowlist(value).map(raw => {
    const match = /^(?:https?:\/\/)?([a-z0-9.-]+)\/?$/i.exec(raw);
    const host = (match?.[1] ?? raw).toLowerCase();
    if (strict && (host.length > 253 || !/^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)
        || host.split('.').some(label => label.length > 63))) {
      throw new Error('Use a hostname or a site root without a path, port, credentials or query.');
    }
    return host;
  });
  return [...new Set(hosts)];
}

// A block covers the named domain and all its descendants. Never accept a
// path or an entry that cannot match a canonical CHAMP hostname.
export function champBlocks(value: unknown) {
  if (value === undefined) return [];
  if (typeof value !== 'string' || value.length > 8192 || value.includes('['))
    throw new Error('Enter blocked domains separated by commas or spaces.');
  const hosts = browserHosts(value).map(host => host.replace(/^\*\./, ''));
  if (hosts.some(host => !/\.[a-z]{2,}$/.test(host)))
    throw new Error('Enter complete domains such as example.org.');
  const unique = [...new Set(hosts)];
  if (unique.join(', ').length > 8192) throw new Error('Public browser blocklist is too long.');
  return unique;
}

// Retain the original config keys so existing exceptions and opt-outs survive upgrades.
export function publicWebPolicy(config: Record<string, unknown>) {
  return { blockedHosts: champBlocks(config.champBlockedHosts), threatFeed: config.champThreatFeed !== false };
}
export type PublicWebPolicy = ReturnType<typeof publicWebPolicy>;

export function settings(config: Record<string, unknown>, strict = false): Settings {
  const output = {} as Settings;
  const invalid = (key: string): never => { throw new Error('Invalid browser setting — ' + key); };
  for (const key of Object.keys(switches) as (keyof typeof switches)[]) {
    const value = config[key];
    // Older clients may omit the feed preference. Only explicit false disables it.
    if (strict && key === 'champThreatFeed' && value === undefined) {
      output[key] = true;
      continue;
    }
    if (strict && value===undefined && ['champDisableRendering','devReviewsEnabled','devReviewChatEnabled','devReviewChampEnabled','sitePrototypesEnabled'].includes(key)) {
      output[key]=false;
      continue;
    }
    if (strict && typeof value !== 'boolean') invalid(key);
    output[key] = ['autoEnabled','cloudEnabled','readOnly','screenshotEnabled','comparisonsEnabled','champThreatFeed'].includes(key) ? value !== false : value === true;
  }
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    const value = config[key];
    if (key === 'champBlockedHosts') {
      output[key] = champBlocks(value).join(', ');
      continue;
    }
    if (strict && (typeof value !== 'string' || value.length > 8192)) invalid(key);
    const list = key === 'allowlist' ? browserHosts(value, strict) : coerceAllowlist(value);
    if (strict && key !== 'allowlist' && list.some(item => !({
      temporaryDesktopHosts: /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i,
      profileHosts: /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i,
      desktopOrganizations: /^[1-9]\d*$/, browserModels: /^[\w.:/@+-]+$/,
    }[key]).test(item))) invalid(key);
    output[key] = list.join(', ');
  }
  for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
    const [,min,max,fallback] = bounds[key];
    const value = config[key] === undefined && !strict ? fallback : config[key];
    // Older tool configs allowed sub-minute idle timeouts.
    if (!strict && key === 'sessionTtlMinutes' && typeof value === 'number' && value > 0 && value <= 35791) {
      output[key] = value;
      continue;
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid(key);
    output[key] = value;
  }
  if ((output.dailyBudgetCents || output.backgroundUserCents) && !output.cloudStartCents) invalid('set an estimated cost per cloud start');
  const ids = config.blockedCategories ?? [];
  if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id < 1)) return invalid('blockedCategories');
  output.blockedCategories = [...new Set<number>(ids)];
  return output;
}
