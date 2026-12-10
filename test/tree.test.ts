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
  canInsertBlockType,
  buildCopiedRows,
  copyPlainData,
  createRowId,
  getDescendantIndices,
  planBlockInsert,
  planBlockMove,
  planCascadeRemoval,
  planDeepCopy,
  planSubtreeRemoval,
  resolveDeepCopy,
  resolvePointerDropTarget,
  type CopiedRow,
  type DeepCopyPlan,
  type DroppableNodeInfo,
  type FormFieldStateLike,
  type PendingDeepCopy,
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

describe('planDeepCopy + buildCopiedRows', () => {
  type TaggedBlock = BlockTreeItem & { tag: string }
  type TreeShape = { blockType: string; tag: string; slots: Record<string, TreeShape[]> }
  const PATH = 'sections.0.blocks'

  const describeNodes = (nodes: readonly BlockTreeNode<TaggedBlock>[]): TreeShape[] =>
    nodes.map((node) => ({
      blockType: node.block.blockType,
      tag: node.block.tag,
      slots: Object.fromEntries(
        Object.entries(node.slots).map(([slot, children]) => [slot, describeNodes(children)]),
      ),
    }))

  const field = (value: unknown): FormFieldStateLike => ({ value, initialValue: value, valid: true })
  const toFields = (blocks: readonly TaggedBlock[]): Record<string, FormFieldStateLike> => {
    const fields: Record<string, FormFieldStateLike> = { [PATH]: { value: blocks.length, rows: blocks.map((b) => ({ id: b.id })) } }
    blocks.forEach((b, i) => {
      if (b.id) fields[`${PATH}.${i}.id`] = field(b.id)
      fields[`${PATH}.${i}.blockType`] = field(b.blockType)
      fields[`${PATH}.${i}.parent`] = field(b.parent ?? null)
      fields[`${PATH}.${i}.slot`] = field(b.slot ?? null)
      fields[`${PATH}.${i}.tag`] = field(b.tag)
    })
    return fields
  }

  // Mirrors how BlockTree dispatches one Form ADD_ROW per copy, then checks the rows once
  const applyDuplicate = (
    blocks: readonly TaggedBlock[],
    index: number,
    reg: BlockSlotRegistry = registry,
  ): { plan: DeepCopyPlan; copies: CopiedRow[]; next: TaggedBlock[] } | null => {
    const plan = planDeepCopy(blocks, index, reg)
    if (!plan) return null
    let seq = 1
    const copies = buildCopiedRows(toFields(blocks), PATH, plan, () => `new-${seq++}`)
    const next = blocks.map((block) => ({ ...block }))
    for (const copy of copies) {
      next.splice(copy.rowIndex, 0, {
        id: copy.id,
        blockType: copy.blockType,
        parent: copy.parent,
        slot: copy.slot,
        tag: copy.subFieldState.tag?.value as string,
      })
    }
    const pending: PendingDeepCopy = { previousLength: blocks.length, insertAt: plan.insertAt, rows: copies }
    expect(resolveDeepCopy(next, pending)).toEqual({ status: 'ready' })
    return { plan, copies, next }
  }
  const parentPositions = (copies: readonly CopiedRow[]) =>
    copies.map((copy) => (copies.findIndex((other) => other.id === copy.parent) === -1 ? null : copies.findIndex((other) => other.id === copy.parent)))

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
    expect(result.copies.map((c) => c.rowIndex)).toEqual([1, 2, 3, 4, 5])
    expect(parentPositions(result.copies)).toEqual([null, 0, 0, 0, 0])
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
    expect(outerDup.copies).toHaveLength(6)
    expect(validateBlockTree(outerDup.next, registry)).toEqual([])
    const outerOrigTree = describeNodes(buildBlockTree(blocks, registry))
    expect(describeNodes(buildBlockTree(outerDup.next, registry))).toEqual([outerOrigTree[0]!, outerOrigTree[0]!])
    expect(new Set(outerDup.next.map((b) => b.id)).size).toBe(outerDup.next.length)

    // Duplicate the nested inner container: copy lands right after inner among outer.left siblings
    const innerDup = applyDuplicate(blocks, 1)!
    expect(innerDup.copies.map((c) => c.rowIndex)).toEqual([2, 3, 4])
    expect(parentPositions(innerDup.copies)).toEqual([null, 0, 0])
    expect(innerDup.copies[0]).toMatchObject({ parent: 'outer', slot: 'left' })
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
    expect(result.copies.map((c) => c.rowIndex)).toEqual([3, 4, 5, 6, 7])
    expect(result.copies.map((c) => c.subFieldState.tag?.value)).toEqual(['c1', 'g1', 'l1', 's1', 'l2'])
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
    expect(result.copies.map((c) => c.rowIndex)).toEqual([4, 5, 6, 7])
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
    expect(leafDup.plan).toEqual({ insertAt: 1, copies: [{ sourceIndex: 0, parentCopy: null, blockType: 'richText' }] })
    expect(validateBlockTree(leafDup.next, registry)).toEqual([])

    const emptyDup = applyDuplicate(blocks, 1)!
    expect(emptyDup.plan).toEqual({ insertAt: 2, copies: [{ sourceIndex: 1, parentCopy: null, blockType: 'columns' }] })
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

    expect(planDeepCopy(blocks, -1, registry)).toBeNull()
    expect(planDeepCopy(blocks, blocks.length, registry)).toBeNull()
    expect(planDeepCopy(blocks, 1, registry)).toBeNull()
    expect(planDeepCopy(blocks, 2, registry)).toBeNull()
    expect(planDeepCopy(blocks, 3, registry)).toBeNull()
    expect(planDeepCopy(blocks, 4, registry)).toBeNull()
    expect(planDeepCopy(blocks, 5, registry)).toBeNull()
    expect(planDeepCopy(blocks, 7, registry)).toBeNull()
    expect(planDeepCopy(blocks, 8, registry)).toBeNull()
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
    expect(result.copies.map((c) => [c.rowIndex, c.blockType])).toEqual([
      [1, 'narrow'],
      [2, 'richText'],
      [3, 'richText'],
    ])
    expect(parentPositions(result.copies)).toEqual([null, 0, 0])

    const afterTree = describeNodes(buildBlockTree(result.next, restricted))
    expect(afterTree).toHaveLength(2)
    expect(afterTree[1]).toEqual(afterTree[0])
    expect(afterTree[1]!.slots.onlyText?.map((n) => n.tag)).toEqual(['ok', 'idless-ok'])
  })
})

describe('buildCopiedRows', () => {
  const PATH = 'blocks'
  const lazyComponent = { $$typeof: Symbol.for('react.lazy'), _payload: {} }
  const fields: Record<string, FormFieldStateLike> = {
    title: { value: 'Page' },
    [PATH]: { value: 2, rows: [{ id: 'c1' }, { id: 't1' }] },
    [`${PATH}.0.id`]: { value: 'c1', initialValue: 'c1' },
    [`${PATH}.0.blockType`]: { value: 'columns' },
    [`${PATH}.0.parent`]: { value: null },
    [`${PATH}.0.slot`]: { value: null },
    [`${PATH}.1.id`]: { value: 't1', initialValue: 't1' },
    [`${PATH}.1.blockType`]: { value: 'richText' },
    [`${PATH}.1.parent`]: { value: 'c1', initialValue: 'c1' },
    [`${PATH}.1.slot`]: { value: 'left' },
    [`${PATH}.1.content`]: {
      value: { root: { children: [{ text: 'unsaved edit' }] } },
      initialValue: { root: { children: [] } },
      customComponents: { Field: lazyComponent },
      lastRenderedPath: `${PATH}.1.content`,
      errorMessage: 'stale',
      valid: false,
    },
    [`${PATH}.1.items`]: { value: 1, rows: [{ id: 'nested-1', collapsed: true }] },
    [`${PATH}.1.items.0.id`]: { value: 'nested-1', initialValue: 'nested-1' },
    [`${PATH}.1.items.0.label`]: { value: 'Item' },
  }
  const plan = planDeepCopy(
    [
      { id: 'c1', blockType: 'columns' },
      { id: 't1', blockType: 'richText', parent: 'c1', slot: 'left' },
    ],
    0,
    registry,
  )!

  it('copies current (unsaved) values with fresh ids and the copied parent', () => {
    let seq = 1
    const [container, child] = buildCopiedRows(fields, PATH, plan, () => `id-${seq++}`)
    expect(container).toMatchObject({ rowIndex: 1, id: 'id-1', blockType: 'columns', parent: null, slot: null })
    expect(child).toMatchObject({ rowIndex: 2, id: 'id-2', blockType: 'richText', parent: 'id-1', slot: 'left' })
    expect(child!.subFieldState.id).toEqual({ value: 'id-2', initialValue: 'id-2' })
    expect(child!.subFieldState.parent).toEqual({ value: 'id-1', initialValue: 'id-1' })
    expect(child!.subFieldState.content?.value).toEqual({ root: { children: [{ text: 'unsaved edit' }] } })
    expect(child!.subFieldState.title).toBeUndefined()
  })

  it('drops rendered components, render bookkeeping and stale errors', () => {
    const [, child] = buildCopiedRows(fields, PATH, plan, createRowId)
    const content = child!.subFieldState.content!
    expect(content.customComponents).toBeUndefined()
    expect(content.lastRenderedPath).toBeUndefined()
    expect(content.errorMessage).toBeUndefined()
    expect(content.valid).toBeUndefined()
  })

  it('gives nested array rows fresh ids and keeps their row metadata', () => {
    let seq = 1
    const [, child] = buildCopiedRows(fields, PATH, plan, () => `id-${seq++}`)
    expect(child!.subFieldState['items.0.id']).toEqual({ value: 'id-3', initialValue: 'id-3' })
    expect(child!.subFieldState.items?.rows).toEqual([{ id: 'id-3', collapsed: true }])
  })

  it('never mutates the source form state', () => {
    const snapshot = JSON.stringify(fields)
    buildCopiedRows(fields, PATH, plan, createRowId)
    expect(JSON.stringify(fields)).toBe(snapshot)
    expect(fields[`${PATH}.1.items`]?.rows).toEqual([{ id: 'nested-1', collapsed: true }])
  })
})

describe('copyPlainData and createRowId', () => {
  it('deep copies plain data, removes React nodes and keeps class instances', () => {
    const date = new Date(0)
    const element = { $$typeof: Symbol.for('react.transitional.element') }
    const source = { a: [1, { b: 'x' }, element], c: { d: element, e: date } }
    const copy = copyPlainData(source)
    expect(copy).toEqual({ a: [1, { b: 'x' }], c: { e: date } } as unknown as typeof source)
    expect(copy.a[1]).not.toBe(source.a[1])
    expect(copy.c.e).toBe(date)
  })

  it('creates unique 24 character hex ids', () => {
    const ids = Array.from({ length: 200 }, () => createRowId())
    expect(ids.every((id) => /^[0-9a-f]{24}$/.test(id))).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('resolveDeepCopy', () => {
  const before = [
    { id: 'c1', blockType: 'columns', parent: null, slot: null },
    { id: 'l1', blockType: 'richText', parent: 'c1', slot: 'left' },
    { id: 'after', blockType: 'banner', parent: null, slot: null },
  ]
  const pending: PendingDeepCopy = {
    previousLength: before.length,
    insertAt: 2,
    rows: [
      { id: 'n1', blockType: 'columns', parent: null, slot: null },
      { id: 'n2', blockType: 'richText', parent: 'n1', slot: 'left' },
    ],
  }
  const applied = [...before.slice(0, 2), ...pending.rows, before[2]!]

  it('waits while the copies have not reached the rows', () => {
    expect(resolveDeepCopy(before, pending)).toEqual({ status: 'waiting' })
  })

  it('is ready when every copy sits at its position with its type, parent and slot', () => {
    expect(resolveDeepCopy(applied, pending)).toEqual({ status: 'ready' })
  })

  it('rolls back only the fresh copies, highest index first', () => {
    const wrongParent = applied.map((row) => (row.id === 'n2' ? { ...row, parent: 'c1' } : row))
    expect(resolveDeepCopy(wrongParent, pending)).toEqual({ status: 'failed', rollbackIndices: [3, 2] })
    const moved = [applied[0]!, applied[2]!, applied[1]!, applied[3]!, applied[4]!]
    expect(resolveDeepCopy(moved, pending)).toEqual({ status: 'failed', rollbackIndices: [3, 1] })
  })

  it('never lists existing rows when the form was replaced underneath the copy', () => {
    expect(resolveDeepCopy(before.slice(0, 1), pending)).toEqual({ status: 'failed', rollbackIndices: [] })
    expect(resolveDeepCopy([], pending)).toEqual({ status: 'failed', rollbackIndices: [] })
  })

  it('fails when only some copies arrived', () => {
    expect(resolveDeepCopy([...before, pending.rows[0]!], pending)).toEqual({ status: 'failed', rollbackIndices: [3] })
  })
})

describe('planCascadeRemoval', () => {
  type R = { id: string | null; parent?: string | null }
  const before: R[] = [
    { id: 'c1' },
    { id: 's1', parent: 'c1' },
    { id: 't1', parent: 's1' },
    { id: 't2', parent: 's1' },
    { id: 'l1', parent: 'c1' },
    { id: 'c2' },
    { id: 'x1', parent: 'c2' },
    { id: 'solo' },
  ]
  const without = (...ids: string[]) => before.filter((row) => !ids.includes(row.id!))

  it('removes direct and nested descendants of a removed container, highest index first', () => {
    expect(planCascadeRemoval(before, without('c1'))).toEqual({ removedIds: ['c1'], rowIndices: [3, 2, 1, 0] })
  })

  it('removes the whole subtree of a removed nested container but keeps its siblings', () => {
    const plan = planCascadeRemoval(before, without('s1'))!
    expect(plan.removedIds).toEqual(['s1'])
    const after = without('s1')
    expect(plan.rowIndices.map((i) => after[i]!.id)).toEqual(['t2', 't1'])
  })

  it('does nothing when only a leaf is removed', () => {
    expect(planCascadeRemoval(before, without('t1'))).toBeNull()
    expect(planCascadeRemoval(before, without('solo'))).toBeNull()
  })

  it('handles several removed containers at once', () => {
    const plan = planCascadeRemoval(before, without('c1', 'c2'))!
    const after = without('c1', 'c2')
    expect(plan.removedIds).toEqual(['c1', 'c2'])
    expect(plan.rowIndices.map((i) => after[i]!.id)).toEqual(['x1', 'l1', 't2', 't1', 's1'])
  })

  it('ignores moves, duplicates and unchanged rows', () => {
    expect(planCascadeRemoval(before, before)).toBeNull()
    expect(planCascadeRemoval(before, [...before].reverse())).toBeNull()
    expect(planCascadeRemoval(before, [...before, { id: 'new' }])).toBeNull()
    const moved = [...without('c1'), before[0]!]
    expect(planCascadeRemoval(before, moved)).toBeNull()
  })

  it('ignores a form reset or reload that brings different IDs', () => {
    const replaced = [{ id: 'a' }, { id: 'b', parent: 'a' }]
    expect(planCascadeRemoval(before, replaced)).toBeNull()
    expect(planCascadeRemoval(before, [...without('c1'), { id: 'other' }])).toBeNull()
    expect(planCascadeRemoval(before, [])).toBeNull()
    expect(planCascadeRemoval([], before)).toBeNull()
  })

  it('never deletes rows that were already orphaned or whose parent never existed', () => {
    const withOrphan: R[] = [...before, { id: 'orphan', parent: 'ghost' }]
    expect(planCascadeRemoval(withOrphan, withOrphan.filter((row) => row.id !== 'solo'))).toBeNull()
    const plan = planCascadeRemoval(withOrphan, withOrphan.filter((row) => row.id !== 'c2'))!
    const after = withOrphan.filter((row) => row.id !== 'c2')
    expect(plan.rowIndices.map((i) => after[i]!.id)).toEqual(['x1'])
  })

  it('terminates on parent cycles and refuses rows without an ID', () => {
    const cyclic: R[] = [{ id: 'a', parent: 'b' }, { id: 'b', parent: 'a' }, { id: 'c', parent: 'a' }, { id: 'gone' }]
    expect(planCascadeRemoval(cyclic, cyclic.slice(0, 3))).toBeNull()
    const withRoot: R[] = [{ id: 'r' }, { id: 'a', parent: 'r' }, { id: 'b', parent: 'a' }]
    expect(planCascadeRemoval(withRoot, withRoot.slice(1))).toEqual({ removedIds: ['r'], rowIndices: [1, 0] })
    expect(planCascadeRemoval(before, [{ id: null }])).toBeNull()
  })
})

describe('canInsertBlockType and planBlockInsert', () => {
  const restrictedRegistry: BlockSlotRegistry = {
    ...registry,
    columns: { slots: { left: {}, right: { accepts: ['richText', 'card'] } } },
  }

  it('filters allowed block types for root and slots according to placement and accepts', () => {
    const blocks: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 'orphan', blockType: 'stack', parent: 'missing', slot: 'left' },
    ]
    expect(canInsertBlockType(blocks, { parent: null, slot: null }, 'richText', restrictedRegistry)).toBe(true)
    expect(canInsertBlockType(blocks, { parent: null, slot: null }, 'banner', restrictedRegistry)).toBe(true)
    expect(canInsertBlockType(blocks, { parent: null, slot: null }, 'card', restrictedRegistry)).toBe(false)

    expect(canInsertBlockType(blocks, { parent: 'c1', slot: 'left' }, 'richText', restrictedRegistry)).toBe(true)
    expect(canInsertBlockType(blocks, { parent: 'c1', slot: 'left' }, 'card', restrictedRegistry)).toBe(true)
    expect(canInsertBlockType(blocks, { parent: 'c1', slot: 'left' }, 'banner', restrictedRegistry)).toBe(false)

    expect(canInsertBlockType(blocks, { parent: 'c1', slot: 'right' }, 'richText', restrictedRegistry)).toBe(true)
    expect(canInsertBlockType(blocks, { parent: 'c1', slot: 'right' }, 'card', restrictedRegistry)).toBe(true)
    expect(canInsertBlockType(blocks, { parent: 'c1', slot: 'right' }, 'stats', restrictedRegistry)).toBe(false)
    expect(canInsertBlockType(blocks, { parent: 'c1', slot: 'nope' }, 'richText', restrictedRegistry)).toBe(false)
    expect(canInsertBlockType(blocks, { parent: 'orphan', slot: 'content' }, 'richText', restrictedRegistry)).toBe(false)
  })

  it('computes preorder flat insertion indices for root and nested slots', () => {
    const blocks: BlockTreeItem[] = [
      { id: 'c1', blockType: 'columns' },
      { id: 's1', blockType: 'stack', parent: 'c1', slot: 'left' },
      { id: 'g1', blockType: 'richText', parent: 's1', slot: 'content' },
      { id: 'l2', blockType: 'stats', parent: 'c1', slot: 'left' },
      { id: 'after', blockType: 'banner' },
    ]

    expect(planBlockInsert([], { parent: null, slot: null, index: 0 }, registry)).toBe(0)
    expect(planBlockInsert(blocks, { parent: null, slot: null, index: 0 }, registry)).toBe(0)
    expect(planBlockInsert(blocks, { parent: null, slot: null, index: 1 }, registry)).toBe(4)
    expect(planBlockInsert(blocks, { parent: null, slot: null, index: 2 }, registry)).toBe(5)

    // Inserting into left slot: start, after s1 (before l2), and end
    expect(planBlockInsert(blocks, { parent: 'c1', slot: 'left', index: 0 }, registry)).toBe(1)
    expect(planBlockInsert(blocks, { parent: 'c1', slot: 'left', index: 1 }, registry)).toBe(3)
    expect(planBlockInsert(blocks, { parent: 'c1', slot: 'left', index: 2 }, registry)).toBe(4)

    // Empty right slot inserts right after preceding non-empty left slot's subtree
    expect(planBlockInsert(blocks, { parent: 'c1', slot: 'right', index: 0 }, registry)).toBe(4)

    // Empty container inserts right after itself
    expect(planBlockInsert([{ id: 'c1', blockType: 'columns' }], { parent: 'c1', slot: 'left', index: 0 }, registry)).toBe(1)
    expect(planBlockInsert(blocks, { parent: 'missing', slot: 'left', index: 0 }, registry)).toBeNull()
    expect(planBlockInsert(blocks, { parent: 'c1', slot: 'unknown', index: 0 }, registry)).toBeNull()
  })
})

describe('planSubtreeRemoval and getDescendantIndices', () => {
  const blocks: Pick<TreeRow, 'id' | 'parent'>[] = [
    { id: 'c1', parent: null },
    { id: 's1', parent: 'c1' },
    { id: 'g1', parent: 's1' },
    { id: 'l2', parent: 'c1' },
    { id: 'solo', parent: null },
  ]

  it('collects a container and all nested descendants sorted highest index first', () => {
    expect(planSubtreeRemoval(blocks, 0)).toEqual([3, 2, 1, 0])
    expect(planSubtreeRemoval(blocks, 1)).toEqual([2, 1])
    expect(planSubtreeRemoval(blocks, 4)).toEqual([4])
    expect(planSubtreeRemoval(blocks, -1)).toEqual([])
    expect(planSubtreeRemoval(blocks, 99)).toEqual([])
    expect([...getDescendantIndices(blocks, 0)].sort((a, b) => a - b)).toEqual([0, 1, 2, 3])
  })

  it('handles parent cycles without looping forever', () => {
    const cyclic = [
      { id: 'a', parent: 'b' },
      { id: 'b', parent: 'a' },
      { id: 'c', parent: 'a' },
    ]
    expect(planSubtreeRemoval(cyclic, 0)).toEqual([2, 1, 0])
  })
})

describe('resolvePointerDropTarget', () => {
  const rect = (top: number, bottom: number, left = 0, right = 400) => ({
    top,
    bottom,
    left,
    right,
    width: right - left,
    height: bottom - top,
  })

  const blocks: BlockTreeItem[] = [
    { id: 't1', blockType: 'richText' },
    { id: 'c1', blockType: 'columns' },
    { id: 'l1', blockType: 'stats', parent: 'c1', slot: 'left' },
    { id: 'b1', blockType: 'banner' },
    { id: 'k1', blockType: 'card', parent: 'c1', slot: 'right' },
  ]

  const makeDroppables = (activeIndex: number, collapsedC1 = false): DroppableNodeInfo[] => {
    const dragged = getDescendantIndices(blocks, activeIndex)
    const nodes: DroppableNodeInfo[] = [
      {
        id: 'slot:root',
        kind: 'slot',
        parent: null,
        slot: null,
        childCount: 3,
        depth: -1,
        isSelfOrDescendant: false,
        rect: rect(0, 500),
      },
      {
        id: 'block:0',
        kind: 'block',
        rowIndex: 0,
        parent: null,
        slot: null,
        siblingIndex: 0,
        depth: 0,
        isSelfOrDescendant: dragged.has(0),
        containerId: 't1',
        isCollapsedContainer: false,
        rect: rect(10, 90),
      },
      {
        id: 'block:1',
        kind: 'block',
        rowIndex: 1,
        parent: null,
        slot: null,
        siblingIndex: 1,
        depth: 0,
        isSelfOrDescendant: dragged.has(1),
        containerId: 'c1',
        isCollapsedContainer: collapsedC1,
        rect: rect(100, collapsedC1 ? 144 : 340),
      },
      {
        id: 'block:3',
        kind: 'block',
        rowIndex: 3,
        parent: null,
        slot: null,
        siblingIndex: 2,
        depth: 0,
        isSelfOrDescendant: dragged.has(3),
        containerId: 'b1',
        isCollapsedContainer: false,
        rect: rect(360, 420),
      },
    ]
    if (!collapsedC1) {
      nodes.push(
        {
          id: 'slot:c1:left',
          kind: 'slot',
          parent: 'c1',
          slot: 'left',
          childCount: 1,
          depth: 1,
          isSelfOrDescendant: dragged.has(1),
          rect: rect(150, 240, 12, 388),
        },
        {
          id: 'block:2',
          kind: 'block',
          rowIndex: 2,
          parent: 'c1',
          slot: 'left',
          siblingIndex: 0,
          depth: 2,
          isSelfOrDescendant: dragged.has(2),
          containerId: 'l1',
          isCollapsedContainer: false,
          rect: rect(170, 220, 20, 380),
        },
        {
          id: 'slot:c1:right',
          kind: 'slot',
          parent: 'c1',
          slot: 'right',
          childCount: 1,
          depth: 1,
          isSelfOrDescendant: dragged.has(1),
          rect: rect(250, 330, 12, 388),
        },
      )
    }
    return nodes
  }

  it('resolves top/bottom halves of blocks, gaps without flicker, and nested slots by depth', () => {
    // Dragging t1 (index 0)
    const droppables = makeDroppables(0)

    // Hovering over self returns no target (blocks falling through to root)
    expect(resolvePointerDropTarget({ x: 100, y: 50 }, droppables, blocks, 0, registry)).toEqual({
      overId: 'block:0',
      target: null,
      hoveredCollapsedContainerId: null,
    })

    // Upper half of block:2 inside c1.left -> insert before l1 in c1.left
    expect(resolvePointerDropTarget({ x: 100, y: 180 }, droppables, blocks, 0, registry)?.target).toEqual({
      parent: 'c1',
      slot: 'left',
      index: 0,
    })

    // Lower half of block:2 inside c1.left -> insert after l1 in c1.left
    expect(resolvePointerDropTarget({ x: 100, y: 210 }, droppables, blocks, 0, registry)?.target).toEqual({
      parent: 'c1',
      slot: 'left',
      index: 1,
    })

    // Empty lower padding of slot:c1:left (y=235) -> still index 1 (no jump)
    expect(resolvePointerDropTarget({ x: 100, y: 235 }, droppables, blocks, 0, registry)?.target).toEqual({
      parent: 'c1',
      slot: 'left',
      index: 1,
    })

    // Gap between c1 (bottom 340) and b1 (top 360) -> root index 2
    expect(resolvePointerDropTarget({ x: 100, y: 350 }, droppables, blocks, 0, registry)?.target).toEqual({
      parent: null,
      slot: null,
      index: 2,
    })

    // Below last root block -> root index 3
    expect(resolvePointerDropTarget({ x: 100, y: 450 }, droppables, blocks, 0, registry)?.target).toEqual({
      parent: null,
      slot: null,
      index: 3,
    })
  })

  it('lets topLevel blocks pass over disallowed slots to target the outer container', () => {
    // Dragging b1 (banner, topLevel only, index 3) over c1.left falls through to block:1 (c1)
    const droppables = makeDroppables(3)
    const resolved = resolvePointerDropTarget({ x: 100, y: 180 }, droppables, blocks, 3, registry)
    expect(resolved).toEqual({
      overId: 'block:1',
      target: { parent: null, slot: null, index: 1 },
      hoveredCollapsedContainerId: null,
    })
  })

  it('prevents dropping a container into itself or its own slots', () => {
    const droppables = makeDroppables(1)
    expect(resolvePointerDropTarget({ x: 100, y: 180 }, droppables, blocks, 1, registry)).toEqual({
      overId: 'block:2',
      target: null,
      hoveredCollapsedContainerId: null,
    })
    expect(resolvePointerDropTarget({ x: 100, y: 280 }, droppables, blocks, 1, registry)).toEqual({
      overId: 'slot:c1:right',
      target: null,
      hoveredCollapsedContainerId: null,
    })
  })

  it('reports hoveredCollapsedContainerId when hovering a collapsed container that accepts the dragged block', () => {
    // Dragging t1 (index 0) over collapsed c1
    const droppables = makeDroppables(0, true)
    const resolved = resolvePointerDropTarget({ x: 100, y: 130 }, droppables, blocks, 0, registry)
    expect(resolved).toEqual({
      overId: 'block:1',
      target: { parent: null, slot: null, index: 2 },
      hoveredCollapsedContainerId: 'c1',
    })

    // Dragging k1 (slotOnly card, index 4) over collapsed c1: cannot drop at root, still triggers auto-expand
    const slotOnlyDroppables = makeDroppables(4, true)
    expect(resolvePointerDropTarget({ x: 100, y: 120 }, slotOnlyDroppables, blocks, 4, registry)).toEqual({
      overId: 'block:1',
      target: null,
      hoveredCollapsedContainerId: 'c1',
    })
  })
})
