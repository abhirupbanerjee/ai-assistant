// One-off Compose service. No HTTP listener, application records or remote navigation.
import { BrowserSessionManager } from './playwright';
import { browserFailure } from './readiness';
import { setLogLevel } from './logger';

async function preflight() {
  setLogLevel('error');
  if (process.getuid?.() === 0) return { ready: false, reason: 'root_not_allowed' };
  const manager = new BrowserSessionManager(30_000);
  const id = 'preflight';
  try {
    const result = await manager.checkReadiness();
    if (!result.ready) return result;
    await manager.createSession(id, []);
    const observation = await manager.observe(id, true);
    if (observation.state !== 'observing' || !observation.screenshotDataUrl?.startsWith('data:image/jpeg;base64,')) {
      return { ready: false, reason: 'observation_failed' };
    }
    await manager.terminate(id);
    return { ready: !manager.hasSession(id), screenshot: true };
  } finally {
    await manager.stop();
  }
}

preflight().then(result => {
  console.log(JSON.stringify(result));
  if (!result.ready) process.exitCode = 1;
}).catch(error => {
  console.error(JSON.stringify({ ready: false, reason: browserFailure(error) }));
  process.exitCode = 1;
});
