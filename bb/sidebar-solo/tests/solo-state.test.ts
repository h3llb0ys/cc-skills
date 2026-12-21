import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSidebarThreadIndex,
  canReplaceSolo,
  visibleSoloThreads,
  computeRestoredHiddenGroups,
  computeSoloHiddenGroups,
  decodeStoredState,
  emptyStoredState,
  groupKeySchema,
  resolveBaselineHiddenGroups,
  resolveKeepGroupsForThreads,
  type SidebarThreadLike,
} from '../lib/solo-state';

const sampleThreads: SidebarThreadLike[] = [
  { id: 't1', displayTitle: 'Auth event', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false },
  { id: 't2', displayTitle: 'Child of t1', projectId: 'p1', sectionId: null, parentThreadId: 't1', isPinned: false, isHidden: false, isArchived: false },
  { id: 't3', displayTitle: 'Payments', projectId: 'p2', sectionId: 's2', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false },
  { id: 't_pin', displayTitle: 'Pinned', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: true, isHidden: false, isArchived: false },
  { id: 't_pin_child', displayTitle: 'Child of pinned', projectId: 'p1', sectionId: 's1', parentThreadId: 't_pin', isPinned: false, isHidden: false, isArchived: false },
  { id: 't_arch', displayTitle: 'Archived', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: true },
];

test('buildSidebarThreadIndex groups visible non-pinned threads and excludes pinned subtrees', () => {
  const index = buildSidebarThreadIndex(sampleThreads, 'chronological');
  assert.equal(index.totalThreads, 3);
  assert.deepEqual(index.byGroup.get('section:s1')?.map(t => t.id), ['t1', 't2']);
  assert.deepEqual(index.byGroup.get('section:s2')?.map(t => t.id), ['t3']);
  assert.equal(index.groupOfThread.has('t_pin'), false);
  assert.equal(index.groupOfThread.has('t_pin_child'), false);
  assert.equal(index.groupOfThread.has('t_arch'), false);
});

test('buildSidebarThreadIndex maps personal project threads to threads key in project mode', () => {
  const index = buildSidebarThreadIndex(sampleThreads, 'project', new Set(['p2']));
  assert.equal(index.groupOfThread.get('t1'), 'project:p1');
  assert.equal(index.groupOfThread.get('t3'), 'threads');
});

test('resolveKeepGroupsForThreads collects unique group keys for chosen threads', () => {
  const index = buildSidebarThreadIndex(sampleThreads, 'chronological');
  assert.deepEqual(resolveKeepGroupsForThreads(['t1', 't2', 't3'], index), ['section:s1', 'section:s2']);
  assert.deepEqual(resolveKeepGroupsForThreads(['t3'], index), ['section:s2']);
});

test('computeSoloHiddenGroups hides non-selected mode groups and keeps other-mode baseline hidden', () => {
  const modeGroups = ['section:a', 'section:b', 'section:c', 'threads'];
  const baseline = ['project:legacy', 'section:a'];
  const result = computeSoloHiddenGroups(modeGroups, ['section:a'], baseline);
  assert.deepEqual(result, ['project:legacy', 'section:b', 'section:c', 'threads']);
});

test('resolveBaselineHiddenGroups preserves saved snapshot even when active is false after partial failure', () => {
  const stored = {
    ...emptyStoredState,
    active: false,
    soloThreads: [],
    savedHiddenGroups: ['section:archived'],
    lastSoloThreads: [],
  };
  assert.deepEqual(resolveBaselineHiddenGroups(stored, ['section:archived', 'section:b']), ['section:archived']);
});

test('computeRestoredHiddenGroups restores saved snapshot on stop', () => {
  const restored = computeRestoredHiddenGroups(
    { ...emptyStoredState, active: true, soloThreads: ['t1'], savedHiddenGroups: ['project:p1'], lastSoloThreads: ['t1'] },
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

test('tree focus follows new descendants, never siblings or loops', async () => {
  const { withDescendants } = await import('../lib/solo-state');
  const parents = new Map([['root','parent'],['sibling','parent'],['child','root']]);
  assert.deepEqual(withDescendants(['root'],parents),['root','child']);
  parents.set('new','child');
  parents.set('root','new');
  assert.deepEqual(withDescendants(['root','child'],parents),['root','child','new']);
});

test('task focus survives reopening and keeps the previous manual selection', () => {
  const snapshot = {
    ...emptyStoredState,
    active: true,
    treeOwner: 'scope/project/DEV-1',
    soloThreads: ['thr_root'],
    lastSoloThreads: ['thr_manual'],
    savedHiddenGroups: ['section:archive'],
  };
  assert.deepEqual(decodeStoredState(snapshot), snapshot);
});

test('collectActiveThreadIds marks running, pending, activity, unread (optional) threads and their ancestors', async () => {
  const { collectActiveThreadIds } = await import('../lib/solo-state');
  const threads: SidebarThreadLike[] = [
    { id: 'p', displayTitle: 'Parent', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'idle' },
    { id: 'c', displayTitle: 'Child', projectId: 'p1', sectionId: 's1', parentThreadId: 'p', isPinned: false, isHidden: false, isArchived: false, status: 'active' },
    { id: 'pend', displayTitle: 'Pending', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'idle', hasPendingInteraction: true },
    { id: 'bg', displayTitle: 'Bg', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'idle', activity: { workflows: 0, backgroundAgents: 1, backgroundCommands: 0 } },
    { id: 'prov', displayTitle: 'Prov', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'idle', runtimeStatus: 'provisioning' },
    { id: 'u', displayTitle: 'Unread', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'idle', isUnread: true },
    { id: 'i', displayTitle: 'Idle', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'idle' },
  ];
  assert.deepEqual([...collectActiveThreadIds(threads, true)].sort(), ['bg', 'c', 'p', 'pend', 'prov', 'u']);
  assert.deepEqual([...collectActiveThreadIds(threads, false)].sort(), ['bg', 'c', 'p', 'pend', 'prov']);
});

test('collectActiveThreadIds highlights descendants of active threads only when includeSubthreads is true', async () => {
  const { collectActiveThreadIds } = await import('../lib/solo-state');
  const threads: SidebarThreadLike[] = [
    { id: 'root', displayTitle: 'Active Root', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'active' },
    { id: 'child', displayTitle: 'Idle Child', projectId: 'p1', sectionId: 's1', parentThreadId: 'root', isPinned: false, isHidden: false, isArchived: false, status: 'idle' },
    { id: 'grand', displayTitle: 'Idle Grandchild', projectId: 'p1', sectionId: 's1', parentThreadId: 'child', isPinned: false, isHidden: false, isArchived: false, status: 'idle' },
    { id: 'p2', displayTitle: 'Idle Parent', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'idle' },
    { id: 'c1', displayTitle: 'Active Child', projectId: 'p1', sectionId: 's1', parentThreadId: 'p2', isPinned: false, isHidden: false, isArchived: false, status: 'active' },
    { id: 'c2', displayTitle: 'Idle Sibling', projectId: 'p1', sectionId: 's1', parentThreadId: 'p2', isPinned: false, isHidden: false, isArchived: false, status: 'idle' },
  ];
  assert.deepEqual([...collectActiveThreadIds(threads, false, true)].sort(), ['c1', 'child', 'grand', 'p2', 'root']);
  assert.deepEqual([...collectActiveThreadIds(threads, false, false)].sort(), ['c1', 'p2', 'root']);
});

test('decodeStoredState falls back invalid activeThreadColor to null without losing Solo snapshot', () => {
  const decoded = decodeStoredState({
    active: true,
    soloThreads: ['t1'],
    savedHiddenGroups: ['section:archive'],
    lastSoloThreads: ['t1'],
    dimInactive: true,
    activeThreadColor: 'not-a-color',
    dimIncludeUnread: false,
  });
  assert.equal(decoded.active, true);
  assert.deepEqual(decoded.savedHiddenGroups, ['section:archive']);
  assert.equal(decoded.activeThreadColor, null);
  assert.equal(decoded.dimInactive, true);
  assert.equal(decoded.dimIncludeUnread, false);
});

test('collectCompletedRootIds matches done/completed Jira OR merged GitLab MR', async () => {
  const { collectCompletedRootIds } = await import('../lib/solo-state');
  const jira = {
    t_jira_done: [{ workflowStatus: { category: 'done' } }],
    t_jira_completed: [{ workflowStatus: { category: 'completed' } }],
    t_jira_mixed: [{ workflowStatus: { category: 'done' } }, { workflowStatus: { category: 'indeterminate' } }],
    t_or_mr: [{ workflowStatus: { category: 'indeterminate' } }],
  };
  const mr = {
    t_mr_merged: { links: [{ state: 'merged' }] },
    t_mr_mixed: { links: [{ state: 'merged' }, { state: 'opened' }] },
    t_or_mr: { links: [{ state: 'merged' }] },
  };
  const ids = ['t_jira_done', 't_jira_completed', 't_jira_mixed', 't_mr_merged', 't_mr_mixed', 't_or_mr', 't_plain'];
  assert.deepEqual(
    collectCompletedRootIds(ids, jira, mr).sort(),
    ['t_jira_completed', 't_jira_done', 't_mr_merged', 't_or_mr'],
  );
});

test('isJiraTaskCompleted rejects partial cache when expectedCount exceeds resolved issues', async () => {
  const { isJiraTaskCompleted } = await import('../lib/solo-state');
  assert.equal(isJiraTaskCompleted([{ workflowStatus: { category: 'done' } }], 2), false);
  assert.equal(isJiraTaskCompleted([{ workflowStatus: { category: 'done' } }], 1), true);
  assert.equal(isJiraTaskCompleted([], 0), false);
});

test('excluding hidden completed child prevents idle parent from staying active in Dim mode', async () => {
  const { collectActiveThreadIds } = await import('../lib/solo-state');
  const threads: SidebarThreadLike[] = [
    { id: 'parent', displayTitle: 'Idle Parent', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, status: 'idle' },
    { id: 'child', displayTitle: 'Unread Merged Child', projectId: 'p1', sectionId: 's1', parentThreadId: 'parent', isPinned: false, isHidden: false, isArchived: false, status: 'idle', isUnread: true },
  ];
  const hiddenCompleted = new Set(['child']);
  const visible = threads.filter(t => !hiddenCompleted.has(t.id));
  assert.deepEqual([...collectActiveThreadIds(visible, true, true)], []);
});

test('task focus counts children and only switches with a matching owner in the same scope', () => {
  const index = buildSidebarThreadIndex(sampleThreads, 'chronological');
  const state = { ...emptyStoredState, active: true, soloThreads: ['t1'], treeOwner: 'scope/project/A' };
  assert.deepEqual(visibleSoloThreads(state, index), ['t1', 't2']);
  assert.deepEqual(visibleSoloThreads({ ...state, treeOwner: null }, index), ['t1']);
  assert.equal(canReplaceSolo(state), false);
  assert.equal(canReplaceSolo(state, 'scope/project/B', 'scope/project/C'), false);
  assert.equal(canReplaceSolo(state, 'other/project/B', state.treeOwner), false);
  assert.equal(canReplaceSolo(state, 'scope/project/B', state.treeOwner), true);
  assert.equal(canReplaceSolo({ ...state, treeOwner: null }, state.treeOwner), false);
});
