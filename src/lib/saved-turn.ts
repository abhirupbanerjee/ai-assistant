// Match the persisted turn by id. A later message, reused prompt, partial local
// reply or active request is never evidence that this export finished.
export function savedTurn<T extends {role:string;id:string}>(messages:T[],id:string) {
  if (!id || id.startsWith('user-') || !Array.isArray(messages)) return;
  const user=messages.at(-2), answer=messages.at(-1);
  if (user?.role==='user' && user.id===id && answer?.role==='assistant' && answer.id)
    return answer;
}
