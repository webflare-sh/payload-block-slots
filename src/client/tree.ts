'use client'

import {
  buildBlockTree,
  getSlotNames,
  validateBlockTree,
  type BlockSlotRegistry,
  type BlockTreeError,
  type BlockTreeItem,
  type BlockTreeNode,
} from '../core.js'

export type TreeRow = BlockTreeItem & { index: number; blockName?: string | null; serverError?: string | null }
export type AdminBlockTree<T extends TreeRow = TreeRow> = {
  roots: BlockTreeNode<T>[]
  detached: T[]
  errors: BlockTreeError[]
}
export type DropTarget =
  | { parent: null; slot: null; index: number }
  | { parent: string; slot: string; index: number }
export type MoveStep = { from: number; to: number }
export type BlockMovePlan = { moves: MoveStep[]; movedToIndex: number }
export type DuplicateStep =
  | { type: 'duplicate'; rowIndex: number }
  | { type: 'move'; from: number; to: number }
export type DuplicateCopy = { index: number; parentCopyIndex: number | null; blockType: string }
export type BlockDuplicatePlan = { steps: DuplicateStep[]; copies: DuplicateCopy[]; count: number }
export type PendingDuplicate = {
  previousIds: readonly string[]
  expectedLength: number
  copies: readonly DuplicateCopy[]
}
export type DuplicateOutcome =
  | { status: 'waiting' }
  | { status: 'ready'; parentUpdates: Array<{ index: number; parentId: string }> }
  | { status: 'failed'; rollbackIndices: number[] }

type IndexedRow = BlockTreeItem & { index: number }

const normalize = (value?: string | null): string | null =>
  typeof value === 'string' && value.trim() ? value : null

export function buildAdminBlockTree<T extends TreeRow>(
  rows: readonly T[],
  registry: BlockSlotRegistry,
): AdminBlockTree<T> {
  const roots = buildBlockTree(rows, registry)
  const visited = new Set<number>()
  const visit = (node: BlockTreeNode<T>) => {
    visited.add(node.block.index)
    for (const children of Object.values(node.slots)) children.forEach(visit)
  }
  roots.forEach(visit)
  return {
    roots,
    detached: rows.filter((row) => !visited.has(row.index)),
    errors: validateBlockTree(rows, registry),
  }
}

export function canDropBlock(
  blocks: readonly BlockTreeItem[],
  movedIndex: number,
  target: DropTarget,
  registry: BlockSlotRegistry,
): boolean {
  if (movedIndex < 0 || movedIndex >= blocks.length) return false
  if (target.parent === null ? target.slot !== null : !normalize(target.parent) || !normalize(target.slot)) {
    return false
  }

  const next = blocks.map((b, i) => (i === movedIndex ? { ...b, parent: target.parent, slot: target.slot } : b))
  const invalid = new Set(validateBlockTree(next, registry).map((e) => e.index))
  if (invalid.has(movedIndex)) return false
  if (target.parent === null) return true

  const byId = new Map<string, { index: number; parent: string | null }>()
  next.forEach((b, index) => {
    const id = normalize(b.id)
    if (id && !byId.has(id)) byId.set(id, { index, parent: normalize(b.parent) })
  })
  for (let cur = byId.get(target.parent); cur; cur = cur.parent ? byId.get(cur.parent) : undefined) {
    if (invalid.has(cur.index)) return false
    if (!cur.parent) return true
  }
  return false
}

const findNode = (nodes: readonly BlockTreeNode<IndexedRow>[], id: string): BlockTreeNode<IndexedRow> | undefined => {
  for (const node of nodes) {
    if (normalize(node.block.id) === id) return node
    for (const children of Object.values(node.slots)) {
      const found = findNode(children, id)
      if (found) return found
    }
  }
}

export function planBlockMove(
  blocks: readonly BlockTreeItem[],
  movedIndex: number,
  target: DropTarget,
  registry: BlockSlotRegistry,
): BlockMovePlan | null {
  if (!canDropBlock(blocks, movedIndex, target, registry)) return null

  const moved = blocks[movedIndex]!
  const sameList = normalize(moved.parent) === target.parent && normalize(moved.slot) === target.slot
  const nextRows: IndexedRow[] = blocks.map((b, index) =>
    index === movedIndex ? { ...b, index, parent: target.parent, slot: target.slot } : { ...b, index },
  )
  const roots = buildBlockTree(nextRows, registry)
  const targetList = target.parent === null ? roots : findNode(roots, target.parent)?.slots[target.slot]
  if (!targetList) return null

  const curPos = targetList.findIndex((n) => n.block.index === movedIndex)
  if (curPos === -1) return null
  const [node] = targetList.splice(curPos, 1)
  const insertAt = sameList && curPos < target.index ? target.index - 1 : target.index
  targetList.splice(Math.max(0, Math.min(insertAt, targetList.length)), 0, node!)

  const order: number[] = []
  const visited = new Set<number>()
  const visit = (n: BlockTreeNode<IndexedRow>) => {
    visited.add(n.block.index)
    order.push(n.block.index)
    for (const slot of getSlotNames(registry, n.block.blockType)) {
      for (const child of n.slots[slot] ?? []) visit(child)
    }
  }
  roots.forEach(visit)
  for (let i = 0; i < blocks.length; i++) {
    if (!visited.has(i)) order.push(i)
  }

  const current = order.map((_, i) => i)
  const moves: MoveStep[] = []
  for (let i = 0; i < order.length; i++) {
    const from = current.indexOf(order[i]!)
    if (from !== i) {
      moves.push({ from, to: i })
      current.splice(i, 0, current.splice(from, 1)[0]!)
    }
  }

  if (moves.length === 0 && sameList) return null
  return { moves, movedToIndex: order.indexOf(movedIndex) }
}

const findNodeByIndex = (
  nodes: readonly BlockTreeNode<IndexedRow>[],
  index: number,
): BlockTreeNode<IndexedRow> | undefined => {
  for (const node of nodes) {
    if (node.block.index === index) return node
    for (const children of Object.values(node.slots)) {
      const found = findNodeByIndex(children, index)
      if (found) return found
    }
  }
}

export function planBlockDuplicate(
  blocks: readonly BlockTreeItem[],
  index: number,
  registry: BlockSlotRegistry,
): BlockDuplicatePlan | null {
  if (index < 0 || index >= blocks.length) return null
  const target = blocks[index]
  if (!target || !normalize(target.id)) return null

  const indexed: IndexedRow[] = blocks.map((b, i) => ({ ...b, index: i }))
  const roots = buildBlockTree(indexed, registry)
  const targetNode = findNodeByIndex(roots, index)
  if (!targetNode) return null

  const descendantIndices: number[] = []
  const collectDescendants = (node: BlockTreeNode<IndexedRow>) => {
    for (const children of Object.values(node.slots)) {
      for (const child of children) {
        descendantIndices.push(child.block.index)
        collectDescendants(child)
      }
    }
  }
  collectDescendants(targetNode)
  descendantIndices.sort((a, b) => a - b)

  type SimEntry = { origIndex: number; isCopy: boolean }
  const origEntries: SimEntry[] = blocks.map((_, i) => ({ origIndex: i, isCopy: false }))
  const sim: SimEntry[] = [...origEntries]
  const steps: DuplicateStep[] = []
  const copyEntries: SimEntry[] = []

  const containerCopy: SimEntry = { origIndex: index, isCopy: true }
  steps.push({ type: 'duplicate', rowIndex: index })
  sim.splice(index + 1, 0, containerCopy)
  copyEntries.push(containerCopy)
  let lastCopy = containerCopy

  for (const descIndex of descendantIndices) {
    const origPos = sim.indexOf(origEntries[descIndex]!)
    const copy: SimEntry = { origIndex: descIndex, isCopy: true }
    steps.push({ type: 'duplicate', rowIndex: origPos })
    sim.splice(origPos + 1, 0, copy)
    copyEntries.push(copy)

    const from = origPos + 1
    const anchor = sim.indexOf(lastCopy)
    const to = from < anchor ? anchor : anchor + 1
    if (from !== to) {
      steps.push({ type: 'move', from, to })
      sim.splice(from, 1)
      sim.splice(to, 0, copy)
    }
    lastCopy = copy
  }

  const copyFinalIndexByOrigId = new Map<string, number>()
  for (const entry of copyEntries) {
    const origId = normalize(blocks[entry.origIndex]?.id)
    if (origId) copyFinalIndexByOrigId.set(origId, sim.indexOf(entry))
  }

  const copies: DuplicateCopy[] = copyEntries.map((entry, k) => {
    const orig = blocks[entry.origIndex]!
    const finalIndex = sim.indexOf(entry)
    if (k === 0) {
      return { index: finalIndex, parentCopyIndex: null, blockType: orig.blockType }
    }
    const parentId = normalize(orig.parent)
    const parentCopyIndex = parentId ? (copyFinalIndexByOrigId.get(parentId) ?? null) : null
    return { index: finalIndex, parentCopyIndex, blockType: orig.blockType }
  })

  return { steps, copies, count: copies.length }
}

export function resolveDuplicate(
  rows: readonly Pick<TreeRow, 'id' | 'blockType'>[],
  pending: PendingDuplicate,
): DuplicateOutcome {
  const previous = new Set(pending.previousIds)
  const added: number[] = []
  rows.forEach((row, index) => {
    const id = normalize(row.id)
    if (id && !previous.has(id)) added.push(index)
  })
  // The duplicate dispatches have not reached the rows yet
  if (added.length === 0 && rows.length === pending.expectedLength - pending.copies.length) return { status: 'waiting' }

  const failed: DuplicateOutcome = { status: 'failed', rollbackIndices: [...added].reverse() }
  if (rows.length !== pending.expectedLength || added.length !== pending.copies.length) return failed
  if (!pending.copies.every((copy) => rows[copy.index]?.blockType === copy.blockType)) return failed
  if (!pending.copies.every((copy) => added.includes(copy.index))) return failed

  const parentUpdates: Array<{ index: number; parentId: string }> = []
  for (const copy of pending.copies) {
    if (copy.parentCopyIndex === null) continue
    const parentId = normalize(rows[copy.parentCopyIndex]?.id)
    if (!parentId) return failed
    parentUpdates.push({ index: copy.index, parentId })
  }
  return { status: 'ready', parentUpdates }
}
