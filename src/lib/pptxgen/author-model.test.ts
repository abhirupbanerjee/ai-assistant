import test from 'node:test';
import assert from 'node:assert/strict';
import { dedicatedPresentation, presentationAuthorForTurn } from './author-model';
import type { Message } from '@/types';

test('route only dedicated PowerPoint requests and retries, leaving research and mixed requests alone', () => {
  for (const request of [
    'Yes prepare a short executive presentation',
    'Update slide with country and oecd best practices. Add a open source solution architecture view',
    'Do a comprehensive research and prepare a revised presentation to be used for our proposal.',
    'Create an editable solution architecture.',
    'Generate PowerPoint slides',
  ]) assert.ok(dedicatedPresentation(request, []), request);
  for (const request of [
    'Research countries for our presentation',
    'How to create slides?',
    'How to create a solution architecture?',
    'Do not create a solution architecture.',
    'Review this solution design.',
    'Prepare a slide deck outline only',
    'No tools. Create a slide deck.',
    'Generate a PDF and PowerPoint presentation',
    'Create a slide deck and Excel workbook',
    'Create two files, PowerPoint and Word',
    'Create a spreadsheet',
    'Try again',
  ]) assert.equal(dedicatedPresentation(request, []), false, request);
  const history = [
    { role: 'user', content: 'Generate slides' },
    { role: 'assistant', content: 'PowerPoint export failed.' },
  ] as Message[];
  assert.ok(dedicatedPresentation('Try again', history));
});

test('explicit chat selection keeps authorship for new decks and revisions', async () => {
  for (const message of ['Generate PowerPoint slides', 'Revise the PowerPoint']) {
    assert.ok(dedicatedPresentation(message, []));
    assert.equal(await presentationAuthorForTurn(message, [], [], true), undefined);
  }
});
