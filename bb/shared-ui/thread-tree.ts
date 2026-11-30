export type PickerThread = {
  id: string;
  displayTitle: string;
  projectId: string;
  parentThreadId?: string | null;
  isHidden?: boolean;
  isArchived?: boolean;
  updatedAt: number;
  environment?: { id: string | null; name?: string | null } | null;
};
export type PickerProject = { id: string; name: string };

type ThreadNode = {
  thread: PickerThread;
  children: ThreadNode[];
};

export type ThreadTree = {
  projectNames: ReadonlyMap<string, string>;
  rootsByProject: ReadonlyMap<string, readonly ThreadNode[]>;
};

export type ThreadRow = {
  thread: PickerThread;
  rootProjectId: string;
  rootProjectName: string;
  otherProjectName?: string;
  depth: number;
  hasChildren: boolean;
};

export function buildThreadTree(
  threads: readonly PickerThread[],
  projects: readonly PickerProject[],
): ThreadTree {
  const projectNames = new Map(projects.map(project => [project.id, project.name]));
  const nodes = new Map<string, ThreadNode>();
  const rootsByProject = new Map<string, ThreadNode[]>();

  const visible = threads
    .filter(thread => !thread.isHidden && !thread.isArchived)
    .sort((left, right) => right.updatedAt - left.updatedAt);
  for (const thread of visible) nodes.set(thread.id, { thread, children: [] });

  for (const node of nodes.values()) {
    const { parentThreadId, projectId } = node.thread;
    const parent = parentThreadId ? nodes.get(parentThreadId) : undefined;
    if (parent && parent !== node) {
      parent.children.push(node);
      continue;
    }

    const roots = rootsByProject.get(projectId);
    if (roots) roots.push(node);
    else rootsByProject.set(projectId, [node]);
  }

  return { projectNames, rootsByProject };
}

export function getThreadRowsFromTree(
  tree: ThreadTree,
  { sourceId, search, expanded, rootLimit, eligible }: {
    sourceId?: string;
    eligible?: (thread: PickerThread) => boolean;
    search: string;
    expanded: ReadonlySet<string>;
    rootLimit: number;
  },
): { rows: ThreadRow[]; hasMore: boolean } {
  const { projectNames, rootsByProject } = tree;

  function projectName(projectId: string) {
    return projectNames.get(projectId) ?? "Проект";
  }

  function matchingTree(node: ThreadNode): ThreadNode | null {
    const children = node.children
      .map(matchingTree)
      .filter(child => child !== null);
    const matches = node.thread.id !== sourceId && (eligible?.(node.thread) ?? true) &&
      (node.thread.displayTitle + " " + projectName(node.thread.projectId)).toLowerCase().includes(search);
    return matches || children.length > 0 ? { thread: node.thread, children } : null;
  }

  const rows: ThreadRow[] = [];
  function visit(node: ThreadNode, rootProjectId: string, depth: number) {
    const hasChildren = node.children.length > 0;
    const { thread } = node;
    rows.push({
      thread,
      rootProjectId,
      rootProjectName: projectName(rootProjectId),
      otherProjectName: thread.projectId === rootProjectId ? undefined : projectName(thread.projectId),
      depth,
      hasChildren,
    });
    if (search || expanded.has(node.thread.id)) {
      for (const child of node.children) visit(child, rootProjectId, depth + 1);
    }
  }

  let shownRoots = 0;
  for (const [projectId, roots] of rootsByProject) {
    for (const root of roots) {
      const matched = matchingTree(root);
      if (!matched) continue;
      if (shownRoots === rootLimit) return { rows, hasMore: true };
      shownRoots += 1;
      visit(matched, projectId, 0);
    }
  }
  return { rows, hasMore: false };
}

export function threadIdentity(thread: PickerThread) {
  return [thread.environment?.name, thread.id].filter(Boolean).join(" · ");
}
