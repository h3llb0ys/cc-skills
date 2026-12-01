import assert from 'node:assert/strict';
import { test } from 'node:test';
import { menuChoices } from '../settings.ts';

test('the menu stays hidden until settings are available', () => {
  assert.deepEqual(menuChoices(undefined), []);
});

test('the default menu contains only Cursor, Finder and Ghostty', () => {
  assert.deepEqual(menuChoices({}), [
    { id: 'cursor', label: 'Cursor' },
    { id: 'finder', label: 'Finder' },
    { id: 'ghostty', label: 'Ghostty' },
  ]);
});

test('each menu slot takes its own setting and can be hidden', () => {
  assert.deepEqual(menuChoices({ editor: 'goland', finder: 'hidden', terminal: 'iterm2' }), [
    { id: 'goland', label: 'GoLand' },
    { id: 'iterm2', label: 'iTerm2' },
  ]);
  assert.deepEqual(menuChoices({ editor: 'hidden', finder: 'hidden', terminal: 'hidden' }), []);
});

test('unsupported saved choices fall back to their slot defaults', () => {
  assert.deepEqual(menuChoices({ editor: 'finder', terminal: 'arbitrary-app' }), menuChoices({}));
});
