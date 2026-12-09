import { describe, expect, it } from 'bun:test'
import {
  buildBlockTree,
  getSlotNames,
  validateBlockTree,
  type BlockSlotRegistry,
  type BlockTreeItem,
} from '../src/core.js'

const registry: BlockSlotRegistry = {
  columns: { slots: { left: {}, right: {} } },
  stack: { slots: { content: {} } },
  banner: { placement: 'topLevel' },
  card: { placement: 'slotOnly' },
}

describe('getSlotNames', () => {
  it('returns slot names in declaration order and ignores missing or prototype keys', () => {
    expect(getSlotNames(registry, 'columns')).toEqual(['left', 'right'])
    expect(getSlotNames(registry, 'stack')).toEqual(['content'])
    expect(getSlotNames(registry, 'banner')).toEqual([])
    expect(getSlotNames(registry, 'unknown')).toEqual([])
    expect(getSlotNames(registry, 'toString')).toEqual([])
    expect(getSlotNames(registry, 'constructor')).toEqual([])
    expect(getSlotNames(registry, '__proto__')).toEqual([])
  })
})

describe('validateBlockTree', () => {
  it('accepts an empty list, top-level blocks and deep nesting', () => {
    expect(validateBlockTree([], registry)).toEqual([])
    expect(
      validateBlockTree(
        [
          { id: 'b1', blockType: 'banner', parent: '', slot: '   ' },
          { id: 'c1', blockType: 'columns', parent: null, slot: null },
          { id: 's1', blockType: 'stack', parent: 'c1', slot: 'left' },
          { id: 'c2', blockType: 'columns', parent: 's1', slot: 'content' },
          { id: 't1', blockType: 'richText', parent: 'c2', slot: 'right' },
          { id: 'k1', blockType: 'card', parent: 'c2', slot: 'left' },
        ],
        registry,
      ),
    ).toEqual([])
  })

  it('accepts a child appearing before its parent in the array', () => {
    expect(
      validateBlockTree(
        [
          { id: 't1', blockType: 'richText', parent: 's1', slot: 'content' },
          { id: 's1', blockType: 'stack', parent: 'c1', slot: 'left' },
          { id: 'c1', blockType: 'columns' },
        ],
        registry,
      ),
    ).toEqual([])
  })

  it('rejects duplicate block ids', () => {
    expect(
      validateBlockTree(
        [
          { id: 'a', blockType: 'columns' },
          { id: 'a', blockType: 'richText' },
        ],
        registry,
      ),
    ).toEqual([{ index: 1, code: 'duplicateId', blockType: 'richText' }])
  })

  it('rejects parent without slot and slot without parent', () => {
    expect(
      validateBlockTree(
        [
          { id: 'c1', blockType: 'columns' },
          { id: 't1', blockType: 'richText', parent: 'c1' },
          { id: 't2', blockType: 'richText', slot: 'left' },
          { id: 'k1', blockType: 'card', slot: 'left' },
        ],
        registry,
      ),
    ).toEqual([
      { index: 1, code: 'parentWithoutSlot', blockType: 'richText', parent: 'c1' },
      { index: 2, code: 'slotWithoutParent', blockType: 'richText', slot: 'left' },
      { index: 3, code: 'slotWithoutParent', blockType: 'card', slot: 'left' },
    ])
  })

  it('rejects orphaned children and references to blocks without id', () => {
    expect(
      validateBlockTree(
        [
          { blockType: 'columns' },
          { id: 't1', blockType: 'richText', parent: 'deleted-parent', slot: 'left' },
        ],
        registry,
      ),
    ).toEqual([{ index: 1, code: 'parentNotFound', blockType: 'richText', parent: 'deleted-parent', slot: 'left' }])
  })

  it('rejects unknown slots on containers, non-containers and prototype slot names', () => {
    expect(
      validateBlockTree(
        [
          { id: 'c1', blockType: 'columns' },
          { id: 't1', blockType: 'richText', parent: 'c1', slot: 'center' },
          { id: 't2', blockType: 'richText' },
          { id: 't3', blockType: 'richText', parent: 't2', slot: 'content' },
          { id: 't4', blockType: 'richText', parent: 'c1', slot: 'toString' },
          { id: 'p1', blockType: 'constructor' },
          { id: 't5', blockType: 'richText', parent: 'p1', slot: 'left' },
        ],
        registry,
      ),
    ).toEqual([
      { index: 1, code: 'unknownSlot', blockType: 'richText', parent: 'c1', slot: 'center', parentBlockType: 'columns' },
      { index: 3, code: 'unknownSlot', blockType: 'richText', parent: 't2', slot: 'content', parentBlockType: 'richText' },
      { index: 4, code: 'unknownSlot', blockType: 'richText', parent: 'c1', slot: 'toString', parentBlockType: 'columns' },
      { index: 6, code: 'unknownSlot', blockType: 'richText', parent: 'p1', slot: 'left', parentBlockType: 'constructor' },
    ])
  })

  it('rejects child block types not accepted by a slot', () => {
    const restricted: BlockSlotRegistry = {
      ...registry,
      sidebar: { slots: { body: { accepts: ['richText', 'stack'] } } },
    }
    expect(
      validateBlockTree(
        [
          { id: 'sb', blockType: 'sidebar' },
          { id: 'ok', blockType: 'richText', parent: 'sb', slot: 'body' },
          { id: 'bad', blockType: 'stats', parent: 'sb', slot: 'body' },
        ],
        restricted,
      ),
    ).toEqual([
      { index: 2, code: 'childNotAccepted', blockType: 'stats', parent: 'sb', slot: 'body', parentBlockType: 'sidebar' },
    ])
  })

  it('enforces placement rules (topLevel, slotOnly, any)', () => {
    const withExplicitAny: BlockSlotRegistry = {
      ...registry,
      note: { placement: 'any' },
    }
    expect(
      validateBlockTree(
        [
          { id: 'c1', blockType: 'columns' },
          { id: 'b1', blockType: 'banner', parent: 'c1', slot: 'left' },
          { id: 'k1', blockType: 'card' },
          { id: 'k2', blockType: 'card', parent: 'c1', slot: 'left' },
          { id: 'n1', blockType: 'note' },
          { id: 'n2', blockType: 'note', parent: 'c1', slot: 'right' },
        ],
        withExplicitAny,
      ),
    ).toEqual([
      { index: 1, code: 'topLevelOnly', blockType: 'banner', parent: 'c1', slot: 'left' },
      { index: 2, code: 'slotOnly', blockType: 'card' },
    ])
  })

  it('rejects self-cycles, multi-node cycles and chains leading into a cycle', () => {
    expect(validateBlockTree([{ id: 'a', blockType: 'columns', parent: 'a', slot: 'left' }], registry)).toEqual([
      { index: 0, code: 'cycle', blockType: 'columns', parent: 'a', slot: 'left' },
    ])

    const errors = validateBlockTree(
      [
        { id: 'a', blockType: 'columns', parent: 'c', slot: 'left' },
        { id: 'b', blockType: 'stack', parent: 'a', slot: 'left' },
        { id: 'c', blockType: 'columns', parent: 'b', slot: 'content' },
        { id: 'd', blockType: 'richText', parent: 'a', slot: 'right' },
      ],
      registry,
    )
    expect(errors.map((e) => [e.index, e.code])).toEqual([
      [0, 'cycle'],
      [1, 'cycle'],
      [2, 'cycle'],
      [3, 'cycle'],
    ])
  })
})

describe('buildBlockTree', () => {
  type TestBlock = BlockTreeItem & { label: string }

  it('builds deep nesting (columns > stack > columns), handles child before parent and preserves order', () => {
    const blocks: TestBlock[] = [
      { id: 't2', blockType: 'richText', parent: 'c2', slot: 'left', label: 'first-in-c2-left' },
      { id: 'c2', blockType: 'columns', parent: 's1', slot: 'content', label: 'inner-columns' },
      { id: 't3', blockType: 'richText', parent: 'c2', slot: 'left', label: 'second-in-c2-left' },
      { id: 'c1', blockType: 'columns', label: 'outer-columns' },
      { id: 's1', blockType: 'stack', parent: 'c1', slot: 'left', label: 'stack-in-left' },
      { id: 'r1', blockType: 'richText', parent: 'c1', slot: 'right', label: 'first-in-right' },
      { id: 'r2', blockType: 'richText', parent: 'c1', slot: 'right', label: 'second-in-right' },
      { id: 'root2', blockType: 'richText', parent: '', slot: ' ', label: 'second-root' },
    ]

    const tree = buildBlockTree(blocks, registry)
    expect(tree.map((n) => n.block.label)).toEqual(['outer-columns', 'second-root'])

    const outer = tree[0]!
    expect(outer.slots.left?.map((n) => n.block.label)).toEqual(['stack-in-left'])
    expect(outer.slots.right?.map((n) => n.block.label)).toEqual(['first-in-right', 'second-in-right'])

    const innerColumns = outer.slots.left?.[0]?.slots.content?.[0]
    expect(innerColumns?.block.label).toBe('inner-columns')
    expect(innerColumns?.slots.left?.map((n) => n.block.label)).toEqual(['first-in-c2-left', 'second-in-c2-left'])
  })

  it('drops duplicate ids, invalid parents, unknown slots, unaccepted children, placement violations and cycles without throwing', () => {
    const restricted: BlockSlotRegistry = {
      ...registry,
      narrow: { slots: { onlyText: { accepts: ['richText'] } } },
      slotContainer: { slots: { body: {} }, placement: 'slotOnly' },
    }
    const blocks: TestBlock[] = [
      { id: 'c1', blockType: 'columns', label: 'root-columns' },
      { id: 'c1', blockType: 'richText', label: 'duplicate-id' },
      { id: 'orphan', blockType: 'richText', parent: 'missing', slot: 'left', label: 'orphan' },
      { id: 'no-slot', blockType: 'richText', parent: 'c1', label: 'parent-without-slot' },
      { id: 'no-parent', blockType: 'richText', slot: 'left', label: 'slot-without-parent' },
      { id: 'bad-slot', blockType: 'richText', parent: 'c1', slot: 'nope', label: 'unknown-slot' },
      { id: 'top-in-slot', blockType: 'banner', parent: 'c1', slot: 'left', label: 'topLevel-in-slot' },
      { id: 'slot-at-root', blockType: 'card', label: 'slotOnly-at-root' },
      { id: 'sc1', blockType: 'slotContainer', label: 'slotOnly-container-at-root' },
      { id: 'sc-child', blockType: 'richText', parent: 'sc1', slot: 'body', label: 'child-of-slotOnly-root' },
      { id: 'card-ok', blockType: 'card', parent: 'c1', slot: 'right', label: 'slotOnly-in-slot' },
      { id: 'cyc-a', blockType: 'columns', parent: 'cyc-b', slot: 'left', label: 'cyc-a' },
      { id: 'cyc-b', blockType: 'columns', parent: 'cyc-a', slot: 'left', label: 'cyc-b' },
      { id: 'self', blockType: 'columns', parent: 'self', slot: 'left', label: 'self' },
      { id: 'n1', blockType: 'narrow', label: 'narrow-root' },
      { id: 'bad-type', blockType: 'stats', parent: 'n1', slot: 'onlyText', label: 'wrong-child-type' },
      { id: 'good-type', blockType: 'richText', parent: 'n1', slot: 'onlyText', label: 'good-child' },
      { blockType: 'richText', parent: 'c1', slot: 'left', label: 'idless-leaf' },
    ]

    const tree = buildBlockTree(blocks, restricted)
    expect(tree.map((n) => n.block.label)).toEqual(['root-columns', 'narrow-root'])
    expect(tree[0]?.slots.left?.map((n) => n.block.label)).toEqual(['idless-leaf'])
    expect(tree[0]?.slots.right?.map((n) => n.block.label)).toEqual(['slotOnly-in-slot'])
    expect(tree[1]?.slots.onlyText?.map((n) => n.block.label)).toEqual(['good-child'])
    expect(buildBlockTree(null, restricted)).toEqual([])
    expect(buildBlockTree(undefined, restricted)).toEqual([])
  })

  it('does not filter unknown blockTypes', () => {
    const tree = buildBlockTree(
      [
        { id: 'u1', blockType: 'futureBlock' },
        { id: 'c1', blockType: 'columns' },
        { id: 'u2', blockType: 'futureBlock', parent: 'c1', slot: 'left' },
      ],
      registry,
    )
    expect(tree.map((n) => n.block.blockType)).toEqual(['futureBlock', 'columns'])
    expect(tree[1]?.slots.left?.map((n) => n.block.blockType)).toEqual(['futureBlock'])
  })
})
