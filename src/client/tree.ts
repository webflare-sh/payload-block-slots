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
export type DeepCopyEntry = {
  /** Index of the source row in the flat blocks array. */
  sourceIndex: number
  /** Position (in `copies`) of the copy that becomes this copy's parent; `null` keeps the source's parent and slot. */
  parentCopy: number | null
  blockType: string
}
export type DeepCopyPlan = {
  /** Copies are inserted as one contiguous run starting at this index (directly after the source container). */
  insertAt: number
  /** The container first, then its descendants in their original array order. */
  copies: DeepCopyEntry[]
}
/** Minimal shape of a Payload form field state entry the copy needs to know about. */
export type FormFieldStateLike = {
  value?: unknown
  initialValue?: unknown
  rows?: unknown
  [key: string]: unknown
}
export type CopiedRow = {
  rowIndex: number
  id: string
  blockType: string
  parent: string | null
  slot: string | null
  subFieldState: Record<string, FormFieldStateLike>
}
export type PendingDeepCopy = {
  previousLength: number
  insertAt: number
  rows: ReadonlyArray<Pick<CopiedRow, 'id' | 'blockType' | 'parent' | 'slot'>>
}
export type CascadeRemovalPlan = {
  /** IDs of the rows that vanished between the two snapshots. */
  removedIds: string[]
  /** Indices (in the current rows) of the orphaned descendants, highest first so REMOVE_ROW stays valid. */
  rowIndices: number[]
}
export type DeepCopyOutcome =
  | { status: 'waiting' }
  | { status: 'ready' }
  | { status: 'failed'; rollbackIndices: number[] }
export type DropRect = {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}
export type DroppableNodeInfo =
  | {
      id: string
      kind: 'block'
      rowIndex: number
      parent: string | null
      slot: string | null
      siblingIndex: number
      depth: number
      isSelfOrDescendant: boolean
      containerId: string | null
      isCollapsedContainer: boolean
      rect: DropRect
    }
  | {
      id: string
      kind: 'slot'
      parent: string | null
      slot: string | null
      childCount: number
      depth: number
      isSelfOrDescendant: boolean
      rect: DropRect
    }
export type ResolvedDrop = {
  overId: string
  target: DropTarget | null
  hoveredCollapsedContainerId: string | null
}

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

export function planDeepCopy(
  blocks: readonly BlockTreeItem[],
  index: number,
  registry: BlockSlotRegistry,
): DeepCopyPlan | null {
  if (index < 0 || index >= blocks.length) return null
  const target = blocks[index]
  if (!target || !normalize(target.id)) return null

  const indexed: IndexedRow[] = blocks.map((b, i) => ({ ...b, index: i }))
  const targetNode = findNodeByIndex(buildBlockTree(indexed, registry), index)
  if (!targetNode) return null

  const descendants: IndexedRow[] = []
  const collect = (node: BlockTreeNode<IndexedRow>) => {
    for (const children of Object.values(node.slots)) {
      for (const child of children) {
        descendants.push(child.block)
        collect(child)
      }
    }
  }
  collect(targetNode)
  descendants.sort((a, b) => a.index - b.index)

  const sources = [targetNode.block, ...descendants]
  const copyPositionById = new Map<string, number>()
  sources.forEach((row, k) => {
    const id = normalize(row.id)
    if (id) copyPositionById.set(id, k)
  })

  return {
    insertAt: index + 1,
    copies: sources.map((row, k) => ({
      sourceIndex: row.index,
      parentCopy: k === 0 ? null : (copyPositionById.get(normalize(row.parent) ?? '') ?? null),
      blockType: row.blockType,
    })),
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const isReactNode = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && typeof (value as { $$typeof?: unknown }).$$typeof === 'symbol'

/** Deep copy of plain data; React elements and lazy references are dropped, other instances (Date, File) are kept. */
export function copyPlainData<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.filter((item) => !isReactNode(item)).map((item) => copyPlainData(item)) as T
  }
  if (!isPlainObject(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isReactNode(entry)) continue
    out[key] = copyPlainData(entry)
  }
  return out as T
}

// Server-rendered components, render bookkeeping and stale errors must not travel with a copy.
const DROPPED_FIELD_KEYS = ['customComponents', 'lastRenderedPath', 'errorMessage', 'errorPaths'] as const

const copyFieldState = (state: FormFieldStateLike): FormFieldStateLike => {
  const copy = copyPlainData(state)
  for (const key of DROPPED_FIELD_KEYS) delete copy[key]
  if (copy.valid === false) delete copy.valid
  return copy
}

const setValue = (state: FormFieldStateLike | undefined, value: unknown): FormFieldStateLike => ({
  ...(state ?? {}),
  value,
  initialValue: value,
})

/**
 * Builds the sub-field states for every copy of a deep copy plan from the current form state.
 * Every copy (and every nested array/blocks row inside it) gets a fresh ID from `createId`;
 * descendants point at the fresh ID of their copied parent, so no remapping is needed afterwards.
 */
export function buildCopiedRows(
  fields: Readonly<Record<string, FormFieldStateLike | undefined>>,
  path: string,
  plan: DeepCopyPlan,
  createId: () => string,
): CopiedRow[] {
  const ids = plan.copies.map(() => createId())
  return plan.copies.map((entry, k) => {
    const prefix = `${path}.${entry.sourceIndex}.`
    const subFieldState: Record<string, FormFieldStateLike> = {}
    for (const [key, state] of Object.entries(fields)) {
      if (state && key.startsWith(prefix)) subFieldState[key.slice(prefix.length)] = copyFieldState(state)
    }

    // Nested array/blocks rows inside the copied block need their own fresh IDs.
    for (const key of Object.keys(subFieldState).filter((key) => key.endsWith('.id'))) {
      if (normalize(str(subFieldState[key]?.value)) === null) continue
      const nestedId = createId()
      subFieldState[key] = setValue(subFieldState[key], nestedId)
      const segments = key.split('.')
      const rowIndex = Number(segments[segments.length - 2])
      const parentKey = segments.slice(0, -2).join('.')
      const parentRows = subFieldState[parentKey]?.rows
      if (Number.isInteger(rowIndex) && Array.isArray(parentRows) && isPlainObject(parentRows[rowIndex])) {
        parentRows[rowIndex] = { ...parentRows[rowIndex], id: nestedId }
      }
    }

    const id = ids[k]!
    subFieldState.id = setValue(subFieldState.id, id)
    let parent = normalize(str(subFieldState.parent?.value))
    if (entry.parentCopy !== null) {
      parent = ids[entry.parentCopy] ?? null
      subFieldState.parent = setValue(subFieldState.parent, parent)
    }
    const slot = normalize(str(subFieldState.slot?.value))
    return { rowIndex: plan.insertAt + k, id, blockType: entry.blockType, parent, slot, subFieldState }
  })
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/**
 * Checks the rows after the copies were dispatched. Only rows that carry one of the fresh copy IDs are ever
 * rolled back, so an unexpected result can never remove an editor's existing blocks.
 */
export function resolveDeepCopy(
  rows: readonly Pick<TreeRow, 'id' | 'blockType' | 'parent' | 'slot'>[],
  pending: PendingDeepCopy,
): DeepCopyOutcome {
  const copyIds = new Set(pending.rows.map((row) => row.id))
  const present: number[] = []
  rows.forEach((row, index) => {
    const id = normalize(row.id)
    if (id && copyIds.has(id)) present.push(index)
  })
  if (present.length === 0 && rows.length === pending.previousLength) return { status: 'waiting' }

  const matches =
    rows.length === pending.previousLength + pending.rows.length &&
    pending.rows.every((expected, k) => {
      const row = rows[pending.insertAt + k]
      return (
        row !== undefined &&
        normalize(row.id) === expected.id &&
        row.blockType === expected.blockType &&
        normalize(row.parent) === normalize(expected.parent) &&
        normalize(row.slot) === normalize(expected.slot)
      )
    })
  if (matches) return { status: 'ready' }
  return { status: 'failed', rollbackIndices: present.sort((a, b) => b - a) }
}

/** 24 hex characters, the same shape as the IDs Payload generates for array and blocks rows. */
export function createRowId(): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  const time = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0').slice(-8)
  return time + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Finds the descendants that lost their container when rows were removed between two snapshots of the rows.
 * Only a pure removal counts: every current row must still be there in the same order and nothing new may
 * have appeared. Moves, duplicates, form resets and reloads change IDs or order and are ignored, and
 * rows that were already orphaned before are never touched.
 */
export function planCascadeRemoval(
  previous: readonly Pick<TreeRow, 'id' | 'parent'>[],
  current: readonly Pick<TreeRow, 'id' | 'parent'>[],
): CascadeRemovalPlan | null {
  if (previous.length === 0 || current.length === 0 || current.length >= previous.length) return null

  const currentIds: string[] = []
  for (const row of current) {
    const id = normalize(row.id)
    if (!id) return null
    currentIds.push(id)
  }
  const previousIds = previous.map((row) => normalize(row.id))

  let next = 0
  for (const id of previousIds) {
    if (next < currentIds.length && id === currentIds[next]) next++
  }
  if (next !== currentIds.length) return null

  const currentSet = new Set(currentIds)
  const removed = new Set<string>()
  for (const id of previousIds) {
    if (id && !currentSet.has(id)) removed.add(id)
  }
  if (removed.size === 0) return null
  const removedIds = [...removed]

  // Collect descendants by walking the parent references; the set keeps this safe against cycles.
  const doomed = new Set(removed)
  let grew = true
  while (grew) {
    grew = false
    for (let i = 0; i < current.length; i++) {
      const id = currentIds[i]!
      const parent = normalize(current[i]!.parent)
      if (!doomed.has(id) && parent && doomed.has(parent)) {
        doomed.add(id)
        grew = true
      }
    }
  }

  const rowIndices: number[] = []
  currentIds.forEach((id, index) => {
    if (doomed.has(id) && !removed.has(id)) rowIndices.push(index)
  })
  if (rowIndices.length === 0) return null
  return { removedIds, rowIndices: rowIndices.sort((a, b) => b - a) }
}

export function canInsertBlockType(
  blocks: readonly BlockTreeItem[],
  target: { parent: string | null; slot: string | null },
  blockType: string,
  registry: BlockSlotRegistry,
): boolean {
  if (target.parent === null ? target.slot !== null : !normalize(target.parent) || !normalize(target.slot)) {
    return false
  }
  const insertedIndex = blocks.length
  const next: BlockTreeItem[] = [...blocks, { blockType, parent: target.parent, slot: target.slot }]
  const invalid = new Set(validateBlockTree(next, registry).map((e) => e.index))
  if (invalid.has(insertedIndex)) return false
  if (target.parent === null) return true

  const byId = new Map<string, { index: number; parent: string | null }>()
  blocks.forEach((b, index) => {
    const id = normalize(b.id)
    if (id && !byId.has(id)) byId.set(id, { index, parent: normalize(b.parent) })
  })
  for (let cur = byId.get(target.parent); cur; cur = cur.parent ? byId.get(cur.parent) : undefined) {
    if (invalid.has(cur.index)) return false
    if (!cur.parent) return true
  }
  return false
}

const maxSubtreeIndex = (node: BlockTreeNode<IndexedRow>): number => {
  let max = node.block.index
  for (const children of Object.values(node.slots)) {
    for (const child of children) {
      const childMax = maxSubtreeIndex(child)
      if (childMax > max) max = childMax
    }
  }
  return max
}

export function planBlockInsert(
  blocks: readonly BlockTreeItem[],
  target: DropTarget,
  registry: BlockSlotRegistry,
): number | null {
  if (target.parent === null ? target.slot !== null : !normalize(target.parent) || !normalize(target.slot)) {
    return null
  }
  const indexed: IndexedRow[] = blocks.map((b, index) => ({ ...b, index }))
  const roots = buildBlockTree(indexed, registry)

  if (target.parent === null) {
    if (roots.length === 0) return blocks.length
    if (target.index < roots.length) return roots[Math.max(0, target.index)]!.block.index
    return maxSubtreeIndex(roots[roots.length - 1]!) + 1
  }

  const parentNode = findNode(roots, target.parent)
  if (!parentNode) return null
  const slotNames = getSlotNames(registry, parentNode.block.blockType)
  const slotPos = slotNames.indexOf(target.slot)
  if (slotPos === -1) return null

  const targetList = parentNode.slots[target.slot] ?? []
  if (target.index < targetList.length) return targetList[Math.max(0, target.index)]!.block.index
  if (targetList.length > 0) return maxSubtreeIndex(targetList[targetList.length - 1]!) + 1

  for (let i = slotPos - 1; i >= 0; i--) {
    const prev = parentNode.slots[slotNames[i]!]
    if (prev && prev.length > 0) return maxSubtreeIndex(prev[prev.length - 1]!) + 1
  }
  return parentNode.block.index + 1
}

/** Returns indices of the row and all its descendants by parent chain, highest first for sequential REMOVE_ROW. */
export function planSubtreeRemoval(
  blocks: readonly Pick<TreeRow, 'id' | 'parent'>[],
  rowIndex: number,
): number[] {
  if (rowIndex < 0 || rowIndex >= blocks.length) return []
  const indices = new Set<number>([rowIndex])
  const rootId = normalize(blocks[rowIndex]?.id)
  if (rootId) {
    const doomed = new Set<string>([rootId])
    let grew = true
    while (grew) {
      grew = false
      for (let i = 0; i < blocks.length; i++) {
        if (indices.has(i)) continue
        const parent = normalize(blocks[i]?.parent)
        if (parent && doomed.has(parent)) {
          indices.add(i)
          const id = normalize(blocks[i]?.id)
          if (id) doomed.add(id)
          grew = true
        }
      }
    }
  }
  return [...indices].sort((a, b) => b - a)
}

export function getDescendantIndices(
  blocks: readonly Pick<TreeRow, 'id' | 'parent'>[],
  rowIndex: number,
): Set<number> {
  return new Set(planSubtreeRemoval(blocks, rowIndex))
}

const containsPoint = (rect: DropRect, point: { x: number; y: number }): boolean =>
  point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom

export function resolvePointerDropTarget(
  point: { x: number; y: number },
  droppables: readonly DroppableNodeInfo[],
  blocks: readonly BlockTreeItem[],
  activeIndex: number,
  registry: BlockSlotRegistry,
): ResolvedDrop | null {
  const hits = droppables.filter((node) => containsPoint(node.rect, point))
  if (hits.length === 0) return null

  hits.sort((a, b) => {
    if (b.depth !== a.depth) return b.depth - a.depth
    if (a.kind !== b.kind) return a.kind === 'block' ? -1 : 1
    return a.rect.width * a.rect.height - b.rect.width * b.rect.height
  })

  for (const hit of hits) {
    if (hit.isSelfOrDescendant) {
      return { overId: hit.id, target: null, hoveredCollapsedContainerId: null }
    }

    if (hit.kind === 'block') {
      let collapsedId: string | null = null
      if (hit.isCollapsedContainer && hit.containerId) {
        const blockType = blocks[hit.rowIndex]?.blockType
        if (
          blockType &&
          getSlotNames(registry, blockType).some((slotName) =>
            canDropBlock(blocks, activeIndex, { parent: hit.containerId!, slot: slotName, index: 0 }, registry),
          )
        ) {
          collapsedId = hit.containerId
        }
      }

      const before = point.y < hit.rect.top + hit.rect.height / 2
      const index = before ? hit.siblingIndex : hit.siblingIndex + 1
      const candidate: DropTarget =
        hit.parent === null
          ? { parent: null, slot: null, index }
          : { parent: hit.parent, slot: hit.slot!, index }

      if (canDropBlock(blocks, activeIndex, candidate, registry)) {
        const isMove = planBlockMove(blocks, activeIndex, candidate, registry) !== null
        return { overId: hit.id, target: isMove ? candidate : null, hoveredCollapsedContainerId: collapsedId }
      }
      if (collapsedId) {
        return { overId: hit.id, target: null, hoveredCollapsedContainerId: collapsedId }
      }
      continue
    }

    const siblings = droppables
      .filter(
        (d): d is Extract<DroppableNodeInfo, { kind: 'block' }> =>
          d.kind === 'block' && d.parent === hit.parent && d.slot === hit.slot,
      )
      .sort((a, b) => a.siblingIndex - b.siblingIndex)

    let index = siblings.length
    for (const sib of siblings) {
      if (point.y < sib.rect.top + sib.rect.height / 2) {
        index = sib.siblingIndex
        break
      }
    }

    const candidate: DropTarget =
      hit.parent === null
        ? { parent: null, slot: null, index }
        : { parent: hit.parent, slot: hit.slot!, index }

    if (canDropBlock(blocks, activeIndex, candidate, registry)) {
      const isMove = planBlockMove(blocks, activeIndex, candidate, registry) !== null
      return { overId: hit.id, target: isMove ? candidate : null, hoveredCollapsedContainerId: null }
    }
  }

  return null
}
