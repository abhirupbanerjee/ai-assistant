import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { getChatModels } from '@/lib/chat-models';
import { supportsInternalCompletionModel } from '@/lib/llm-client';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const filteredModels = await getChatModels();
  return NextResponse.json({ models: filteredModels.map(model => ({ ...model,
    strictSourceCompatible: supportsInternalCompletionModel(model.id) })) });
}
