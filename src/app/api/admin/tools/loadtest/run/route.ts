/**
 * Admin Load Test API - Trigger and retrieve k6 Cloud load tests
 *
 * POST /api/admin/tools/loadtest/run - Review or confirm a single admin run
 * GET  /api/admin/tools/loadtest/run?testId=<id> - Poll running test status
 * GET  /api/admin/tools/loadtest/run?url=<url> - Get latest results for a URL
 * GET  /api/admin/tools/loadtest/run - List recent tests
 */

import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import {
  startTestAsync,
  getTestStatus,
} from '@/lib/tools/loadtest';
import { getLatestLoadTestResult, getAllLoadTestResults } from '@/lib/db/compat/loadtest-results';

import { authorizeLoad } from '@/lib/dev/load-approval';
import { getReadyDb } from '@/lib/db/kysely';
import { isSameOrigin } from '@/lib/http-origin';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { storedVerdict } from '@/lib/dev/load-policy';

export async function POST(request: NextRequest) {
  try {
    const origin=request.headers.get('origin');
    if (!origin || !isSameOrigin(request) || request.headers.has('x-agent-bot-api-key') ||
        request.headers.has('x-workspace-slug') ||
        (process.env.NEXTAUTH_URL && origin!==new URL(process.env.NEXTAUTH_URL).origin))
      return NextResponse.json({error:'Access denied.'},{status:403});
    const user=await getCurrentUser();
    if (!user?.isAdmin) return NextResponse.json({error:'Admin access required'},{status:user?403:401});
    const body=await readBoundedJson(request,4096);
    const {action,id,plan,config}=await authorizeLoad(await getReadyDb(),user.email,body);
    if (action==='review') return NextResponse.json({success:true,approvalId:id,plan});
    startTestAsync(id,plan.url,plan.users,plan.duration,config,user.email);
    return NextResponse.json({success:true,testId:id});
  } catch (error) {
    if (error instanceof SiteError) return NextResponse.json({error:error.message},{status:error.status});
    return NextResponse.json({error:'Could not authorize the run.'},{status:503});
  }
}

/**
 * GET /api/admin/tools/loadtest/run
 * - ?testId=<id> → poll running test status
 * - ?url=<url>   → get latest stored result for a URL
 * - (no params)  → list recent tests
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!user.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }

    // Poll active test by ID
    const testId = request.nextUrl.searchParams.get('testId');
    if (testId) {
      const status = getTestStatus(testId);
      if (!status) {
        return NextResponse.json({ error: 'Test not found' }, { status: 404 });
      }
      return NextResponse.json(status);
    }

    // Get latest result for specific URL
    const url = request.nextUrl.searchParams.get('url');
    if (url) {
      const result = await getLatestLoadTestResult(url);
      if (!result) {
        return NextResponse.json({ found: false });
      }

      return NextResponse.json({
        found: true,
        result: {
          ...result,
          metrics: JSON.parse(result.metrics_json),
          passed: storedVerdict(result.metrics_json, result.passed),
        },
      });
    }

    // List recent tests
    const results = await getAllLoadTestResults(20);
    return NextResponse.json({
      results: results.map(r => ({
        ...r,
        metrics: JSON.parse(r.metrics_json),
        passed: storedVerdict(r.metrics_json, r.passed),
      })),
    });
  } catch (error) {
    console.error('[LoadTest API] Error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
