import { technicalDiagram } from './diagram-gen/catalog';
import type OpenAI from 'openai';

type Tool = OpenAI.Chat.ChatCompletionFunctionTool;

function chatSelectionEnabled(): boolean {
  return process.env.CHAT_TOOL_SELECTION !== 'off';
}

/** Only standalone instructions. Keep conditional or code examples on the normal route. */
export function requestsNoTools(message: string): boolean {
  if (!chatSelectionEnabled() || !/\btools\b/i.test(message)) return false;
  // Look outside fenced code. Splitting before matching avoids backtracking over long whitespace.
  return message
    .split('```')
    .some(
      (part, index) =>
        index % 2 === 0 &&
        part
          .split(/(?:[.!?](?=\s|$)|\n)/)
          .some(sentence =>
            /^(?:please\s+)?(?:(?:do not|don['’]t|never)\s+(?:use|call)|use no|no)\s+(?:any\s+)?tools(?:\s+or save anything)?$/i.test(
              sentence.trim(),
            ),
          ),
    );
}

// Local meta-call. It never dispatches through the registry. The server can restore only
// the exact definitions that survived authorization, provider and request filters.
export const EXPAND_CHAT_TOOLS = 'load_additional_tools';
const expand: Tool = {
  type: 'function',
  function: {
    name: EXPAND_CHAT_TOOLS,
    description:
      'If a required capability is missing, call once to load all available search, browser, knowledge, data, file, media, website, integration and agent tools. Skip if you can already answer.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};

const profiles = {
  conversation: [],
  knowledge: ['kb_summary', 'kb_search', 'kb_read', 'knowledge_extract', 'request_clarification'],
  chart: ['chart_gen'],
  diagram: ['diagram_gen'],
  image: ['image_gen'],
  translation: ['translation'],
  podcast: ['podcast_gen'],
  workbook: ['xlsx_gen'],
} as const;
type Profile = keyof typeof profiles;

// Deliberately conservative. Multi-domain requests and unrecognized prompts retain the
// full set. Do not rank or reorder definitions with a per-turn score (prefix caching).
function classify(text: string): Profile | undefined {
  const external =
    /https?:\/\/|@|^\s*\/|\b(?:web_search|search online|browse|latest|today|current|recent|news|weather|stock|price|tomorrow|yesterday|research|sources?|cite|fetch)\b/i;
  const scoped =
    /\b(?:agent\w*|project|internal|private|our|my|website|dashboard|database|sql|data source|data_source|aggregate_data|analytics|query|connector|integration|mcp)\b/i;
  const workflow =
    /\b(?:upload\w*|attach\w*|files?|pdf|docx?|pptx?|powerpoint|slides?|deck|presentation|html|report|export|publish|save|email|send|code|api|run|execute)\b/i;
  if (external.test(text) || scoped.test(text) || workflow.test(text)) return;
  const matches: Profile[] = [];
  if (/\b(?:knowledge base|kb|kb_read|kb_search|kb_summary)\b/i.test(text)) matches.push('knowledge');
  const specific = technicalDiagram(text);
  if (!specific && /\b(?:charts?|chart_gen|bar graph|line graph)\b/i.test(text)) matches.push('chart');
  if (specific || /\b(?:diagrams?|flowcharts?|diagram_gen|mermaid)\b/i.test(text)) matches.push('diagram');
  if (/\b(?:images?|image_gen|illustration|picture)\b/i.test(text)) matches.push('image');
  if (/\b(?:translate|translation)\b/i.test(text)) matches.push('translation');
  if (/\b(?:podcast|podcast_gen)\b/i.test(text)) matches.push('podcast');
  if (/\b(?:workbook|spreadsheet|xlsx|xlsx_gen|excel)\b/i.test(text)) matches.push('workbook');
  if (matches.length > 1) return;
  if (matches.length === 1) return matches[0];
  if (
    /^(?:hi|hello|hey|thanks|thank you|good (?:morning|afternoon|evening))[!.? ]*$/i.test(text) ||
    /^(?:please\s+)?(?:explain|define|rewrite|rephrase|proofread|summari[sz]e|simplify|what (?:is|are)|how (?:does|do)|why (?:does|do))\s/i.test(
      text,
    )
  )
    return 'conversation';
}

export function selectChatTools(
  message: string,
  allowed: Tool[],
  routed: ReadonlySet<string>,
): { tools: Tool[]; profile: Profile } | undefined {
  if (!chatSelectionEnabled() || !allowed.length || allowed.some(t => t.function.name === EXPAND_CHAT_TOOLS))
    return;
  const profile = classify(message.trim());
  if (!profile) return;
  let names: readonly string[] = profiles[profile];
  // Do not offer a competing inventory call ahead of an explicit search/read
  // sequence. Keep ambiguity resolution and a way to recover other capabilities.
  if (profile === 'knowledge') {
    const explicit = new Set(
      message.toLowerCase().match(/\b(?:kb_read|kb_search|kb_summary|knowledge_extract)\b/g),
    );
    if (explicit.size > 1) {
      if ([...explicit].some(name => !allowed.some(tool => tool.function.name === name))) return;
      names = names.filter(name => explicit.has(name) || name === 'request_clarification');
    }
  }
  // Keep every skill and legacy routing match, even when the provider downgrades
  // forced tool choice to auto. Do not substitute another tool for a missing one.
  if ([...routed].some(name => !names.includes(name))) return;
  const words = new Set(message.toLowerCase().match(/[a-z0-9_]+/g));
  if (
    allowed.some(
      t =>
        t.function.name.includes('_') &&
        words.has(t.function.name.toLowerCase()) &&
        !names.includes(t.function.name),
    )
  )
    return;
  // Keep authorized public search immediately available even on a short
  // first turn. It cannot replace a missing task tool or grant new access.
  if (names.length && !allowed.some(t => names.includes(t.function.name) && t.function.name !== 'request_clarification')) return;
  const selected = allowed.filter(t => t.function.name === 'web_search' || names.includes(t.function.name));
  if (selected.length + 1 >= allowed.length) return;
  return { profile, tools: [...selected, expand] };
}
