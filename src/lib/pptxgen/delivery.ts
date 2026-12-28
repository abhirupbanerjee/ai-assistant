import type {prepareRecord} from '../db/compat/presentation-revisions';
import { fingerprint } from './disposition';
import type { RequestContext } from '../request-context';
import { RevisionProblem } from './revisions';
import { SlideProblem } from './problem';
import { readFile } from 'node:fs/promises';
import { getDb } from '../db/kysely';
import { addThreadOutput, addWorkspaceOutput, type getThreadContext } from '../db/compat/threads';

type Context = Awaited<ReturnType<typeof getThreadContext>>;

export async function registerDeck(
  ctx: Context,
  thread: string,
  requestId: string,
  filename: string,
  filepath: string,
  bytes: Buffer,
  finalReview?: import('@/types/pptx-gen').PresentationReview['finalReview'],
  review?: import('@/types/pptx-gen').PresentationReview,
  revision?: ReturnType<typeof prepareRecord>,
) {
  const config = JSON.stringify({ requestId, finalReview, review: review && {...review,manifest:undefined},
    revisionAvailable: revision?.editable });
  const db = await getDb();
  const size = bytes.length;
  const workspace = ctx.isWorkspace;
  const persist = () =>
    workspace
      ? addWorkspaceOutput(
          ctx.workspaceId!,
          ctx.sessionId!,
          ctx.actualThreadId ?? null,
          filename,
          filepath,
          'pptx',
          size,
          config,
        )
      : addThreadOutput(thread, null, filename, filepath, 'pptx', size, config, null,revision?.bind);
  // A lost acknowledgement can follow a committed transaction. Never insert again.
  let failure:unknown;
  const receipt = await persist().catch(e => {failure=e;return undefined});
  const fields = ['id', 'file_type', 'filename', 'filepath', 'file_size', 'generation_config'] as const;
  const rows = workspace
    ? await db
        .selectFrom('workspace_outputs')
        .select(fields)
        .where('workspace_id', '=', ctx.workspaceId!)
        .where('session_id', '=', ctx.sessionId!)
        .where('filepath', '=', filepath)
        .limit(2)
        .execute()
    : await db
        .selectFrom('thread_outputs')
        .select(fields)
        .where('thread_id', '=', thread)
        .where('filepath', '=', filepath)
        .limit(2)
        .execute();
  const row = rows[0];
  if(!row && failure instanceof RevisionProblem)throw failure;
  if(revision?.retained&&row){
    const saved=await db.selectFrom('presentation_revisions').select(['id','digest'])
      .where('operation','=',requestId).where('output_id','=',row.id).executeTakeFirst();
    if(!saved||saved.id!==revision.id||saved.digest!==review?.digest)throw Error('Revision registration incomplete');
  }
  if (
    rows.length !== 1 ||
    !row ||
    !Number.isSafeInteger(Number(row.id)) ||
    Number(row.id) < 1 ||
    (receipt && receipt.id !== row.id) ||
    row.filename !== filename ||
    row.file_type !== 'pptx' ||
    Number(row.file_size) !== size ||
    row.generation_config !== config ||
    !(await readFile(filepath)).equals(bytes)
  )
    throw Error('Unverified presentation receipt');
  return Number(row.id);
}

export type Stage = 'plan' | 'render' | 'write' | 'register';
export function exportFailure(error: unknown, stage: Stage, requestId: string, hasImages: boolean) {
  if (error instanceof SlideProblem && (stage === 'plan' || stage === 'render')) {
    return {
      success: false, requestId, stage: error.phase, errorCode: error.code,
      slide: error.slide, affected: error.affected, object: error.field,
      retryable: !hasImages, error: error.message,
    };
  }
  const message = error instanceof Error ? error.message : '';
  if (stage === 'render' && /^(?:Unsafe hold mapping|Unsupported material affects protected content|Cannot isolate unsupported material|Invalid evidence hold)/.test(message)) {
    return {
      success: false, stage: 'review', requestId, errorCode: 'EVIDENCE_HOLD_FAILED', retryable: false,
      error: 'A disputed claim could not be isolated without changing other pages. No file was released.',
    };
  }
  const slide = Number(message.match(/\bslide (\d+)\b/i)?.[1]) || undefined;
  const crowded =
    /overlapping text|intersects text|beyond its shape|outside the canvas|clipped content|crosses the page|needs more room|pagination exceeds|wider layout|widen column|break long words|no clear route/i.test(
      message,
    );
  const invalid =
    /^((Slide \d+ · )?(Missing |Invalid |Incomplete |Chart series|Table cells|Provide a complete|Diagram data|Unsupported slide)|Remove private preview)/i.test(
      message,
    );
  const object = /intersects text/.test(message)
    ? 'line or connector'
    : message.match(/needs more room for ([\w -]{1,32})\./)?.[1] ||
      (/\b(?:tables?|columns?)\b/i.test(message) ? 'table' : /chart/i.test(message) ? 'chart' : 'slide');
  const errorCode =
    stage === 'register'
      ? 'WRITE_UNCONFIRMED'
      : stage === 'write'
        ? 'WRITE_FAILED'
        : crowded
          ? 'SLIDE_LAYOUT'
          : invalid
            ? 'INVALID_INPUT'
            : stage === 'render'
              ? 'RENDER_FAILED'
              : 'PLAN_FAILED';
  const retryable = !hasImages && ['SLIDE_LAYOUT', 'INVALID_INPUT'].includes(errorCode);
  const count = message.match(/(?:slide limit of |at least )(\d+) (?:pages|slides)/);
  const reason = count && retryable
    ? /at least/.test(message)
      ? 'Supply at least ' + count[1] + ' slides after pagination.'
      : 'Use at most ' + count[1] + ' slides after pagination. Combine metrics or shorten the roadmap.'
    : {
        WRITE_UNCONFIRMED:
          'Could not confirm the saved presentation. Check existing attachments before another export.',
        WRITE_FAILED:
          'Could not save the presentation. Check storage and permissions before exporting again.',
        SLIDE_LAYOUT: 'Shorten the ' + object + ' or split the content within the slide limit.',
        INVALID_INPUT: 'Check the ' + object + ' fields, values and navigation targets.',
        RENDER_FAILED: 'Rendering failed. Check the layout and renderer availability.',
        PLAN_FAILED: 'Check the presentation data and tool settings.',
      }[errorCode];
  return {
    success: false,
    stage,
    requestId,
    errorCode,
    slide,
    object,
    retryable,
    error: (slide ? 'Slide ' + slide + '. ' : '') + reason,
  };
}

// A retry may arrive after a successful registration but before the chat
// acknowledgement. Match the scoped, server-generated operation ID only.
// Use the same operation key for generation and chat recovery. Never recover
// the latest file in the thread, which might belong to a different request.
export function messageOperation(context: RequestContext, thread: string, slot: string | number) {
  if (!context.messageId || !(context.userId || context.browserUserId)) return;
  const key = fingerprint([context.organizationId, context.userId ?? context.browserUserId, thread, context.messageId, slot]);
  return [key.slice(0,8), key.slice(8,12), '4'+key.slice(13,16), 'a'+key.slice(17,20), key.slice(20,32)].join('-');
}

export async function savedPresentation(thread: string, requestId?: string) {
  if (!requestId) return;
  const saved = await existingDeck({exists:true,isWorkspace:false}, thread, requestId);
  if (!saved) return;
  const {document:doc, review} = JSON.parse(saved);
  const {presentationCheck, deckSummary} = await import('./turn');
  const check = presentationCheck(review,doc);
  const document: import('@/types').GeneratedDocumentInfo = {
    ...doc, id:String(doc.id), fileSizeFormatted:Math.ceil(doc.fileSize/1024)+' KB', presentationCheck:check,
  };
  return {document, content:deckSummary({document:doc,review})};
}

export async function existingDeck(ctx:Context,thread:string,requestId:string){
  const db=await getDb();
  const fields=['id','filename','filepath','file_size','generation_config','expires_at'] as const;
  const pattern='{"requestId":"'+requestId+'",%';
  const rows=ctx.isWorkspace?await db.selectFrom('workspace_outputs').select(fields)
    .where('workspace_id','=',ctx.workspaceId!).where('session_id','=',ctx.sessionId!)
    .where('file_type','=','pptx').where('generation_config','like',pattern).limit(2).execute():
    await db.selectFrom('thread_outputs').select(fields).where('thread_id','=',thread)
      .where('file_type','=','pptx').where('generation_config','like',pattern).limit(2).execute();
  if(!rows.length)return;
  const row=rows[0];
  if(rows.length!==1||!row.generation_config||row.expires_at&&Date.parse(row.expires_at)<=Date.now())
    throw Error('Unable to verify a previously registered file');
  const {review,requestId:stored,revisionAvailable}=JSON.parse(row.generation_config);
  const bytes=await readFile(row.filepath);
  if(stored!==requestId||bytes.length!==Number(row.file_size)||review?.receipt?.digest!==fingerprint(bytes)||review.digest!==review.receipt.digest)
    throw Error('Saved file does not match its receipt');
  return JSON.stringify({success:true,requestId,review,document:{id:Number(row.id),filename:row.filename,
    fileSize:bytes.length,expiresAt:row.expires_at,slideCount:review.pages,revisionAvailable,digest:review.digest,fileType:'pptx',
    downloadUrl:(ctx.isWorkspace?'/api/workspace-documents/':'/api/documents/')+row.id+'/download'}});
}
