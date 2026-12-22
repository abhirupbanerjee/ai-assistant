import type { Exhibit } from './planning';
import type { Box } from './routing';
export type Placement = {
  layout: string;
  rejected: string[];
  regions: (Box & { id: string; kind: string; refs: string[] })[];
};
export function split(area: Box, count: number, gap: number, vertical = false, weights?: number[]) {
  const w = weights?.length === count ? weights : Array<number>(count).fill(1);
  const total = w.reduce((a, b) => a + b);
  const extent = vertical ? 'h' : 'w',
    axis = vertical ? 'y' : 'x';
  const unit = (area[extent] - gap * (count - 1)) / total;
  let cursor = area[axis];
  return w.map((weight) => {
    const box = { ...area, [extent]: unit * weight, [axis]: cursor };
    cursor += weight * unit + gap;
    return box;
  });
}
export function candidates(e: Exhibit, area: Box, gap: number) {
  const n = e.blocks.length;
  if (n === 1) return [{ layout: 'full', boxes: [area] }];
  const prefer = e.blocks.some(
    (b) => b.kind === 'graph' || b.kind === 'layers' || b.kind === 'metrics' || b.kind === 'equation',
  )
    ? 'stack'
    : 'columns';
  const options = [
    ...new Set([
      e.layout,
      n === 4 ? 'grid' : n === 3 ? 'left' : prefer,
      'columns',
      'stack',
      ...(n >= 3 ? ['top', 'left'] : []),
    ]),
  ];
  return options
    .filter(
      (layout) =>
        layout &&
        layout !== 'auto' &&
        (layout !== 'grid' || n === 4) &&
        (!['top', 'left'].includes(layout) || n >= 3),
    )
    .map((layout) => {
      const column = layout === 'columns';
      let boxes: Box[];
      if (column || layout === 'stack')
        boxes = split(
          area,
          n,
          gap,
          !column,
          e.layout && e.layout !== 'auto' && e.layout !== layout ? undefined : e.weights,
        );
      else if (layout === 'grid') boxes = split(area, 2, gap, true).flatMap((row) => split(row, 2, gap));
      else {
        const top = layout === 'top';
        const [main, side] = split(area, 2, gap, top, e.weights ?? [3, 2]);
        boxes = [main, ...split(side, n - 1, gap, !top)];
      }
      return { layout: layout!, boxes };
    });
}
