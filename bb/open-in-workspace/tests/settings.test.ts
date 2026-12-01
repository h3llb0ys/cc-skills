import assert from 'node:assert/strict';
import { test } from 'node:test';
import { menuChoices } from '../settings.ts';

test('the menu stays hidden until settings are available', () => {
  assert.deepEqual(menuChoices(undefined), []);
});

test('the default menu contains only the default editor, Finder and Ghostty', () => {
  assert.deepEqual(menuChoices({}), [
    { id: 'cursor', label: 'Редактор по умолчанию' },
    { id: 'finder', label: 'Finder' },
    { id: 'ghostty', label: 'Ghostty' },
  ]);
});

test('each menu slot takes its own setting and can be hidden', () => {
  assert.deepEqual(menuChoices({ editor: 'goland', finder: 'hidden', terminal: 'iterm2' }), [
    { id: 'goland', label: 'Редактор по умолчанию' },
    { id: 'iterm2', label: 'iTerm2' },
  ]);
  assert.deepEqual(menuChoices({ editor: 'hidden', finder: 'hidden', terminal: 'hidden' }), []);
});

test('unsupported saved choices fall back to their slot defaults', () => {
  assert.deepEqual(menuChoices({ editor: 'finder', terminal: 'arbitrary-app' }), menuChoices({}));
});
