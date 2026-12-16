import type OpenAI from 'openai';
import type { Messages } from '@mistralai/mistralai/models/components/chatcompletionrequest';

// The SDK converts camelCase properties to wire keys. A tool-only assistant
// turn loses its entire payload if we forward only role and content (3240).
export function mistralMessages(history: OpenAI.Chat.ChatCompletionMessageParam[]): Messages[] {
  const result: Messages[] = [];
  for (const message of history) {
    const { role, content } = message;
    if (role === 'assistant') {
      const toolCalls = message.tool_calls?.map(call => {
        if (call.type !== 'function') throw new Error('Unsupported Mistral tool call');
        return { id: call.id, type: call.type, function: {
          name: call.function.name, arguments: call.function.arguments,
        } };
      });
      const text = Array.isArray(content)
        ? content.map(part => part.type === 'text' ? part.text : part.refusal).join('\n')
        : content;
      if (!toolCalls?.length && !text?.trim()) continue;
      result.push({ role, content: text || null, ...(toolCalls?.length ? { toolCalls } : {}) });
    } else if (role === 'tool') {
      result.push({ role, toolCallId: message.tool_call_id, content });
    } else if (role === 'user') {
      result.push({ role, content: typeof content === 'string' ? content : content.map(part => {
        if (part.type === 'text') return part;
        if (part.type === 'image_url') return { type: part.type, imageUrl: part.image_url.url };
        throw new Error('Unsupported Mistral content type');
      }) });
    } else if (role === 'system' || role === 'developer') {
      result.push({ role: 'system', content });
    } else {
      throw new Error('Unsupported Mistral message role');
    }
  }
  return result;
}
