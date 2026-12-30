import { createHash } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import { openPackage } from '../projects/office';
import type { Frame } from './storyboard';
import type { PresentationReview } from '@/types/pptx-gen';
export function manifest(bytes: Buffer, pages: Frame[],pack?:import('../design-library/catalog').Selection['pack']): PresentationReview['manifest'] {
  const zip = openPackage(bytes);
  return pages.map((f, i) => {
    const xml = zip.readAsText('ppt/slides/slide' + (i + 1) + '.xml');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const objects = Array.from(doc.getElementsByTagName('p:cNvPr')).flatMap((n) => {
      const name = n.getAttribute('name');
      if (!name) return [];
      const el = n.parentNode!.parentNode as Element;
      const first = (tag: string) => el.getElementsByTagName(tag)[0];
      const kind =
        el.tagName === 'p:grpSp'
          ? 'group'
          : first('a:tbl')
            ? 'table'
            : first('c:chart')
              ? 'chart'
              : first('a:custGeom')
                ? 'freeform'
                : first('asvg:svgBlip')
                  ? 'svg'
                  : el.tagName === 'p:pic'
                    ? 'image'
                    : el.tagName === 'p:cxnSp'
                      ? 'connector'
                      : first('a:t')
                        ? 'text'
                        : 'shape';
      const region = Number(
        /^Region (\d+)/.exec(name)?.[1] ??
          /^Region (\d+)/.exec(
            first('p:sp')?.getElementsByTagName('p:cNvPr')[0]?.getAttribute('name') ?? '',
          )?.[1],
      );
      return [{ name, id: Number(n.getAttribute('id')), kind, region: f.placement?.regions[region - 1]?.id }];
    });
    return {
      ...(f.workflowFallback && {workflowFallback:f.workflowFallback,
        workflowSourceDigest:f.workflowFallback === 'image'
          ? createHash('sha256').update(f.speakerNotes?.split('Diagram source (illustration)\n').at(-1) ?? '').digest('hex')
          : f.mermaid ? createHash('sha256').update(f.mermaid).digest('hex') : undefined}),
      ...(pack && {designFamily:pack.family,designVersion:pack.version}),
      ...(f.design && {design:f.design}),
      page: i + 1,
      id: f.exhibit?.id ?? f.guideId ?? 'page-' + (i + 1),
      source: (f.sourceIndex ?? i) + 1,
      layout: f.placement?.layout ?? f.type,
      regions: f.placement?.regions ?? [],
      rejected: f.placement?.rejected ?? [],
      objects,
    };
  });
}
