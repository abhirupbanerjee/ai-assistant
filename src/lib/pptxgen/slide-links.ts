// Validate the relationship used by the visible shape, not just an orphan
// slide reference elsewhere in the package.
export function linksTo(doc: Document, rels: Document, name: string, target: number) {
  const shape = Array.from(doc.getElementsByTagName('p:sp')).find((o) => {
    const tag = o.getElementsByTagName('p:cNvPr')[0];
    return tag?.getAttribute('name') === name && !/^(1|true)$/.test(tag.getAttribute('hidden') ?? '');
  });
  if (!shape) return false;
  const ids = Array.from(shape.getElementsByTagName('a:hlinkClick'), (link) => link.getAttribute('r:id'));
  return (
    ids.length > 0 &&
    ids.every(
      (id) =>
        !!id &&
        Array.from(rels.getElementsByTagName('Relationship')).some(
          (r) =>
            r.getAttribute('Id') === id &&
            !r.hasAttribute('TargetMode') &&
            r.getAttribute('Type')?.endsWith('/slide') &&
            r.getAttribute('Target') === 'slide' + target + '.xml',
        ),
    )
  );
}
