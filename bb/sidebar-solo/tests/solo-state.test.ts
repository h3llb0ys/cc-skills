import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRestoredHiddenGroups,
  computeSoloHiddenGroups,
  decodeStoredState,
  emptyStoredState,
  groupKeySchema,
  resolveBaselineHiddenGroups,
} from '../lib/solo-state';

test('computeSoloHiddenGroups hides non-selected mode groups and keeps other-mode baseline hidden', () => {
  const modeGroups = ['section:a', 'section:b', 'section:c', 'threads'];
  const baseline = ['project:legacy', 'section:a'];
  const result = computeSoloHiddenGroups(modeGroups, ['section:a'], baseline);

  assert.deepEqual(result, ['project:legacy', 'section:b', 'section:c', 'threads']);
});

test('resolveBaselineHiddenGroups preserves original snapshot when updating active solo', () => {
  const stored = {
    active: true,
    soloGroups: ['section:a'],
    savedHiddenGroups: ['section:archived'],
    lastSoloGroups: ['section:a'],
  };
  const baseline = resolveBaselineHiddenGroups(stored, ['section:archived', 'section:b', 'section:c']);
  assert.deepEqual(baseline, ['section:archived']);
});

test('resolveBaselineHiddenGroups captures current hiddenGroups when entering solo from inactive', () => {
  const baseline = resolveBaselineHiddenGroups(emptyStoredState, ['section:old', 'section:old']);
  assert.deepEqual(baseline, ['section:old']);
});

test('computeRestoredHiddenGroups restores saved snapshot on stop', () => {
  const restored = computeRestoredHiddenGroups(
    {
      active: true,
      soloGroups: ['section:a'],
      savedHiddenGroups: ['project:p1'],
      lastSoloGroups: ['section:a'],
    },
    ['project:p1', 'section:b', 'threads'],
  );
  assert.deepEqual(restored, ['project:p1']);
});

test('decodeStoredState falls back cleanly on invalid persisted payload', () => {
  assert.deepEqual(decodeStoredState({ active: 'yes' }), emptyStoredState);
  assert.deepEqual(decodeStoredState(null), emptyStoredState);
});

test('groupKeySchema rejects empty prefix ids and accepts valid keys', () => {
  assert.equal(groupKeySchema.safeParse('section:').success, false);
  assert.equal(groupKeySchema.safeParse('project:').success, false);
  assert.equal(groupKeySchema.safeParse('machine:').success, false);
  assert.equal(groupKeySchema.safeParse('unknown:1').success, false);
  assert.equal(groupKeySchema.safeParse('threads').success, true);
  assert.equal(groupKeySchema.safeParse('section:sec_1').success, true);
  assert.equal(groupKeySchema.safeParse('machine:no-machine').success, true);
});
