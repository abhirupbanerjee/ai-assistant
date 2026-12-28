import { getCurrentUser } from '@/lib/auth';
import { validAttempt } from '@/lib/chat-stop';
import { readChatRun } from '@/lib/chat-runs/store';
import { getReadyDb } from '@/lib/db/kysely';
import { activeOrganization } from '@/lib/active-membership';
import { getUserId } from '@/lib/users';

export async function GET(request: Request, { params }: { params: Promise<{ threadId: string }> }) {
  const actor = await getCurrentUser();
  if (!actor) return new Response(null, { status: 401 });
  const id = await getUserId(actor.id);
  if (!id) return new Response(null, { status: 404 });
  const { threadId } = await params;
  const query = new URL(request.url).searchParams;
  const submission = query.get('submission');
  if (submission !== null && !validAttempt(submission)) return new Response(null, { status: 400 });
  const db = await getReadyDb();
  const run = await readChatRun(
    db,
    { user: id, thread: threadId, org: await activeOrganization(db, id) },
    submission ?? undefined,
    query.get('message') ?? undefined,
  );
  if (run === undefined) return new Response(null, { status: 404 });
  return Response.json({ run }, { headers: { 'Cache-Control': 'private, no-store' } });
}
