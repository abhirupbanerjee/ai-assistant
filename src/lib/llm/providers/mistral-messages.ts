import { isMistral5 } from '../../model-compatibility';
import { HTTPClient } from '@mistralai/mistralai/lib/http';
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

// The pinned SDK strips unknown fields during serialization. Apply the
// validated setting after serialization, only on this request's HTTP client.
export function mistralHttp(effort: unknown, fetcher?: typeof fetch) {
  const client = new HTTPClient({fetcher});
  client.addHook('beforeRequest', async req => {
    if (!req.url.endsWith('/chat/completions')) return req;
    const body = await req.clone().json();
    if (isMistral5(body.model)) {
      // Internal callers can pass raw temperatures, bypassing the chat helper.
      delete body.temperature;
      body.reasoning_effort = effort === 'max' || effort === 'high' ? effort : 'low';
    } else if (typeof effort === 'string' && ['none', 'low', 'medium', 'high', 'max'].includes(effort)) {
      body.reasoning_effort = effort;
    } else {
      return req;
    }
    return new Request(req, { body: JSON.stringify(body) });
  });
  return client;
}

export function mistralText(content:unknown) {
  let text = '', thinking = '';
  if (typeof content === 'string') text = content;
  if (Array.isArray(content)) for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') text += part.text;
    if (part?.type === 'thinking' && Array.isArray(part.thinking)) thinking += mistralText(part.thinking).text;
  }
  return {text,thinking};
}
