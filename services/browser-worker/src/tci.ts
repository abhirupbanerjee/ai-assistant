import type { Page } from 'playwright';

export const tciPortal = 'https://www.gov.tc/publicservice/government-tenders';

// Called only in the offline, script-disabled context. Validate the entire
// Joomla category before filtering so an unreadable row can't look like a removal.
export async function readTci(page: Page, term: string) {
  const failure = { status: 'failed', reason: 'content' } as const;
  const rows = await page.evaluate(() => {
    const lists = document.querySelectorAll('form.com-content-category__articles');
    const tables = lists[0]?.querySelectorAll('table.com-content-category__table');
    if (
      lists.length !== 1 ||
      tables?.length !== 1 ||
      document.querySelector('.pagination, [rel~="next"], [rel~="prev"], a[href*="start="]')
    )
      return null;
    const entries = tables[0].querySelectorAll('tbody > tr');
    if (!entries.length || entries.length > 200) return null;
    return Array.from(entries, (row) => {
      const links = row.querySelectorAll<HTMLAnchorElement>('.list-title a[href]');
      if (links.length !== 1 || !links[0].getClientRects().length) return null;
      return { text: links[0].innerText, href: links[0].getAttribute('href') };
    });
  });
  if (!rows) return failure;
  const seen = new Set<string>();
  const tenders: { reference: string; notice: string; url: string }[] = [];
  const needle = term.trim().toLowerCase();
  for (const row of rows) {
    if (
      !row?.href ||
      !/^(?:https:\/\/www\.gov\.tc)?\/publicservice\/government-tenders\/[a-zA-Z0-9_-]+\/?$/.test(row.href)
    )
      return failure;
    const url = new URL(row.href, tciPortal).href;
    const notice = row.text.replace(/\s+/g, ' ').trim();
    const refs = [...notice.matchAll(/\bTR\s*(\d{2,4})\s*\/\s*(\d{1,6})\b/gi)];
    if (url.length > 1024 || notice.length > 1500 || refs.length !== 1) return failure;
    // The portal rewrites its slugs when titles or deadlines change.
    const reference = 'TR ' + refs[0][1] + '/' + refs[0][2];
    if (seen.has(reference)) return failure;
    seen.add(reference);
    if (notice.toLowerCase().includes(needle)) tenders.push({ reference, notice, url });
  }
  const heading = tenders.length + ' of ' + rows.length + ' listed tenders matched';
  return {
    status: 'ok',
    title: 'TCI Government Tenders',
    heading,
    tenders,
    excerpt: tenders
      .map((t) => t.notice)
      .join('\n')
      .slice(0, 400),
  } as const;
}
