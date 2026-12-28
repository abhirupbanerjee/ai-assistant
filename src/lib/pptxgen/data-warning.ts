import type { Frame } from './storyboard';

// Preserve the editable series and rows while clearly marking their review status.
export const dataNotice = 'Review required. Verify the data before use.';
export const noticeColor = (dark: boolean) => dark ? 'FF8888' : 'B42318';

export function canFlag(frame?: Frame) {
  return !!frame && !frame.capture && !frame.imagePrompt && !frame.revisionGuide &&
    ((frame.type === 'content' && /\d/.test(frame.content ?? '')) ||
      !!frame.chartData || !!frame.tableData || ['stats', 'metric-cards', 'comparison-matrix'].includes(frame.type) ||
      !!frame.exhibit?.blocks.some(b => b.kind === 'chart' || b.kind === 'table'));
}

// Keep the original precision and calculations in the speaker notes. A
// citation rejected in preflight is excluded before creating this draft.
export function flagged(frame: Frame): Frame {
  const original = frame.speakerNotes;
  const speakerNotes = original?.startsWith(dataNotice) ? original : [dataNotice, original].filter(Boolean).join('\n');
  return {...frame, unverifiedData: true, speakerNotes};
}

export const warningIssue = (page: number) =>
  'Page ' + page + ' · Unverified data shown with a red warning. Check the original source.';
