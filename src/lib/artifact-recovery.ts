import {stat} from 'node:fs/promises';
import {getThreadOutputById} from './db/compat/threads';
import type {Step} from './docgen/html/recovery';

export async function outputDigest(path:string) {
  const hash = (await import('node:crypto')).createHash('sha256');
  for await (const chunk of (await import('node:fs')).createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

// Registration commits before the generator can return its full receipt.
// Reconstruct the same private download in that narrow crash window.
export async function restoreFile(threadId:string, step:Step) {
  const file = await getThreadOutputById(step.output!);
  if (!file || file.thread_id !== threadId || file.message_id ||
      (file.expires_at && Date.parse(file.expires_at)<=Date.now()) ||
      (await stat(file.filepath)).size !== Number(file.file_size) ||
      (step.digest && await outputDigest(file.filepath) !== step.digest))
    throw Error('The saved output is unavailable.');
  if (step.result) return step.result;
  const {id,filename,file_type:fileType,file_size:fileSize,expires_at:expiresAt} = file;
  const meta = JSON.parse(file.generation_config || '{}');
  const downloadUrl = '/api/documents/'+id+'/download';
  const review = meta.review;
  const receipt = {success:true,review,digest:review?.digest};
  if (fileType === 'image') return JSON.stringify({...receipt,
    imageHint:{id:String(id),url:downloadUrl,expiresAt,width:meta.width,height:meta.height,
      alt:review?.passed?'Generated image':'Draft image',
      thumbnailUrl:meta.thumbnailFilename ? downloadUrl+'?thumbnail=true' : undefined},
    metadata:{provider:meta.provider,model:meta.model,view:meta.view,diagnostics:{...meta.diagnostics,format:meta.format}}});
  if (fileType === 'mp3' || fileType === 'wav') return JSON.stringify({success:true,
    podcastHint:{id:String(id),filename,format:fileType,duration:meta.duration,expiresAt,
      downloadUrl,streamUrl:downloadUrl}});
  return JSON.stringify({...receipt,requestId:meta.requestId,
    document:{id,filename,fileType,fileSize:Number(fileSize),expiresAt,downloadUrl,digest:review?.digest}});
}
