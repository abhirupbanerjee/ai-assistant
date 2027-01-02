import { strict as assert } from 'node:assert';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OfflineBanner } from '../components/pwa/OfflineBanner';
import InlineBanner from '../components/ui/OfflineBanner';
import { getOnlineStatus, subscribeToOnlineStatus } from './useOnlineStatus';

test('the server does not render an offline warning before the browser connects', () => {
  // Node 24 has a navigator, but no network status for the requesting browser.
  for (const Banner of [OfflineBanner, InlineBanner]) {
    assert.equal(renderToStaticMarkup(createElement(Banner)), '');
  }
});

test('browser subscriptions recheck connectivity on resume and detach independently', (t) => {
  const browser = Object.assign(new EventTarget(), {
    navigator: { onLine: undefined as boolean | undefined },
    document: new EventTarget(),
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });

  assert.equal(getOnlineStatus(), true, 'unknown connectivity is not offline');
  const statuses: boolean[] = [];
  const stop = subscribeToOnlineStatus(() => statuses.push(getOnlineStatus()));
  const second = t.mock.fn();
  const stopSecond = subscribeToOnlineStatus(second);
  browser.navigator.onLine = false;
  browser.dispatchEvent(new Event('offline'));
  stopSecond();

  // The device reconnected while suspended, without emitting an online event.
  browser.navigator.onLine = true;
  browser.document.dispatchEvent(new Event('visibilitychange'));
  browser.dispatchEvent(new Event('pageshow'));
  browser.dispatchEvent(new Event('focus'));
  browser.dispatchEvent(new Event('online'));
  assert.deepEqual(statuses, [false, true, true, true, true]);
  assert.equal(second.mock.callCount(), 1);

  stop();
  browser.dispatchEvent(new Event('offline'));
  browser.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(statuses.length, 5);
});
