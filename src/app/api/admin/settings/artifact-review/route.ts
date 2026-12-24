import { NextResponse } from 'next/server';
import { getCurrentUser, isAdminRole } from '@/lib/auth';
import { getEligibleFallbackModels } from '@/lib/llm-fallback';
import { getPolicy, history } from '@/lib/artifact-review/config';
import { policySchema } from '@/lib/artifact-review/settings';
import { getLlmFallbackSettings, setSetting } from '@/lib/db/compat/config';
import { resolveUserOrganizationId } from '@/lib/org-membership';
import { getToolConfig } from '@/lib/db/compat/tool-config';
import { normalizeModelId } from '@/lib/model-compatibility';
import { runWithContextAsync } from '@/lib/request-context';

async function handle(request?: Request) {
  const user = await getCurrentUser();
  const reply = (error: string, status: number) => NextResponse.json({ error }, { status });
  if (!user || !isAdminRole(user.role)) return reply('Administrator access required.', user ? 403 : 401);
  try {
    const org = await resolveUserOrganizationId(user);
    return await runWithContextAsync({ organizationId: org ?? undefined }, async () => {
      const [settings, eligible, fallback] = await Promise.all([
        getPolicy(),
        getEligibleFallbackModels(),
        getLlmFallbackSettings(),
      ]);
      const models = eligible.map(({ id, displayName }) => ({ id, displayName }));
      const toolReviewer = async () => {
        const id = (await getToolConfig('pptx_gen'))?.config?.reviewerModel;
        return typeof id === 'string' ? id : '';
      };
      if (!request) {
        const recent = await Promise.race([
          history(org).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 900)),
        ]);
        return NextResponse.json(
          { settings, models, recent, fallback: fallback.universalFallback, inheritedReviewer: await toolReviewer() },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }
      const raw = await request.json().catch(() => null);
      // An older admin client may still submit the original full policy.
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && !Object.hasOwn(raw, 'pptxAuthor'))
        raw.pptxAuthor = settings.pptxAuthor;
      const result = policySchema.safeParse(raw);
      if (!result.success || Object.keys(policySchema.shape).some((k) => !Object.hasOwn(raw, k)))
        return reply('Invalid review settings.', 400);
      for (const [key, id] of Object.entries(result.data.reviewers)) {
        if (
          id &&
          settings.reviewers[key as keyof typeof settings.reviewers] !== id &&
          !models.some((m) => m.id === id)
        )
          return reply('Choose an available reviewer with vision and tool support.', 400);
      }
      const { pptxAuthor, reviewers } = result.data;
      if (pptxAuthor) {
        if (settings.pptxAuthor !== pptxAuthor && !models.some((m) => m.id === pptxAuthor))
          return reply('Choose an available PowerPoint author with vision and tool support.', 400);
        const reviewer = reviewers.pptx ?? await toolReviewer();
        if (reviewer && normalizeModelId(reviewer) === normalizeModelId(pptxAuthor))
          return reply('Choose a PowerPoint reviewer different from the author and editor.', 400);
      }
      await setSetting('artifact-review', result.data, user.email);
      return NextResponse.json({ settings: result.data });
    });
  } catch {
    return reply('Review settings are unavailable.', 500);
  }
}
export async function GET() {
  return handle();
}
export async function PUT(request: Request) {
  return handle(request);
}
