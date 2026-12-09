export type Placement = 'any' | 'topLevel' | 'slotOnly'

export type StaticLabel = string | Record<string, string>

export type SlotConfig = {
  accepts?: readonly string[]
  label?: StaticLabel
}

export type BlockSlotsConfig = {
  slots?: Record<string, SlotConfig>
  placement?: Placement
}

export type BlockSlotRegistry = Record<string, BlockSlotsConfig>

export type BlockTreeItem = {
  id?: string | null
  blockType: string
  parent?: string | null
  slot?: string | null
}

export type BlockTreeErrorCode =
  | 'duplicateId'
  | 'parentWithoutSlot'
  | 'slotWithoutParent'
  | 'parentNotFound'
  | 'unknownSlot'
  | 'childNotAccepted'
  | 'topLevelOnly'
  | 'slotOnly'
  | 'cycle'

export type BlockTreeError = {
  index: number
  code: BlockTreeErrorCode
  blockType: string
  parent?: string
  slot?: string
  parentBlockType?: string
}

export type BlockTreeNode<T extends BlockTreeItem = BlockTreeItem> = {
  block: T
  slots: Record<string, BlockTreeNode<T>[]>
}

const normalize = (value?: string | null): string | null =>
  typeof value === 'string' && value.trim() ? value : null

const getBlockConfig = (registry: BlockSlotRegistry, blockType: string): BlockSlotsConfig | undefined =>
  Object.hasOwn(registry, blockType) ? registry[blockType] : undefined

const getSlotConfig = (registry: BlockSlotRegistry, blockType: string, slot: string): SlotConfig | undefined => {
  const slots = getBlockConfig(registry, blockType)?.slots
  return slots && Object.hasOwn(slots, slot) ? slots[slot] : undefined
}

const getPlacement = (registry: BlockSlotRegistry, blockType: string): Placement =>
  getBlockConfig(registry, blockType)?.placement ?? 'any'

export function getSlotNames(registry: BlockSlotRegistry, blockType: string): string[] {
  const slots = getBlockConfig(registry, blockType)?.slots
  return slots ? Object.keys(slots) : []
}

const hasParentCycle = (
  selfId: string | null,
  parentId: string,
  getParent: (id: string) => string | null,
): boolean => {
  const seen = new Set<string>()
  if (selfId) seen.add(selfId)
  let cur: string | null = parentId
  while (cur) {
    if (seen.has(cur)) return true
    seen.add(cur)
    cur = getParent(cur)
  }
  return false
}

export function validateBlockTree(
  blocks: readonly BlockTreeItem[],
  registry: BlockSlotRegistry,
): BlockTreeError[] {
  const byId = new Map<string, BlockTreeItem>()
  const errors: BlockTreeError[] = []

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]
    if (!block) continue
    const id = normalize(block.id)
    if (!id) continue
    if (byId.has(id)) {
      errors.push({ index, code: 'duplicateId', blockType: block.blockType })
    } else {
      byId.set(id, block)
    }
  }

  const getParent = (id: string) => normalize(byId.get(id)?.parent)

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]
    if (!block) continue
    const parent = normalize(block.parent)
    const slot = normalize(block.slot)
    const placement = getPlacement(registry, block.blockType)

    if (!parent) {
      if (slot) {
        errors.push({ index, code: 'slotWithoutParent', blockType: block.blockType, slot })
      } else if (placement === 'slotOnly') {
        errors.push({ index, code: 'slotOnly', blockType: block.blockType })
      }
      continue
    }
    if (!slot) {
      errors.push({ index, code: 'parentWithoutSlot', blockType: block.blockType, parent })
      continue
    }

    if (placement === 'topLevel') {
      errors.push({ index, code: 'topLevelOnly', blockType: block.blockType, parent, slot })
      continue
    }

    const parentBlock = byId.get(parent)
    if (!parentBlock) {
      errors.push({ index, code: 'parentNotFound', blockType: block.blockType, parent, slot })
      continue
    }

    const slotConfig = getSlotConfig(registry, parentBlock.blockType, slot)
    if (!slotConfig) {
      errors.push({
        index,
        code: 'unknownSlot',
        blockType: block.blockType,
        parent,
        slot,
        parentBlockType: parentBlock.blockType,
      })
      continue
    }

    if (slotConfig.accepts && !slotConfig.accepts.includes(block.blockType)) {
      errors.push({
        index,
        code: 'childNotAccepted',
        blockType: block.blockType,
        parent,
        slot,
        parentBlockType: parentBlock.blockType,
      })
      continue
    }

    if (hasParentCycle(normalize(block.id), parent, getParent)) {
      errors.push({ index, code: 'cycle', blockType: block.blockType, parent, slot })
    }
  }

  return errors
}

export function buildBlockTree<T extends BlockTreeItem>(
  blocks: readonly T[] | null | undefined,
  registry: BlockSlotRegistry,
): BlockTreeNode<T>[] {
  if (!Array.isArray(blocks)) return []

  const byId = new Map<string, BlockTreeNode<T>>()
  const nodes: BlockTreeNode<T>[] = []

  for (const block of blocks) {
    if (!block) continue
    const id = normalize(block.id)
    if (id && byId.has(id)) continue
    const node: BlockTreeNode<T> = { block, slots: {} }
    if (id) byId.set(id, node)
    nodes.push(node)
  }

  const getParent = (id: string) => normalize(byId.get(id)?.block.parent)

  const roots: BlockTreeNode<T>[] = []
  for (const node of nodes) {
    const { block } = node
    const parent = normalize(block.parent)
    const slot = normalize(block.slot)
    const placement = getPlacement(registry, block.blockType)

    if (!parent && !slot) {
      if (placement === 'slotOnly') continue
      roots.push(node)
      continue
    }
    if (!parent || !slot) continue
    if (placement === 'topLevel') continue

    const parentNode = byId.get(parent)
    if (!parentNode) continue

    const slotConfig = getSlotConfig(registry, parentNode.block.blockType, slot)
    if (!slotConfig) continue
    if (slotConfig.accepts && !slotConfig.accepts.includes(block.blockType)) continue

    if (hasParentCycle(normalize(block.id), parent, getParent)) continue

    let children = Object.hasOwn(parentNode.slots, slot) ? parentNode.slots[slot] : undefined
    if (!children) {
      children = []
      parentNode.slots[slot] = children
    }
    children.push(node)
  }

  return roots
}
