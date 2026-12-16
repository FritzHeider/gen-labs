import { describe, it, expect } from "vitest";
import {
  buildBranchingTree,
  flattenBranchTree,
  type BranchTreeGridInput,
} from "@/lib/grids/branching-tree";

function makeGrid(overrides: Partial<BranchTreeGridInput> & { id: string }): BranchTreeGridInput {
  return {
    userPrompt: `Grid ${overrides.id}`,
    status: "completed",
    aspectRatio: "16:9",
    parentGridId: null,
    branchedFromSlot: null,
    createdAt: "2026-12-16T00:00:00.000Z",
    frames: [],
    ...overrides,
  };
}

describe("buildBranchingTree & flattenBranchTree", () => {
  it("builds multi-generation hierarchy, sorts roots newest-first and children by branchedFromSlot", () => {
    const grids = [
      makeGrid({ id: "root-old", createdAt: "2026-12-16T00:00:00.000Z" }),
      makeGrid({ id: "root-new", createdAt: "2026-12-16T02:00:00.000Z" }),
      makeGrid({
        id: "child-slot-5",
        parentGridId: "root-old",
        branchedFromSlot: 5,
        createdAt: "2026-12-16T00:10:00.000Z",
      }),
      makeGrid({
        id: "child-slot-2",
        parentGridId: "root-old",
        branchedFromSlot: 2,
        createdAt: "2026-12-16T00:20:00.000Z",
      }),
      makeGrid({
        id: "grandchild-slot-1",
        parentGridId: "child-slot-2",
        branchedFromSlot: 1,
        createdAt: "2026-12-16T00:30:00.000Z",
      }),
    ];

    const result = buildBranchingTree(grids, "grandchild-slot-1");

    expect(result.totalNodes).toBe(5);
    expect(result.branchNodes).toBe(3);
    expect(result.maxDepth).toBe(2);

    // Roots sorted newest-first
    expect(result.roots.map((r) => r.grid.id)).toEqual(["root-new", "root-old"]);
    expect(result.roots[0].onActivePath).toBe(false);
    expect(result.roots[1].onActivePath).toBe(true);

    // Children sorted by branchedFromSlot ascending (2 before 5)
    const oldRoot = result.roots[1];
    expect(oldRoot.children.map((c) => c.grid.id)).toEqual(["child-slot-2", "child-slot-5"]);
    expect(oldRoot.children[0].depth).toBe(1);
    expect(oldRoot.children[0].onActivePath).toBe(true);
    expect(oldRoot.children[1].onActivePath).toBe(false);

    // Grandchild
    expect(oldRoot.children[0].children.map((g) => g.grid.id)).toEqual(["grandchild-slot-1"]);
    expect(oldRoot.children[0].children[0].depth).toBe(2);
    expect(oldRoot.children[0].children[0].onActivePath).toBe(true);
  });

  it("promotes orphan grids whose parent is missing to root level", () => {
    const grids = [
      makeGrid({
        id: "orphan-child",
        parentGridId: "deleted-parent",
        branchedFromSlot: 4,
        createdAt: "2026-12-16T01:00:00.000Z",
      }),
      makeGrid({
        id: "orphan-grandchild",
        parentGridId: "orphan-child",
        branchedFromSlot: 9,
        createdAt: "2026-12-16T01:05:00.000Z",
      }),
    ];

    const result = buildBranchingTree(grids, "orphan-grandchild");
    expect(result.roots).toHaveLength(1);
    expect(result.roots[0].grid.id).toBe("orphan-child");
    expect(result.roots[0].depth).toBe(0);
    expect(result.roots[0].parentId).toBeNull();
    expect(result.roots[0].children[0].grid.id).toBe("orphan-grandchild");
    expect(result.roots[0].children[0].depth).toBe(1);
    expect(result.branchNodes).toBe(1);
  });

  it("breaks self-references and multi-node cycles cleanly", () => {
    const grids = [
      makeGrid({ id: "self", parentGridId: "self", createdAt: "2026-12-16T01:00:00.000Z" }),
      makeGrid({ id: "cycle-a", parentGridId: "cycle-b", createdAt: "2026-12-16T02:00:00.000Z" }),
      makeGrid({ id: "cycle-b", parentGridId: "cycle-a", createdAt: "2026-12-16T03:00:00.000Z" }),
    ];

    const result = buildBranchingTree(grids, "cycle-a");
    expect(result.totalNodes).toBe(3);
    const rows = flattenBranchTree(result.roots, new Set());
    expect(rows.map((r) => r.node.grid.id).sort()).toEqual(["cycle-a", "cycle-b", "self"]);
  });

  it("respects collapsed node IDs in flattenBranchTree", () => {
    const grids = [
      makeGrid({ id: "root", createdAt: "2026-12-16T00:00:00.000Z" }),
      makeGrid({ id: "c1", parentGridId: "root", branchedFromSlot: 1 }),
      makeGrid({ id: "c2", parentGridId: "root", branchedFromSlot: 2 }),
      makeGrid({ id: "gc1", parentGridId: "c1", branchedFromSlot: 3 }),
    ];

    const tree = buildBranchingTree(grids, null);
    const expanded = flattenBranchTree(tree.roots, new Set());
    expect(expanded.map((r) => r.node.grid.id)).toEqual(["root", "c1", "gc1", "c2"]);

    const collapsedChild = flattenBranchTree(tree.roots, new Set(["c1"]));
    expect(collapsedChild.map((r) => r.node.grid.id)).toEqual(["root", "c1", "c2"]);
    expect(collapsedChild[1].hasChildren).toBe(true);
    expect(collapsedChild[1].isCollapsed).toBe(true);

    const collapsedRoot = flattenBranchTree(tree.roots, new Set(["root"]));
    expect(collapsedRoot.map((r) => r.node.grid.id)).toEqual(["root"]);
    expect(collapsedRoot[0].isCollapsed).toBe(true);
  });
});
