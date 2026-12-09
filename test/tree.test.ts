import { describe, expect, it } from 'bun:test'
import {
  buildBlockTree,
  validateBlockTree,
  type BlockSlotRegistry,
  type BlockTreeItem,
  type BlockTreeNode,
} from '../src/core.js'
import {
  buildAdminBlockTree,
  canDropBlock,
  planBlockDuplicate,
  planBlockMove,
  resolveDuplicate,
  type BlockDuplicatePlan,
  type PendingDuplicate,
  type DropTarget,
  type TreeRow,
} from '../src/client/tree.js'

const registry: BlockSlotRegistry = {
  columns: { slots: { left: {}, right: {} } },
  stack: { slots: { content: {} } },
  banner: { placement: 'topLevel' },
  card: { placement: 'slotOnly' },
  slotBox: { slots: { body: {} }, placement: 'slotOnly' },
}

const toRows = (blocks: readonly BlockTreeItem[]): TreeRow[] => blocks.map((block, index) => ({ ...block, index }))

// Mirrors how BlockTree applies MOVE_ROW steps and UPDATE on parent/slot
const applyMove = (
  blocks: readonly BlockTreeItem[],
  movedIndex: number,
  target: DropTarget,
  reg: BlockSlotRegistry = registry,
): BlockTreeItem[] | null => {
  const plan = planBlockMove(blocks, movedIndex, target, reg)
  if (!plan) return null
  const next = blocks.map((block) => ({ ...block }))
  for (const { from, to } of plan.moves) {
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item!)
  }
  next[plan.movedToIndex] = { ...next[plan.movedToIndex]!, parent: target.parent, slot: target.slot }
  return next
}

describe('planBlockMove', () => {
  it('moves a top-level block into a slot in preorder', () => {
    const blocks: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 't1', blockType: 'richText' },
      { id: 's1', blockType: 'stats' },
    ]

    const next = applyMove(blocks, 2, { parent: 'c1', slot: 'left', index: 0 })!
    expect(next.map((b) => b.id)).toEqual(['c1', 's1', 't1'])
    expect(next[1]).toMatchObject({ id: 's1', parent: 'c1', slot: 'left' })
    expect(validateBlockTree(next, registry)).toEqual([])
  })

  it('reorders siblings within a slot and returns null for no-op drops', () => {
    const blocks: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 'a', blockType: 'richText', parent: 'c1', slot: 'left' },
      { id: 'b', blockType: 'stats', parent: 'c1', slot: 'left' },
      { id: 'c', blockType: 'contact', parent: 'c1', slot: 'left' },
    ]

    expect(applyMove(blocks, 1, { parent: 'c1', slot: 'left', index: 2 })!.map((b) => b.id)).toEqual(['c1', 'b', 'a', 'c'])
    expect(applyMove(blocks, 1, { parent: 'c1', slot: 'left', index: 3 })!.map((b) => b.id)).toEqual(['c1', 'b', 'c', 'a'])
    expect(applyMove(blocks, 3, { parent: 'c1', slot: 'left', index: 0 })!.map((b) => b.id)).toEqual(['c1', 'c', 'a', 'b'])
    expect(planBlockMove(blocks, 1, { parent: 'c1', slot: 'left', index: 0 }, registry)).toBeNull()
    expect(planBlockMove(blocks, 1, { parent: 'c1', slot: 'left', index: 1 }, registry)).toBeNull()
  })

  it('moves a container subtree together in preorder', () => {
    const blocks: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 's1', blockType: 'stack', parent: 'c1', slot: 'left' },
      { id: 't1', blockType: 'richText', parent: 's1', slot: 'content' },
      { id: 't2', blockType: 'stats', parent: 's1', slot: 'content' },
      { id: 'r1', blockType: 'contact', parent: 'c1', slot: 'right' },
      { id: 'root2', blockType: 'richText' },
    ]

    const intoRight = applyMove(blocks, 1, { parent: 'c1', slot: 'right', index: 1 })!
    expect(intoRight.map((b) => b.id)).toEqual(['c1', 'r1', 's1', 't1', 't2', 'root2'])
    expect(validateBlockTree(intoRight, registry)).toEqual([])

    const reorderRoot = applyMove(blocks, 0, { parent: null, slot: null, index: 2 })!
    expect(reorderRoot.map((b) => b.id)).toEqual(['root2', 'c1', 's1', 't1', 't2', 'r1'])
    expect(validateBlockTree(reorderRoot, registry)).toEqual([])
  })

  it('rejects cycles, placement violations, unknown slots, orphaned parents and duplicate ids', () => {
    const nested: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 's1', blockType: 'stack', parent: 'c1', slot: 'left' },
      { id: 'c2', blockType: 'columns', parent: 's1', slot: 'content' },
      { id: 'b1', blockType: 'banner' },
      { id: 'k1', blockType: 'card', parent: 'c1', slot: 'right' },
    ]
    expect(canDropBlock(nested, 0, { parent: 'c1', slot: 'left', index: 0 }, registry)).toBe(false)
    expect(canDropBlock(nested, 0, { parent: 's1', slot: 'content', index: 0 }, registry)).toBe(false)
    expect(planBlockMove(nested, 0, { parent: 'c2', slot: 'left', index: 0 }, registry)).toBeNull()
    expect(canDropBlock(nested, 3, { parent: 'c1', slot: 'left', index: 0 }, registry)).toBe(false)
    expect(canDropBlock(nested, 4, { parent: null, slot: null, index: 0 }, registry)).toBe(false)
    expect(planBlockMove(nested, 4, { parent: null, slot: null, index: 0 }, registry)).toBeNull()
    expect(planBlockMove(nested, 1, { parent: 'c1', slot: 'nope', index: 0 }, registry)).toBeNull()
    // topLevel block can still reorder at top level
    expect(applyMove(nested, 3, { parent: null, slot: null, index: 0 })!.map((b) => b.id)).toEqual([
      'b1',
      'c1',
      's1',
      'c2',
      'k1',
    ])

    const orphanedParent: BlockTreeItem[] = [
      { id: 's1', blockType: 'stack', parent: 'deleted', slot: 'left' },
      { id: 'c1', blockType: 'columns', parent: 's1', slot: 'content' },
      { id: 't1', blockType: 'richText' },
    ]
    expect(canDropBlock(orphanedParent, 2, { parent: 's1', slot: 'content', index: 0 }, registry)).toBe(false)
    expect(canDropBlock(orphanedParent, 2, { parent: 'c1', slot: 'left', index: 0 }, registry)).toBe(false)

    const detachedSlotBox: BlockTreeItem[] = [
      { id: 'sb1', blockType: 'slotBox' },
      { id: 't1', blockType: 'richText' },
    ]
    expect(canDropBlock(detachedSlotBox, 1, { parent: 'sb1', slot: 'body', index: 0 }, registry)).toBe(false)

    const dup: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 'c1', blockType: 'richText' },
    ]
    expect(canDropBlock(dup, 1, { parent: null, slot: null, index: 0 }, registry)).toBe(false)
    expect(canDropBlock(dup, 1, { parent: 'c1', slot: 'left', index: 0 }, registry)).toBe(false)
  })

  it('rescues nested, orphaned, cyclic, half-set and slotOnly blocks and normalizes preorder', () => {
    const orphaned: BlockTreeItem[] = [
      { id: 's1', blockType: 'stack', parent: 'deleted', slot: 'left' },
      { id: 't1', blockType: 'richText', parent: 's1', slot: 'content' },
      { id: 'r1', blockType: 'stats' },
    ]
    // Rescuing an orphaned container reattaches its child and inserts after r1
    const rescued = applyMove(orphaned, 0, { parent: null, slot: null, index: 1 })!
    expect(rescued.map((b) => b.id)).toEqual(['r1', 's1', 't1'])
    expect(validateBlockTree(rescued, registry)).toEqual([])

    const cycle: BlockTreeItem[] = [
      { id: 'a', blockType: 'columns', parent: 'b', slot: 'left' },
      { id: 'b', blockType: 'columns', parent: 'a', slot: 'left' },
    ]
    const broken = applyMove(cycle, 0, { parent: null, slot: null, index: 0 })!
    expect(broken[0]).toMatchObject({ id: 'a', parent: null, slot: null })
    expect(validateBlockTree(broken, registry)).toEqual([])

    const invalid: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 'b1', blockType: 'banner', parent: 'c1', slot: 'left' },
      { id: 's1', blockType: 'richText', slot: 'left' },
    ]
    const step1 = applyMove(invalid, 1, { parent: null, slot: null, index: 1 })!
    const step2 = applyMove(step1, 2, { parent: null, slot: null, index: 2 })!
    expect(validateBlockTree(step2, registry)).toEqual([])

    const detachedSlotOnly: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 'sb1', blockType: 'slotBox' },
      { id: 't1', blockType: 'richText', parent: 'sb1', slot: 'body' },
    ]
    const rescuedSlotOnly = applyMove(detachedSlotOnly, 1, { parent: 'c1', slot: 'left', index: 0 })!
    expect(rescuedSlotOnly.map((b) => b.id)).toEqual(['c1', 'sb1', 't1'])
    expect(validateBlockTree(rescuedSlotOnly, registry)).toEqual([])

    const outOfOrder: BlockTreeItem[] = [
      { id: 't1', blockType: 'richText', parent: 'c1', slot: 'left' },
      { id: 'c1', blockType: 'columns' },
      { id: 't2', blockType: 'stats' },
    ]
    const normalized = applyMove(outOfOrder, 2, { parent: 'c1', slot: 'right', index: 0 })!
    expect(normalized.map((b) => b.id)).toEqual(['c1', 't1', 't2'])
    expect(validateBlockTree(normalized, registry)).toEqual([])
  })
})

describe('buildAdminBlockTree', () => {
  it('returns roots, flat detached rows and validation errors', () => {
    const blocks: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 't1', blockType: 'richText', parent: 'c1', slot: 'left' },
      { id: 'orphan', blockType: 'richText', parent: 'missing', slot: 'left' },
      { id: 'orphanStack', blockType: 'stack', parent: 'gone', slot: 'left' },
      { id: 'childOfOrphan', blockType: 'richText', parent: 'orphanStack', slot: 'content' },
      { id: 'c1', blockType: 'contact' },
      { id: 'k1', blockType: 'card' },
    ]

    const tree = buildAdminBlockTree(toRows(blocks), registry)
    expect(tree.roots.map((n) => n.block.id)).toEqual(['c1'])
    expect(tree.roots[0]!.slots.left?.map((n) => n.block.id)).toEqual(['t1'])
    expect(tree.detached.map((row) => row.id)).toEqual(['orphan', 'orphanStack', 'childOfOrphan', 'c1', 'k1'])
    expect(tree.errors.map((e) => [e.index, e.code])).toEqual([
      [5, 'duplicateId'],
      [2, 'parentNotFound'],
      [3, 'parentNotFound'],
      [6, 'slotOnly'],
    ])
  })

  it('detaches cycle members and their descendants while flagging only cycle members', () => {
    const blocks: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 'a', blockType: 'columns', parent: 'b', slot: 'left' },
      { id: 'b', blockType: 'columns', parent: 'a', slot: 'left' },
      { id: 'd', blockType: 'stack', parent: 'a', slot: 'right' },
      { id: 'e', blockType: 'richText', parent: 'd', slot: 'content' },
    ]
    const tree = buildAdminBlockTree(toRows(blocks), registry)
    expect(tree.roots.map((n) => n.block.id)).toEqual(['c1'])
    expect(tree.detached.map((row) => row.id)).toEqual(['a', 'b', 'd', 'e'])
    expect(tree.errors.map((e) => [e.index, e.code])).toEqual([
      [1, 'cycle'],
      [2, 'cycle'],
    ])
    expect(canDropBlock(blocks, 0, { parent: 'd', slot: 'content', index: 0 }, registry)).toBe(false)
  })
})

describe('planBlockDuplicate', () => {
  type TaggedBlock = BlockTreeItem & { tag: string }
  type TreeShape = { blockType: string; tag: string; slots: Record<string, TreeShape[]> }

  const describeNodes = (nodes: readonly BlockTreeNode<TaggedBlock>[]): TreeShape[] =>
    nodes.map((node) => ({
      blockType: node.block.blockType,
      tag: node.block.tag,
      slots: Object.fromEntries(
        Object.entries(node.slots).map(([slot, children]) => [slot, describeNodes(children)]),
      ),
    }))

  // Mirrors Form fieldReducer DUPLICATE_ROW / MOVE_ROW followed by the BlockTree parent remap effect
  const applyDuplicate = (
    blocks: readonly TaggedBlock[],
    index: number,
    reg: BlockSlotRegistry = registry,
  ): { plan: BlockDuplicatePlan; next: TaggedBlock[] } | null => {
    const plan = planBlockDuplicate(blocks, index, reg)
    if (!plan) return null

    const next = blocks.map((block) => ({ ...block }))
    let seq = 1
    for (const step of plan.steps) {
      if (step.type === 'duplicate') {
        const src = next[step.rowIndex]!
        const clone: TaggedBlock = { ...src, ...(src.id ? { id: `dup-${seq++}` } : {}) }
        next.splice(step.rowIndex + 1, 0, clone)
      } else {
        expect(step.from).not.toBe(step.to)
        const [item] = next.splice(step.from, 1)
        next.splice(step.to, 0, item!)
      }
    }

    expect(next.length).toBe(blocks.length + plan.count)
    for (const copy of plan.copies) {
      expect(next[copy.index]?.blockType).toBe(copy.blockType)
    }

    for (const copy of plan.copies) {
      if (copy.parentCopyIndex === null) continue
      const parentId = next[copy.parentCopyIndex]!.id!
      next[copy.index] = { ...next[copy.index]!, parent: parentId }
    }

    return { plan, next }
  }

  it('duplicates a container with children across two slots and preserves order, uniqueness and originals', () => {
    const blocks: TaggedBlock[] = [
      { id: 'c1', blockType: 'columns', tag: 'cols' },
      { id: 'l1', blockType: 'richText', parent: 'c1', slot: 'left', tag: 'left-1' },
      { id: 'l2', blockType: 'stats', parent: 'c1', slot: 'left', tag: 'left-2' },
      { id: 'r1', blockType: 'card', parent: 'c1', slot: 'right', tag: 'right-1' },
      { id: 'r2', blockType: 'richText', parent: 'c1', slot: 'right', tag: 'right-2' },
      { id: 'after', blockType: 'banner', tag: 'after' },
    ]

    const result = applyDuplicate(blocks, 0)!
    expect(result.plan.count).toBe(5)
    expect(result.plan.copies.map((c) => [c.index, c.parentCopyIndex])).toEqual([
      [1, null],
      [2, 1],
      [3, 1],
      [4, 1],
      [5, 1],
    ])
    expect(validateBlockTree(result.next, registry)).toEqual([])

    const ids = result.next.map((b) => b.id)
    expect(new Set(ids).size).toBe(ids.length)

    const beforeTree = describeNodes(buildBlockTree(blocks, registry))
    const afterTree = describeNodes(buildBlockTree(result.next, registry))
    expect(afterTree).toEqual([beforeTree[0]!, beforeTree[0]!, beforeTree[1]!])

    // Original rows remain intact with original ids and parent pointers
    for (const orig of blocks) {
      expect(result.next.find((b) => b.id === orig.id)).toEqual(orig)
    }
  })

  it('duplicates nested containers (grandchildren) both at root and inside another container', () => {
    const blocks: TaggedBlock[] = [
      { id: 'outer', blockType: 'columns', tag: 'outer' },
      { id: 'inner', blockType: 'stack', parent: 'outer', slot: 'left', tag: 'inner' },
      { id: 'g1', blockType: 'richText', parent: 'inner', slot: 'content', tag: 'g1' },
      { id: 'g2', blockType: 'card', parent: 'inner', slot: 'content', tag: 'g2' },
      { id: 'sib', blockType: 'richText', parent: 'outer', slot: 'left', tag: 'sib' },
      { id: 'r1', blockType: 'card', parent: 'outer', slot: 'right', tag: 'r1' },
    ]

    // Duplicate the outer root container with grandchildren
    const outerDup = applyDuplicate(blocks, 0)!
    expect(outerDup.plan.count).toBe(6)
    expect(validateBlockTree(outerDup.next, registry)).toEqual([])
    const outerOrigTree = describeNodes(buildBlockTree(blocks, registry))
    expect(describeNodes(buildBlockTree(outerDup.next, registry))).toEqual([outerOrigTree[0]!, outerOrigTree[0]!])
    expect(new Set(outerDup.next.map((b) => b.id)).size).toBe(outerDup.next.length)

    // Duplicate the nested inner container: copy lands right after inner among outer.left siblings
    const innerDup = applyDuplicate(blocks, 1)!
    expect(innerDup.plan.count).toBe(3)
    expect(innerDup.plan.copies.map((c) => [c.index, c.parentCopyIndex])).toEqual([
      [2, null],
      [3, 2],
      [4, 2],
    ])
    expect(validateBlockTree(innerDup.next, registry)).toEqual([])
    const innerTree = describeNodes(buildBlockTree(innerDup.next, registry))
    const leftChildren = innerTree[0]!.slots.left!
    expect(leftChildren.map((n) => n.tag)).toEqual(['inner', 'inner', 'sib'])
    expect(leftChildren[1]).toEqual(leftChildren[0])
    expect(new Set(innerDup.next.map((b) => b.id)).size).toBe(innerDup.next.length)
  })

  it('handles children and grandchildren located before the container in the flat array', () => {
    const blocks: TaggedBlock[] = [
      { id: 'g1', blockType: 'richText', parent: 's1', slot: 'content', tag: 'g1' },
      { id: 'l1', blockType: 'card', parent: 'c1', slot: 'left', tag: 'l1' },
      { id: 'c1', blockType: 'columns', tag: 'c1' },
      { id: 's1', blockType: 'stack', parent: 'c1', slot: 'right', tag: 's1' },
      { id: 'l2', blockType: 'richText', parent: 'c1', slot: 'left', tag: 'l2' },
    ]

    const result = applyDuplicate(blocks, 2)!
    expect(result.plan.count).toBe(5)
    expect(result.plan.copies.map((c) => c.index)).toEqual([3, 4, 5, 6, 7])
    expect(validateBlockTree(result.next, registry)).toEqual([])

    const beforeTree = describeNodes(buildBlockTree(blocks, registry))
    const afterTree = describeNodes(buildBlockTree(result.next, registry))
    expect(afterTree).toEqual([beforeTree[0]!, beforeTree[0]!])
    expect(new Set(result.next.map((b) => b.id)).size).toBe(result.next.length)
  })

  it('handles non-contiguous layouts with unrelated rows interspersed', () => {
    const blocks: TaggedBlock[] = [
      { id: 'u0', blockType: 'banner', tag: 'u0' },
      { id: 'l1', blockType: 'richText', parent: 'c1', slot: 'left', tag: 'l1' },
      { id: 'u1', blockType: 'richText', tag: 'u1' },
      { id: 'c1', blockType: 'columns', tag: 'c1' },
      { id: 'u2', blockType: 'richText', tag: 'u2' },
      { id: 's1', blockType: 'stack', parent: 'c1', slot: 'right', tag: 's1' },
      { id: 'u3', blockType: 'banner', tag: 'u3' },
      { id: 'g1', blockType: 'card', parent: 's1', slot: 'content', tag: 'g1' },
      { id: 'u4', blockType: 'richText', tag: 'u4' },
    ]

    const result = applyDuplicate(blocks, 3)!
    expect(result.plan.count).toBe(4)
    expect(result.plan.copies.map((c) => c.index)).toEqual([4, 5, 6, 7])
    expect(validateBlockTree(result.next, registry)).toEqual([])

    const beforeTree = describeNodes(buildBlockTree(blocks, registry))
    const afterTree = describeNodes(buildBlockTree(result.next, registry))
    expect(afterTree.map((n) => n.tag)).toEqual(['u0', 'u1', 'c1', 'c1', 'u2', 'u3', 'u4'])
    expect(afterTree[3]).toEqual(beforeTree[2])
    expect(new Set(result.next.map((b) => b.id)).size).toBe(result.next.length)
  })

  it('copies only the single row for a leaf block or empty container', () => {
    const blocks: TaggedBlock[] = [
      { id: 't1', blockType: 'richText', tag: 'leaf' },
      { id: 'c1', blockType: 'columns', tag: 'empty-cols' },
    ]

    const leafDup = applyDuplicate(blocks, 0)!
    expect(leafDup.plan).toEqual({
      steps: [{ type: 'duplicate', rowIndex: 0 }],
      copies: [{ index: 1, parentCopyIndex: null, blockType: 'richText' }],
      count: 1,
    })
    expect(validateBlockTree(leafDup.next, registry)).toEqual([])

    const emptyDup = applyDuplicate(blocks, 1)!
    expect(emptyDup.plan).toEqual({
      steps: [{ type: 'duplicate', rowIndex: 1 }],
      copies: [{ index: 2, parentCopyIndex: null, blockType: 'columns' }],
      count: 1,
    })
    expect(validateBlockTree(emptyDup.next, registry)).toEqual([])
  })

  it('returns null for out-of-range, idless, invalid or detached rows', () => {
    const blocks: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { blockType: 'columns' },
      { id: '   ', blockType: 'columns' },
      { id: 'orphan', blockType: 'columns', parent: 'missing', slot: 'left' },
      { id: 'slotOnlyRoot', blockType: 'slotBox' },
      { id: 'cycA', blockType: 'columns', parent: 'cycB', slot: 'left' },
      { id: 'cycB', blockType: 'columns', parent: 'cycA', slot: 'left' },
      { id: 'cycChild', blockType: 'columns', parent: 'cycA', slot: 'right' },
      { id: 'c1', blockType: 'columns' },
    ]

    expect(planBlockDuplicate(blocks, -1, registry)).toBeNull()
    expect(planBlockDuplicate(blocks, blocks.length, registry)).toBeNull()
    expect(planBlockDuplicate(blocks, 1, registry)).toBeNull()
    expect(planBlockDuplicate(blocks, 2, registry)).toBeNull()
    expect(planBlockDuplicate(blocks, 3, registry)).toBeNull()
    expect(planBlockDuplicate(blocks, 4, registry)).toBeNull()
    expect(planBlockDuplicate(blocks, 5, registry)).toBeNull()
    expect(planBlockDuplicate(blocks, 7, registry)).toBeNull()
    expect(planBlockDuplicate(blocks, 8, registry)).toBeNull()
  })

  it('does not copy invalid children, orphans or cycle members when duplicating a valid container', () => {
    const restricted: BlockSlotRegistry = {
      ...registry,
      narrow: { slots: { onlyText: { accepts: ['richText'] } } },
    }
    const blocks: TaggedBlock[] = [
      { id: 'n1', blockType: 'narrow', tag: 'narrow' },
      { id: 'ok', blockType: 'richText', parent: 'n1', slot: 'onlyText', tag: 'ok' },
      { blockType: 'richText', parent: 'n1', slot: 'onlyText', tag: 'idless-ok' },
      { id: 'badSlot', blockType: 'richText', parent: 'n1', slot: 'nope', tag: 'bad-slot' },
      { id: 'badType', blockType: 'stats', parent: 'n1', slot: 'onlyText', tag: 'bad-type' },
      { id: 'topOnly', blockType: 'banner', parent: 'n1', slot: 'onlyText', tag: 'top-only' },
      { id: 'orphan', blockType: 'richText', parent: 'missing', slot: 'onlyText', tag: 'orphan' },
      { id: 'cycA', blockType: 'columns', parent: 'cycB', slot: 'left', tag: 'cycA' },
      { id: 'cycB', blockType: 'columns', parent: 'cycA', slot: 'left', tag: 'cycB' },
    ]

    const result = applyDuplicate(blocks, 0, restricted)!
    expect(result.plan.count).toBe(3)
    expect(result.plan.copies.map((c) => [c.index, c.parentCopyIndex, c.blockType])).toEqual([
      [1, null, 'narrow'],
      [2, 1, 'richText'],
      [3, 1, 'richText'],
    ])

    const afterTree = describeNodes(buildBlockTree(result.next, restricted))
    expect(afterTree).toHaveLength(2)
    expect(afterTree[1]).toEqual(afterTree[0])
    expect(afterTree[1]!.slots.onlyText?.map((n) => n.tag)).toEqual(['ok', 'idless-ok'])
  })
})

describe('resolveDuplicate', () => {
  const before = [
    { id: 'c1', blockType: 'columns' },
    { id: 'l1', blockType: 'richText', parent: 'c1', slot: 'left' },
    { id: 'after', blockType: 'banner' },
  ]
  const plan = planBlockDuplicate(before, 0, registry)!
  const pending: PendingDuplicate = {
    previousIds: before.map((b) => b.id),
    expectedLength: before.length + plan.count,
    copies: plan.copies,
  }
  const applied = [
    { id: 'c1', blockType: 'columns' },
    { id: 'n1', blockType: 'columns' },
    { id: 'n2', blockType: 'richText' },
    { id: 'l1', blockType: 'richText' },
    { id: 'after', blockType: 'banner' },
  ]

  it('waits while the duplicate dispatches have not reached the rows', () => {
    expect(resolveDuplicate(before, pending)).toEqual({ status: 'waiting' })
  })

  it('returns the parent remap once the expected rows exist', () => {
    expect(resolveDuplicate(applied, pending)).toEqual({
      status: 'ready',
      parentUpdates: [{ index: 2, parentId: 'n1' }],
    })
  })

  it('fails and lists only the added rows, highest index first, on a row count mismatch', () => {
    const outcome = resolveDuplicate(applied.slice(0, 3).concat(applied.slice(4)), pending)
    expect(outcome).toEqual({ status: 'failed', rollbackIndices: [2, 1] })
  })

  it('fails when a copy has an unexpected block type', () => {
    const wrong = applied.map((row) => (row.id === 'n2' ? { ...row, blockType: 'banner' } : row))
    expect(resolveDuplicate(wrong, pending)).toEqual({ status: 'failed', rollbackIndices: [2, 1] })
  })

  it('fails when the copy of the parent has no id to remap to', () => {
    const noId = applied.map((row) => (row.id === 'n1' ? { ...row, id: null } : row))
    const outcome = resolveDuplicate(noId, pending)
    expect(outcome.status).toBe('failed')
  })

  it('fails when a different block count shows up without the expected copies', () => {
    const outcome = resolveDuplicate([...before, { id: 'x', blockType: 'banner' }], pending)
    expect(outcome).toEqual({ status: 'failed', rollbackIndices: [3] })
  })

  it('handles a plan without remap', () => {
    const solo = planBlockDuplicate([{ id: 's', blockType: 'stack' }], 0, registry)!
    const soloPending: PendingDuplicate = { previousIds: ['s'], expectedLength: 2, copies: solo.copies }
    expect(resolveDuplicate([{ id: 's', blockType: 'stack' }, { id: 's2', blockType: 'stack' }], soloPending)).toEqual({
      status: 'ready',
      parentUpdates: [],
    })
  })
})
