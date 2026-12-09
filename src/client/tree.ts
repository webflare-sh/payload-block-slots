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
