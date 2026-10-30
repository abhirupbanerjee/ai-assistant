import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import type { useThreadSources } from '../../hooks/useThreadSources';

type Controls = ReturnType<typeof useThreadSources>;
type Props = { controls: Controls; disabled: boolean; categoryId: number | null };
const filename = resolve('src/components/chat/SourcePolicyControls.tsx');
const localRequire = createRequire(filename);
const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const module = { exports: {} as { default: (props: Props) => ReactElement | null } };
new Function('require', 'module', 'exports', compiled)(
  (name: string) => name === './NotionDraftTaskPanel' ? { default: () => null } : localRequire(name), module, module.exports);

function buttons(node: ReactNode): ReactElement<{ onClick: () => void; disabled: boolean }>[] {
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  if (node.type === 'button') return [node as ReactElement<{ onClick: () => void; disabled: boolean }>];
  return Children.toArray(node.props.children).flatMap(buttons);
}

test('source-load failure visibly exposes a working retry even without capabilities; no Auto-switch affordance', () => {
  for (const mode of ['auto', 'selected'] as const) {
    let retries = 0;
    const controls = { loadError: 'Source settings could not be loaded', retry: async () => { retries++; }, busy: false,
      availability: null, selection: { policy: { mode } } } as unknown as Controls;
    const element = module.exports.default({ controls, disabled: false, categoryId: 2 });
    const html = renderToStaticMarkup(element);
    assert.match(html, /Retry source settings/);
    assert.doesNotMatch(html, /Explicitly switch to Auto/);
    assert.match(html, mode === 'selected' ? /no Auto fallback is allowed/ : /No source policy will be changed/);
    const actions = buttons(element);
    assert.equal(actions.length, 1);
    actions[0].props.onClick();
    assert.equal(retries, 1);
    const busy = module.exports.default({ controls: { ...controls, busy: true }, disabled: false, categoryId: 2 });
    assert.equal(buttons(busy)[0].props.disabled, true);
  }
});

test('Selected source controls explain named-model and separate write authorization requirements', () => {
  const controls = { loadError: null, error: null, busy: false, availability: { providers: [], bindings: [] },
    selection: { ready: true, policy: { mode: 'selected', sources: [] }, providerBindings: {} } } as unknown as Controls;
  const html = renderToStaticMarkup(module.exports.default({ controls, disabled: false, categoryId: 2 }));
  assert.match(html, /Auto model selection is not supported/);
  assert.match(html, /separately authorized Notion draft panel/);
});
