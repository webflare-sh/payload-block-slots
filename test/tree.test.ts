import { describe, expect, it } from 'bun:test'
import { validateBlockTree, type BlockSlotRegistry, type BlockTreeItem } from '../src/core.js'
import {
  buildAdminBlockTree,
  canDropBlock,
  planBlockMove,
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
})
