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
