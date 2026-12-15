export function runner() {
  const key=process.env.DEV_SANDBOX_SECRET;
  if (!key || key.length<32 || !process.env.DEV_SANDBOX_URL) return null;
  try {
    const url=new URL(process.env.DEV_SANDBOX_URL);
    const app=process.env.NEXTAUTH_URL ? new URL(process.env.NEXTAUTH_URL) : null;
    if (url.protocol!=='https:' || url.username || url.password || url.pathname!=='/' || url.hash || url.search ||
        url.hostname===app?.hostname || /^(localhost|127\.|0\.|\[::1\]|app$)/i.test(url.hostname)) return null;
    return {key,origin:url.origin};
  } catch {return null;}
}

