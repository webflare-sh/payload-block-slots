import type { Block, BlocksField, Config, Field, Plugin } from 'payload'
import type { BlockSlotRegistry, BlockSlotsConfig, SlotConfig } from './core.js'
import {
  createCollectionValidateHook,
  createGlobalValidateHook,
  createSlotFields,
  isTargetBlocksField,
  rememberBlockIds,
  rewriteDuplicatedParents,
} from './hooks.js'
import { TRANSLATION_NAMESPACE, translations } from './translations.js'

export type {
  BlockSlotRegistry,
  BlockSlotsConfig,
  BlockTreeError,
  BlockTreeErrorCode,
  BlockTreeItem,
  BlockTreeNode,
  Placement,
  SlotConfig,
  StaticLabel,
} from './core.js'
export { translations } from './translations.js'

export type BlockSlotsPluginOptions = {
  disabled?: boolean
}

const CLIENT_COMPONENT_PATH = '@webflare/payload-block-slots/client#BlockTree'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function sanitizeBlockSlotsConfig(raw: unknown): BlockSlotsConfig | undefined {
  if (!isRecord(raw)) return undefined
  const config: BlockSlotsConfig = {}

  if (isRecord(raw.slots)) {
    const slots: Record<string, SlotConfig> = {}
    for (const [slotName, slotRaw] of Object.entries(raw.slots)) {
      if (!isRecord(slotRaw)) continue
      const slot: SlotConfig = {}
      if (Array.isArray(slotRaw.accepts)) {
        slot.accepts = slotRaw.accepts.filter((item): item is string => typeof item === 'string')
      }
      if (typeof slotRaw.label === 'string') {
        slot.label = slotRaw.label
      } else if (isRecord(slotRaw.label)) {
        const labels: Record<string, string> = {}
        for (const [lang, text] of Object.entries(slotRaw.label)) {
          if (typeof text === 'string') labels[lang] = text
        }
        slot.label = labels
      }
      slots[slotName] = slot
    }
    config.slots = slots
  }

  if (raw.placement === 'any' || raw.placement === 'topLevel' || raw.placement === 'slotOnly') {
    config.placement = raw.placement
  }

  return config
}

function registerBlock(
  block: Block,
  registry: BlockSlotRegistry,
  blockLabels: Map<string, Block['labels']>,
): void {
  if (block.labels && !blockLabels.has(block.slug)) {
    blockLabels.set(block.slug, block.labels)
  }
  const slotConfig = isRecord(block.custom) ? sanitizeBlockSlotsConfig(block.custom.blockSlots) : undefined
  if (slotConfig && !Object.hasOwn(registry, block.slug)) {
    registry[block.slug] = slotConfig
  }
  collectBlocksFromFields(block.fields, registry, blockLabels)
}

function collectBlocksFromFields(
  fields: readonly Field[],
  registry: BlockSlotRegistry,
  blockLabels: Map<string, Block['labels']>,
): void {
  for (const field of fields) {
    switch (field.type) {
      case 'row':
      case 'collapsible':
      case 'group':
      case 'array':
        collectBlocksFromFields(field.fields, registry, blockLabels)
        break
      case 'tabs':
        for (const tab of field.tabs) {
          collectBlocksFromFields(tab.fields, registry, blockLabels)
        }
        break
      case 'blocks':
        for (const entry of field.blocks) {
          if (typeof entry !== 'string') registerBlock(entry, registry, blockLabels)
        }
        break
    }
  }
}

function findConflictingSlotField(fields: readonly Field[]): 'parent' | 'slot' | undefined {
  for (const field of fields) {
    if ('name' in field && (field.name === 'parent' || field.name === 'slot')) {
      return field.name
    }
    if (field.type === 'row' || field.type === 'collapsible') {
      const conflict = findConflictingSlotField(field.fields)
      if (conflict) return conflict
    } else if (field.type === 'group' && !('name' in field && field.name)) {
      const conflict = findConflictingSlotField(field.fields)
      if (conflict) return conflict
    } else if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        if ('name' in tab && tab.name) {
          if (tab.name === 'parent' || tab.name === 'slot') return tab.name
        } else {
          const conflict = findConflictingSlotField(tab.fields)
          if (conflict) return conflict
        }
      }
    }
  }
  return undefined
}

function appendSlotFieldsToBlock(block: Block): Block {
  const conflict = findConflictingSlotField(block.fields)
  if (conflict) {
    throw new Error(
      `[@webflare/payload-block-slots] Block "${block.slug}" already defines a field named "${conflict}".`,
    )
  }
  return {
    ...block,
    fields: [...block.fields, ...createSlotFields()],
  }
}

type TransformContext = {
  registry: BlockSlotRegistry
  disabled: boolean
  configBlockSlugsWithSlotFields: Set<string>
}

function transformBlocksField(
  field: BlocksField,
  ctx: TransformContext,
): { field: BlocksField; changed: boolean } {
  const isTarget = isTargetBlocksField(field, ctx.registry)
  let blocksChanged = false

  const nextBlocks = field.blocks.map((entry) => {
    if (typeof entry === 'string') {
      if (isTarget) ctx.configBlockSlugsWithSlotFields.add(entry)
      return entry
    }
    const inner = transformFields(entry.fields, ctx)
    let block = inner.changed ? { ...entry, fields: inner.fields } : entry
    if (isTarget) {
      block = appendSlotFieldsToBlock(block)
    }
    if (block !== entry) blocksChanged = true
    return block
  })

  if (!isTarget) {
    if (!blocksChanged) return { field, changed: false }
    return { field: { ...field, blocks: nextBlocks }, changed: true }
  }

  if (ctx.disabled) {
    if (!blocksChanged) return { field, changed: false }
    return { field: { ...field, blocks: nextBlocks }, changed: true }
  }

  const nextField: BlocksField = {
    ...field,
    blocks: blocksChanged ? nextBlocks : field.blocks,
    admin: {
      ...field.admin,
      isSortable: false,
      components: {
        ...field.admin?.components,
        beforeInput: [
          ...(field.admin?.components?.beforeInput ?? []),
          {
            path: CLIENT_COMPONENT_PATH,
            clientProps: { registry: ctx.registry },
          },
        ],
      },
    },
    hooks: {
      ...field.hooks,
      beforeDuplicate: [...(field.hooks?.beforeDuplicate ?? []), rememberBlockIds],
      beforeValidate: [...(field.hooks?.beforeValidate ?? []), rewriteDuplicatedParents],
    },
  }
  return { field: nextField, changed: true }
}

function transformFields(
  fields: readonly Field[],
  ctx: TransformContext,
): { fields: Field[]; changed: boolean } {
  let changed = false
  const nextFields = fields.map((field): Field => {
    switch (field.type) {
      case 'row':
      case 'collapsible':
      case 'group':
      case 'array': {
        const inner = transformFields(field.fields, ctx)
        if (!inner.changed) return field
        changed = true
        return { ...field, fields: inner.fields }
      }
      case 'tabs': {
        let tabsChanged = false
        const nextTabs = field.tabs.map((tab) => {
          const inner = transformFields(tab.fields, ctx)
          if (!inner.changed) return tab
          tabsChanged = true
          return { ...tab, fields: inner.fields }
        })
        if (!tabsChanged) return field
        changed = true
        return { ...field, tabs: nextTabs }
      }
      case 'blocks': {
        const result = transformBlocksField(field, ctx)
        if (result.changed) changed = true
        return result.field
      }
      default:
        return field
    }
  })
  return { fields: changed ? nextFields : (fields as Field[]), changed }
}

function hasTargetField(
  fields: readonly Field[],
  configBlocks: ReadonlyMap<string, Block>,
  registry: BlockSlotRegistry,
  visitedSlugs = new Set<string>(),
): boolean {
  for (const field of fields) {
    switch (field.type) {
      case 'row':
      case 'collapsible':
      case 'group':
      case 'array':
        if (hasTargetField(field.fields, configBlocks, registry, visitedSlugs)) return true
        break
      case 'tabs':
        for (const tab of field.tabs) {
          if (hasTargetField(tab.fields, configBlocks, registry, visitedSlugs)) return true
        }
        break
      case 'blocks':
        if (isTargetBlocksField(field, registry)) return true
        for (const entry of field.blocks) {
          if (typeof entry === 'string') {
            if (visitedSlugs.has(entry)) continue
            visitedSlugs.add(entry)
            const block = configBlocks.get(entry)
            if (block && hasTargetField(block.fields, configBlocks, registry, visitedSlugs)) return true
          } else if (hasTargetField(entry.fields, configBlocks, registry, visitedSlugs)) {
            return true
          }
        }
        break
    }
  }
  return false
}

function mergeTranslations(existing: Config['i18n']): NonNullable<Config['i18n']> {
  const existingTranslations = (existing?.translations ?? {}) as Record<string, Record<string, unknown>>
  const merged: Record<string, Record<string, unknown>> = { ...existingTranslations }

  for (const [lang, pluginNamespaces] of Object.entries(translations)) {
    const existingLang = existingTranslations[lang] ?? {}
    const existingNs = isRecord(existingLang[TRANSLATION_NAMESPACE])
      ? existingLang[TRANSLATION_NAMESPACE]
      : {}
    const userOverrides: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(existingNs)) {
      if (value !== undefined) userOverrides[key] = value
    }
    merged[lang] = {
      ...existingLang,
      [TRANSLATION_NAMESPACE]: {
        ...pluginNamespaces[TRANSLATION_NAMESPACE],
        ...userOverrides,
      },
    }
  }

  return {
    ...existing,
    translations: merged as NonNullable<Config['i18n']>['translations'],
  }
}

export function blockSlotsPlugin(options: BlockSlotsPluginOptions = {}): Plugin {
  const disabled = Boolean(options.disabled)

  const plugin: Plugin = (incomingConfig: Config): Config => {
    const registry: BlockSlotRegistry = {}
    const blockLabels = new Map<string, Block['labels']>()

    for (const block of incomingConfig.blocks ?? []) {
      registerBlock(block, registry, blockLabels)
    }
    for (const collection of incomingConfig.collections ?? []) {
      collectBlocksFromFields(collection.fields, registry, blockLabels)
    }
    for (const global of incomingConfig.globals ?? []) {
      collectBlocksFromFields(global.fields, registry, blockLabels)
    }

    const ctx: TransformContext = {
      registry,
      disabled,
      configBlockSlugsWithSlotFields: new Set(),
    }

    const transformedConfigBlocks = incomingConfig.blocks?.map((block) => {
      const inner = transformFields(block.fields, ctx)
      return inner.changed ? { ...block, fields: inner.fields } : block
    })

    const transformedCollections = incomingConfig.collections?.map((collection) => {
      const inner = transformFields(collection.fields, ctx)
      return inner.changed ? { ...collection, fields: inner.fields } : collection
    })

    const transformedGlobals = incomingConfig.globals?.map((global) => {
      const inner = transformFields(global.fields, ctx)
      return inner.changed ? { ...global, fields: inner.fields } : global
    })

    const finalConfigBlocks = transformedConfigBlocks?.map((block) =>
      ctx.configBlockSlugsWithSlotFields.has(block.slug)
        ? appendSlotFieldsToBlock(block)
        : block,
    )

    const configBlocksMap = new Map<string, Block>()
    for (const block of finalConfigBlocks ?? []) {
      configBlocksMap.set(block.slug, block)
    }

    const validationCtx = { configBlocks: configBlocksMap, registry, blockLabels }

    const finalCollections = transformedCollections?.map((collection) => {
      if (disabled || !hasTargetField(collection.fields, configBlocksMap, registry)) {
        return collection
      }
      return {
        ...collection,
        hooks: {
          ...collection.hooks,
          // First, so the project's own hooks see a valid tree
          beforeValidate: [
            createCollectionValidateHook(collection.slug, collection.fields, validationCtx),
            ...(collection.hooks?.beforeValidate ?? []),
          ],
        },
      }
    })

    const finalGlobals = transformedGlobals?.map((global) => {
      if (disabled || !hasTargetField(global.fields, configBlocksMap, registry)) {
        return global
      }
      return {
        ...global,
        hooks: {
          ...global.hooks,
          // First, so the project's own hooks see a valid tree
          beforeValidate: [
            createGlobalValidateHook(global.slug, global.fields, validationCtx),
            ...(global.hooks?.beforeValidate ?? []),
          ],
        },
      }
    })

    return {
      ...incomingConfig,
      ...(finalConfigBlocks ? { blocks: finalConfigBlocks } : {}),
      ...(finalCollections ? { collections: finalCollections } : {}),
      ...(finalGlobals ? { globals: finalGlobals } : {}),
      ...(disabled ? {} : { i18n: mergeTranslations(incomingConfig.i18n) }),
    }
  }

  plugin.slug = 'block-slots'
  return plugin
}
