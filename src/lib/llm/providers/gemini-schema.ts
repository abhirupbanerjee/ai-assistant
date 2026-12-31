// ANY mode compiles a grammar for each function. The full union of slide,
// exhibit and block schemas exceeds Google's state budget. Use one JSON
// string per slide on the wire. Only the dispatch copy is decoded, leaving
// the original signed parts available for native multi-turn replay.
export const geminiDeckSchema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    slidesJson: {
      type: 'array',
      items: { type: 'string' },
      description: 'In order, one JSON-encoded object per slide. Include type, title, and the matching slide fields. Example string value: {"type":"title","title":"Opening"}',
    },
    optionsJson: {
      type: 'string',
      description: 'Optional JSON object with theme, accentColor, palette (ordered hex colors from the brief or supported brand or country context, otherwise light neutrals on white with distinct muted series), font, brief, figures, evidenceMap or decisionData. A brief requires audience, decision and purpose (pitch, review, walkthrough, training, solution or performance). Its optional mode is live, reading or workshop.',
    },
  },
  required: ['title', 'slidesJson'],
};

export function decodeGeminiDeck(args: Record<string, unknown>) {
  if (!('slidesJson' in args) && !('optionsJson' in args)) return args;
  if (Buffer.byteLength(JSON.stringify(args)) > 5 * 1024 * 1024)
    throw Object.assign(Error('Gemini presentation payload exceeds 5 MB.'), {code:'INVALID_TOOL_STREAM', recoverable:false});
  function object(value: unknown) {
    if (typeof value !== 'string') throw Error();
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error();
    return parsed as Record<string, unknown>;
  }
  try {
    if (Object.keys(args).some(k => !['title','slidesJson','optionsJson'].includes(k)) ||
        !Array.isArray(args.slidesJson) || !args.slidesJson.length || typeof args.title !== 'string') throw Error();
    const options = args.optionsJson === undefined ? {} : object(args.optionsJson);
    if (Object.keys(options).some(k => !['theme','accentColor','palette','font','brief','figures','evidenceMap','decisionData'].includes(k))) throw Error();
    return { ...options, title: args.title, slides: args.slidesJson.map(object) };
  } catch {
    throw Object.assign(new Error('Invalid Gemini presentation JSON. No tool in this batch ran.'),
      { code: 'INVALID_TOOL_STREAM', recoverable: false });
  }
}
