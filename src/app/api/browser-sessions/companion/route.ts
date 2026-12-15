import { approve, inspectPair, pulse } from '@/lib/browser/desktop';

export async function POST(request: Request) {
  const origin = request.headers.get('origin') ?? '';
  const allowed = process.env.BROWSER_EXTENSION_IDS?.split(',').map(s => s.trim()).filter(Boolean);
  if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin) || (allowed?.length && !allowed.includes(origin.slice(19))) ||
      request.headers.has('cookie') || !request.headers.get('content-type')?.startsWith('application/json')) {
    return new Response(null,{status:403});
  }
  try {
    const length = Number(request.headers.get('content-length'));
    if (!length || length > 1700000) return new Response(null,{status:413});
    const data = await request.json();
    if (data.action === 'inspect' && /^[a-f0-9]{48}$/.test(data.code)) {
      return Response.json(await inspectPair(data.code,data.origin));
    }
    if (data.action === 'approve' && /^[a-f0-9]{48}$/.test(data.code)) {
      return Response.json(await approve(data.code,data));
    }
    if ((data.action === 'pulse' || data.action === 'stop' || data.action === 'decide') && typeof data.secret === 'string') {
      const decision = data.action === 'decide' ? {token:data.token,allow:data.allow === true} : undefined;
      const step = await pulse(data.id,data.secret,data.action === 'stop',decision);
      return Response.json({ok:true,step});
    }
  } catch { /* Deliberately do not disclose grant state to unpaired clients. */ }
  return new Response(null,{status:403});
}
