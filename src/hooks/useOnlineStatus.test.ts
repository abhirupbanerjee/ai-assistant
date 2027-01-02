import { strict as assert } from 'node:assert';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OfflineBanner } from '../components/pwa/OfflineBanner';
import InlineBanner from '../components/ui/OfflineBanner';

test('the server does not render an offline warning before the browser connects', () => {
  // Node 24 has a navigator, but no network status for the requesting browser.
  for (const Banner of [OfflineBanner, InlineBanner]) {
    assert.equal(renderToStaticMarkup(createElement(Banner)), '');
  }
});
