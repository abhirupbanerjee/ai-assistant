import { readSlides } from '../projects/office';

// An outline can end mid-sentence. Clear only standalone allegations for
// which all quoted fragments continue on the same page in the actual PPTX.
// Never dismiss missing evidence, incorrect claims or visual clipping.
export function checkExcerpts(bytes: Buffer, pages: { sourceIndex?: number }[], findings: string[]) {
  let exported: ReturnType<typeof readSlides> | undefined;
  const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
  return findings.filter(issue => {
    const location = /^Slide (\d+)\s*[:·]/i.exec(issue);
    if (!location || !/\b(?:ends? at|truncated at|cut off at)\b/i.test(issue) ||
        /\b(?:missing|lacks?|omits?|absent|wrong|incorrect|unverified|broken|invalid|unsupported|clipped|overlap|visible|rendered|on[- ]slide|conflict|mismatch|disagree|also)\b/i.test(issue)) return true;
    // Keep mixed findings for independent review, including any second
    // sentence and any extra unquoted numerical claim.
    const unquoted = issue.slice(location[0].length).replace(/[“"‘'][^”"’']+[”"’']/g, '');
    if (/[.!?]\s+\S|\d|\b(?:but|however|whereas|except|despite)\b/i.test(unquoted)) return true;
    const fragments = [...issue.matchAll(/[“"‘']([^”"’']{1,})[”"’']/g)]
      .map(m => normalize(m[1]).replace(/^[.…]+|[.,…]+$/g, ''));
    if (!fragments.length) return true;
    const source = Number(location[1]) - 1;
    try {
      exported ??= readSlides(bytes);
      if (exported.length !== pages.length) return true;
      const texts = exported.flatMap((p, i) => (pages[i].sourceIndex ?? i) === source ? [normalize(p.text)] : []);
      // A contrast such as "ends at X while the source gives XYZ" must
      // include the complete value and cannot hide an actually cut URL.
      return !fragments.every((f, i) => {
        if (f.length < 8) return false;
        return texts.some(text => {
          const start = text.indexOf(f);
          if (start < 0) return false;
          if (i && f.startsWith(fragments[0]) && f.length > fragments[0].length) return true;
          const suffix = text.slice(start + f.length);
          return /^[\p{L}\p{N}_/-]/u.test(suffix);
        });
      });
    } catch {
      return true;
    }
  });
}

// Outline feedback uses authored positions. Convert only explicit locations,
// preserving page ranges, dates, percentages and unrelated quantities.
export function physicalReferences(message: string, pages: {sourceIndex?:number}[]) {
  return message.replace(/\b(slides?)\s+(\d+(?:(?:,\s*|\s+and\s+|\s*[–-]\s*)\d+)*)/gi,
    (_,label:string,numbers:string) => label+' '+numbers.replace(/\d+/g, (n,offset) => {
      const matches = pages.flatMap((p,i)=>(p.sourceIndex ?? i) === Number(n)-1 ? [i+1] : []);
      if (matches.length<2) return String(matches[0] ?? n);
      if (/^[–-]/.test(numbers.slice(offset+n.length).trim())) return String(matches[0]);
      if (/[–-]$/.test(numbers.slice(0,offset).trim())) return String(matches.at(-1));
      return matches[0]+'–'+matches.at(-1);
    }));
}
