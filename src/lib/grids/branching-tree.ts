/**
 * Client- & Node-safe Parent/Child Branching Tree builder for Project Grids.
 * Zero Prisma or Node-only imports so `"use client"` panels and unit tests share exact behavior.
 */

export interface BranchTreeGridInput {
  id: string;
  userPrompt: string;
  status: string;
  aspectRatio: string;
  parentGridId: string | null;
  branchedFromSlot: number | null;
  createdAt: string;
  childCount?: number;
  frames: Array<{ id: string; frameIndex: number; imageUrl: string; shotType: string }>;
}

export interface BranchTreeNode<T extends BranchTreeGridInput = BranchTreeGridInput> {
  grid: T;
  depth: number;
  parentId: string | null;
  onActivePath: boolean;
  children: BranchTreeNode<T>[];
}

export interface BranchTreeBuildResult<T extends BranchTreeGridInput = BranchTreeGridInput> {
  roots: BranchTreeNode<T>[];
  totalNodes: number;
  branchNodes: number;
  maxDepth: number;
}

export interface BranchTreeRow<T extends BranchTreeGridInput = BranchTreeGridInput> {
  node: BranchTreeNode<T>;
  hasChildren: boolean;
  isCollapsed: boolean;
}

function compareCreatedAtDesc(a: BranchTreeGridInput, b: BranchTreeGridInput): number {
  const timeA = Date.parse(a.createdAt);
  const timeB = Date.parse(b.createdAt);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeB - timeA;
  }
  return b.id.localeCompare(a.id);
}

function compareChildOrder(a: BranchTreeGridInput, b: BranchTreeGridInput): number {
  const slotA = a.branchedFromSlot ?? 99;
  const slotB = b.branchedFromSlot ?? 99;
  if (slotA !== slotB) return slotA - slotB;
  const timeA = Date.parse(a.createdAt);
  const timeB = Date.parse(b.createdAt);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  return a.id.localeCompare(b.id);
}

/**
 * Builds a deterministic forest from `parentGridId` links:
 * - Orphan grids whose `parentGridId` is missing from `grids` are promoted to root level.
 * - Self-links and multi-node cycles in `parentGridId` are broken safely.
 * - Roots are sorted newest-first; child branches are sorted by `branchedFromSlot` asc then `createdAt` asc.
 * - `onActivePath` is marked true on `activeGridId` and all of its ancestors up to the root.
 */
export function buildBranchingTree<T extends BranchTreeGridInput>(
  grids: readonly T[],
  activeGridId: string | null
): BranchTreeBuildResult<T> {
  const byId = new Map<string, T>();
  for (const grid of grids) {
    if (!byId.has(grid.id)) {
      byId.set(grid.id, grid);
    }
  }

  // Resolve initial parent links (promoting orphans and self-references to root)
  const effectiveParent = new Map<string, string | null>();
  for (const grid of byId.values()) {
    const parentId = grid.parentGridId;
    if (parentId && parentId !== grid.id && byId.has(parentId)) {
      effectiveParent.set(grid.id, parentId);
    } else {
      effectiveParent.set(grid.id, null);
    }
  }

  // Break any cycle deterministically so every connected component has a root
  const checked = new Set<string>();
  const orderedForCycleCheck = [...byId.values()].sort(compareCreatedAtDesc);
  for (const grid of orderedForCycleCheck) {
    if (checked.has(grid.id)) continue;
    const pathSet = new Set<string>();
    let current: string | null = grid.id;
    while (current !== null && !checked.has(current)) {
      pathSet.add(current);
      const next: string | null = effectiveParent.get(current) ?? null;
      if (next !== null && pathSet.has(next)) {
        // Break the cycle at `current`
        effectiveParent.set(current, null);
        break;
      }
      current = next;
    }
    for (const visitedId of pathSet) {
      checked.add(visitedId);
    }
  }

  // Compute active path (activeGridId + all ancestors)
  const activePathIds = new Set<string>();
  if (activeGridId && byId.has(activeGridId)) {
    let cursor: string | null = activeGridId;
    while (cursor !== null && !activePathIds.has(cursor)) {
      activePathIds.add(cursor);
      cursor = effectiveParent.get(cursor) ?? null;
    }
  }

  // Group children by parentId
  const childrenByParent = new Map<string | null, T[]>();
  for (const grid of byId.values()) {
    const parentId = effectiveParent.get(grid.id) ?? null;
    const list = childrenByParent.get(parentId);
    if (list) {
      list.push(grid);
    } else {
      childrenByParent.set(parentId, [grid]);
    }
  }

  let totalNodes = 0;
  let branchNodes = 0;
  let maxDepth = 0;

  const buildSubtree = (grid: T, depth: number, parentId: string | null): BranchTreeNode<T> => {
    totalNodes += 1;
    if (depth > 0) branchNodes += 1;
    if (depth > maxDepth) maxDepth = depth;

    const rawChildren = childrenByParent.get(grid.id) ?? [];
    const sortedChildren = [...rawChildren].sort(compareChildOrder);

    return {
      grid,
      depth,
      parentId,
      onActivePath: activePathIds.has(grid.id),
      children: sortedChildren.map((child) => buildSubtree(child, depth + 1, grid.id)),
    };
  };

  const rootGrids = [...(childrenByParent.get(null) ?? [])].sort(compareCreatedAtDesc);
  const roots = rootGrids.map((root) => buildSubtree(root, 0, null));

  return {
    roots,
    totalNodes,
    branchNodes,
    maxDepth,
  };
}

/**
 * Flattens a forest into ordered visible rows while omitting descendants of collapsed nodes.
 */
export function flattenBranchTree<T extends BranchTreeGridInput>(
  roots: readonly BranchTreeNode<T>[],
  collapsedIds: ReadonlySet<string>
): BranchTreeRow<T>[] {
  const rows: BranchTreeRow<T>[] = [];

  const visit = (node: BranchTreeNode<T>) => {
    const hasChildren = node.children.length > 0;
    const isCollapsed = hasChildren && collapsedIds.has(node.grid.id);
    rows.push({ node, hasChildren, isCollapsed });
    if (!isCollapsed) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };

  for (const root of roots) {
    visit(root);
  }

  return rows;
}
