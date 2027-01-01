// Resolve the user's current output before PPTX heuristics split comma-separated lists.
// Previous user turns supply evidence only. A selected slide edit is handled by the caller.
const picture = /\b(?:images?|pngs?|illustrations?|pictures?|infographics?|photos?)\b/i;
const slides = /\b(?:powerpoint|pptx?|slides?|deck|presentation)\b/i;
const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export type OutputIntent = {
  kind: 'image' | 'both' | 'diagram' | 'deck' | 'review' | 'clarify' | 'default';
  views: string[];
  architecture: boolean;
  png: boolean;
  svg?: boolean;
  includePng?: boolean;
};
export function outputIntent(text: string, tools: string[] = []): OutputIntent {
  const raw = text
    .replace(/\x60{3,}[\s\S]*?\x60{3,}/g, '')
    .trim()
    .toLowerCase();
  // Resolve exclusions before normalizing format words for the existing image heuristics.
  const formats = raw.replace(
    /\b(?:editable\s+)?vector(?:\s+(?:images?|graphics?|illustrations?|artwork|files?))?\b/g,
    (term) => (/\s/.test(term) ? 'svg' : term),
  );
  let excludeSvg = false,
    excludePng = false;
  const requested = formats.replace(
    /\b(?:without|no|not|exclude|skip|avoid|instead of|rather than|do not (?:use|create|generate)|don't (?:use|create|generate))\s+(?:(?:any|a|an|the|editable|raster|format)\s+)*(svgs?|pngs?)\b/g,
    (_, format: string) => {
      if (format.startsWith('svg')) excludeSvg = true;
      else excludePng = true;
      return '';
    },
  );
  const svg = /\bsvgs?\b/.test(requested);
  const png = /\bpngs?\b/.test(requested);
  const request = requested.replace(/\bsvg(s?)\b/g, 'png$1');
  const architecture = /\b(?:architectures?|solution designs?|system topology)\b/.test(request);
  const result = (kind: OutputIntent['kind'], views: string[] = []): OutputIntent => ({
    kind,
    views,
    architecture,
    png: !svg && (png || (excludeSvg && !excludePng)),
    ...(svg && png ? { includePng: true } : {}),
    svg: svg || undefined,
  });
  const command = request.match(/^\/(\w+)\b/)?.[1];
  const imageCommand =
    tools.includes('image_gen') || ['image', 'photo', 'infographic'].includes(command ?? '');
  const deckCommand = tools.includes('pptx_gen') || ['slide', 'slides', 'pptx'].includes(command ?? '');
  const diagramCommand = tools.includes('diagram_gen') || ['diagram', 'c4'].includes(command ?? '');
  if (deckCommand && !imageCommand && !/\b(?:both|separate(?:ly)?|plus|also)\b/.test(request))
    return result('deck');
  if (diagramCommand && !imageCommand) return result('diagram');
  if (!imageCommand && !picture.test(request) && !architecture) return result('default');
  const positive = request.replace(
    /\b(?:no|without|exclude|skip|not|instead of|rather than)\s+(?:any |a |the )?(?:powerpoint|pptx?|slides?|deck|presentation|images?|pngs?|illustrations?|mermaid|c4)\b/gi,
    '',
  );
  if (
    (excludeSvg && excludePng) ||
    (svg && excludeSvg) ||
    (png && excludePng) ||
    (svg && png && /\b(?:svgs?|pngs?)\s+(?:files?\s+)?or\s+(?:an?\s+)?(?:svgs?|pngs?)\b/.test(requested))
  )
    return result('clarify');
  const deck = slides.test(positive);
  if (
    !imageCommand &&
    /^(?:please\s+)?(?:review|inspect|explain|analy[sz]e|check|compare|describe|what|how|why|assess|critique)\b/.test(
      request,
    ) &&
    !/\b(?:create|export|generate|produce|prepare|make|draw|build|deliver)\b/.test(request)
  )
    return result('review');
  if (!imageCommand && /\b(?:do not|don't|never)\s+(?:create|generate|draw|export|make)\b/.test(request))
    return result('review');
  if (!imageCommand && !picture.test(positive)) {
    if (/\b(?:markdown|html|pdf|docx|xlsx)\b/.test(positive)) return result('default');
    if (/\b(?:mermaid|c4)\b/.test(positive) && !deck) return result('diagram');
    return result('default');
  }
  const embedded =
    /\b(?:insert|embed|include|place|put|use)\b.*\b(?:images?|photos?|pictures?|pngs?)\s+(?:in|into|on|inside|within)\b/.test(
      positive,
    );
  if (!imageCommand && embedded && deck && !/\b(?:standalone|separately)\b/.test(positive))
    return result('deck');
  const mixed =
    (deckCommand && picture.test(positive)) ||
    (deck &&
      /\b(?:both|plus|separate(?:ly)?|standalone|also)\b|(?:pngs?|images?)\s+(?:and|&)\s+(?:an? |the )?(?:editable )?(?:pptx|powerpoint|deck|slides?)|(?:pptx|powerpoint|deck|slides?)\s+(?:and|&)\s+(?:an? |the )?(?:pngs?|images?)\b/.test(
        positive,
      ));
  if (
    !imageCommand &&
    /\b(?:either|or)\s+(?:an? )?(?:pptx|powerpoint|deck|slides?|pngs?|images?|mermaid|c4)\b/.test(positive)
  )
    return result('clarify');
  if (
    !imageCommand &&
    !mixed &&
    deck &&
    !/\b(?:images?|pngs?)\s+for\s+(?:an? |the |my )?(?:presentation|deck|slides?)\b/.test(positive) &&
    !/\b(?:as|into)\s+(?:separate )?(?:pngs?|images?)\b/.test(positive)
  )
    return result('deck');
  if (
    !imageCommand &&
    !mixed &&
    /\b(?:attached|uploaded|existing|input|this|these|my)\s+(?:architecture )?(?:images?|photos?|pngs?|pictures?)\b/.test(
      positive,
    ) &&
    !/\b(?:generate|regenerate|redraw|draw|edit|recreate|create|produce)\s+(?:an? |new |another )?(?:architecture )?(?:images?|illustrations?|pngs?|pictures?)\b/.test(
      positive,
    )
  )
    return result('review');
  if (
    !imageCommand &&
    /\b(?:xlsx|excel|docx|pdf|html|report|website|webpage|spreadsheet)\b/.test(positive) &&
    !mixed &&
    !/\b(?:as|into|create|generate|produce|prepare)\s+(?:an? )?(?:architecture )?(?:pngs?|images?)\b/.test(
      positive,
    )
  )
    return result('default');
  if (
    !imageCommand &&
    !/\b(?:prepare|create|generate|regenerate|make|produce|export|draw|design|deliver|build|provide|give|want|need|show|render|redraw|again|instead|only|as|convert|turn|send|simpler)\b/.test(
      positive,
    ) &&
    !architecture &&
    !png &&
    !svg
  )
    return result('default');
  const countText = positive.match(
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:separate|individual|simple|architecture|different|distinct|downloadable|standalone|technical)\s+)*(?:images?|pngs?|illustrations?|photos?|pictures?)\b/,
  )?.[1];
  const count = countText ? Number(countText) || words.indexOf(countText) : undefined;
  if (count !== undefined && (count < 1 || count > 32)) return result('clarify');
  const overview =
    /\b(?:consolidated|combined|overview)\b/.test(positive) &&
    /\b(?:individual|separate|each|details?|rest|plus|and)\b/.test(positive);
  const list =
    positive.match(
      /(?:\b(?:images|pngs|illustrations|views|pictures|photos)\s*(?:for|of|showing|:|–|-)\s*|\b(?:one (?:image )?(?:for )?each|separate (?:views|images) for)\s*[:\-]?\s*)([^.!?;\n]+)/,
    )?.[1] ??
    positive.match(
      /(?:generate|prepare|produce|make|create|draw|\/image)\s+(?:separate |individual )?([^.!?;\n]+?)\s+(?:architecture )?(?:images|pngs)\b/,
    )?.[1];
  const names =
    list
      ?.replace(/\s+architectures?\b.*$/, '')
      .replace(/\s+(?:and |plus )?(?:one |an? )?(?:consolidated|combined|overview)\b.*$/, '')
      .split(/\s*(?:,|\band\b|\bplus\b|&)\s*/)
      .map((v) => v.trim().replace(/^(?:an? |the )| (?:views?|image|architecture)$/g, ''))
      .filter(Boolean) ?? [];
  const named =
    !/\b(?:each|all)\s+(?:showing|containing|with|including)\b/.test(positive) &&
    names.length > 1 &&
    names.every((v) => /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,55}$/u.test(v));
  const views = named ? [...new Set([...(overview ? ['consolidated'] : []), ...names])] : [];
  if (
    views.length > 32 ||
    (count && views.length && count !== views.length) ||
    (!views.length &&
      !count &&
      /\b(?:separate|individual|multiple|several)\s+(?:architecture )?(?:images|pngs)\b/.test(positive))
  )
    return result('clarify');
  return result(
    mixed ? 'both' : 'image',
    views.length
      ? views
      : Array.from({ length: count ?? 1 }, (_, i) => (count && count > 1 ? 'image ' + (i + 1) : 'image')),
  );
}

export function permitsExport(intent: OutputIntent, name: string) {
  if (
    ![
      'image_gen',
      'pptx_gen',
      'diagram_gen',
      'doc_gen',
      'xlsx_gen',
      'html_gen',
      'chart_gen',
      'file_to_html',
      'podcast_gen',
      'site_gen',
      'site_project',
    ].includes(name)
  )
    return true;
  switch (intent.kind) {
    case 'image':
      return name === 'image_gen';
    case 'both':
      return name === 'image_gen' || name === 'pptx_gen';
    case 'deck':
      return name === 'pptx_gen';
    case 'diagram':
      return name === 'diagram_gen';
    case 'review':
    case 'clarify':
      return false;
    default:
      return true;
  }
}
