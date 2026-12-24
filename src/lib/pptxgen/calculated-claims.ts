import { claimSchema, claimValue } from './decision';
import type { Story, Frame } from './storyboard';

// Only bind a matching row to its explicit calculated claim. Identical values or
// labels alone never identify additional dependents. Structured charts and
// cross-slide figure references go through resolveFigures.
export function repairTables(story: Story, repairs: string[], corrected: string[]) {
  const slides = story.slides.map((s, index) => {
    if (!s.claims?.length || s.capture || s.chartLinks?.length || s.exhibit?.required?.length) return s;
    const frame: Frame = structuredClone(s);
    for (const [ci, item] of frame.claims!.entries()) {
      const parsed = claimSchema.safeParse(item);
      if (!parsed.success) continue;
      const c = parsed.data;
      if (
        c.status !== 'calculated' ||
        c.decimals == null ||
        c.value == null ||
        !c.inputs?.length ||
        frame.claims!.filter((x) => x.label === c.label).length !== 1
      )
        continue;
      const computed = claimValue(c);
      if (
        computed == null ||
        !Number.isFinite(computed) ||
        Math.abs(computed - c.value) <= 0.5 * 10 ** -c.decimals + 1e-10
      )
        continue;
      const percent = /^(?:percent(?:age)?|%)$/i.test(c.unit);
      const tables = [
        ...(frame.tableData ? [frame.tableData] : []),
        ...(frame.exhibit?.blocks ?? []).filter((b) => b.kind === 'table').filter((b) => !b.refs?.length),
      ];
      const matches = tables.flatMap((table) =>
        table.rows.flatMap((row) => {
          if (String(row[0]).trim() !== c.label || row.length < 2) return [];
          return row.flatMap((cell, i) => {
            if (!i || (row.length > 2 && String(table.headers[i]).trim() !== c.period)) return [];
            const match = /^([$£€]?)(-?\d+(?:\.\d+)?)(%?)$/.exec(String(cell).trim());
            if (
              !match ||
              Number(match[2]) !== c.value ||
              (match[1] && match[1] !== c.unit) ||
              percent !== !!match[3]
            )
              return [];
            return [{ row, i, display: match[1] + computed.toFixed(c.decimals!) + match[3] }];
          });
        }),
      );
      if (matches.length !== 1) continue;
      const { row, i, display } = matches[0];
      const old = String(row[i]);
      // Protect any other unbound occurrence in the same authored component.
      if (
        frame.speakerNotes?.includes(old) ||
        [frame.title, frame.description, frame.content, frame.takeaway].some((t) => t?.includes(old))
      )
        continue;
      row[i] = display;
      frame.claims![ci] = { ...c, value: Number(computed.toFixed(c.decimals)) };
      const message =
        'Slide ' +
        (index + 1) +
        ' · recalculated ' +
        c.label +
        ' from ' +
        old +
        ' to ' +
        display +
        ' using stated inputs.';
      repairs.push(message);
      corrected.push(message);
    }
    return frame;
  });
  return { ...story, slides };
}
