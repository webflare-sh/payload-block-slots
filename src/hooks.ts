import { getTranslation, type I18nClient } from '@payloadcms/translations'
import {
  ValidationError,
  type Block,
  type BlocksField,
  type CollectionBeforeValidateHook,
  type Field,
  type FieldHook,
  type GlobalBeforeValidateHook,
  type PayloadRequest,
  type ValidationFieldError,
} from 'payload'
import {
  getSlotNames,
  validateBlockTree,
  type BlockSlotRegistry,
  type BlockTreeError,
  type BlockTreeItem,
} from './core.js'
import { TRANSLATION_NAMESPACE, type PluginTranslationKey } from './translations.js'

const DUPLICATE_BLOCK_IDS = 'blockSlotsDuplicateOldIds'

type BlockRow = { id?: unknown; parent?: unknown } & Record<string, unknown>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const joinPath = (prefix: string, segment: string | number): string =>
  prefix ? `${prefix}.${segment}` : String(segment)

export const emptyToNull: FieldHook = ({ value }) =>
  typeof value === 'string' && !value.trim() ? null : value

export const createSlotFields = (): Field[] => [
  { name: 'parent', type: 'text', admin: { hidden: true }, hooks: { beforeValidate: [emptyToNull] } },
  { name: 'slot', type: 'text', admin: { hidden: true }, hooks: { beforeValidate: [emptyToNull] } },
]

// baseIDField replaces row ids in beforeDuplicate, so parents are remapped by position in beforeValidate
export const rememberBlockIds: FieldHook = ({ path, req, value }) => {
  if (!Array.isArray(value)) return value
  let byPath = req.context[DUPLICATE_BLOCK_IDS] as Record<string, (string | undefined)[]> | undefined
  if (!byPath) {
    byPath = {}
    req.context[DUPLICATE_BLOCK_IDS] = byPath
  }
  byPath[path.join('.')] = value.map((row) => {
    const id = (row as BlockRow | null | undefined)?.id
    return typeof id === 'string' && id ? id : undefined
  })
  return value
}

export const rewriteDuplicatedParents: FieldHook = ({ path, req, value }) => {
  const byPath = req.context[DUPLICATE_BLOCK_IDS] as Record<string, (string | undefined)[]> | undefined
  const key = path.join('.')
  const oldIds = byPath?.[key]
  if (!oldIds) return value
  delete byPath[key]
  if (!Array.isArray(value)) return value

  const idMap = new Map<string, string>()
  for (let i = 0; i < oldIds.length && i < value.length; i++) {
    const oldId = oldIds[i]
    const newId = (value[i] as BlockRow | null | undefined)?.id
    if (oldId && typeof newId === 'string' && newId) idMap.set(oldId, newId)
  }
  if (!idMap.size) return value

  return value.map((row) => {
    const parent = (row as BlockRow | null | undefined)?.parent
    if (typeof parent === 'string' && idMap.has(parent)) {
      return { ...(row as BlockRow), parent: idMap.get(parent) }
    }
    return row
  })
}

export function isTargetBlocksField(field: BlocksField, registry: BlockSlotRegistry): boolean {
  if (isRecord(field.custom) && field.custom.blockSlots === false) return false
  for (const entry of field.blocks) {
    const slug = typeof entry === 'string' ? entry : entry.slug
    if (getSlotNames(registry, slug).length > 0) return true
  }
  return false
}

const translate = (req: PayloadRequest, key: PluginTranslationKey, vars?: Record<string, unknown>): string =>
  (req.t as (key: string, vars?: Record<string, unknown>) => string)(`${TRANSLATION_NAMESPACE}:${key}`, vars)

const getBlockTypeLabel = (
  req: PayloadRequest,
  blockType: string | undefined,
  blockLabels: ReadonlyMap<string, Block['labels']>,
): string => {
  const slug = blockType ?? ''
  const singular = blockLabels.get(slug)?.singular
  return singular ? getTranslation(singular, req.i18n as I18nClient) : slug
}

const getSlotLabel = (
  req: PayloadRequest,
  registry: BlockSlotRegistry,
  parentBlockType: string | undefined,
  slot: string | undefined,
): string => {
  const name = slot ?? ''
  if (!parentBlockType || !name || !Object.hasOwn(registry, parentBlockType)) return name
  const slots = registry[parentBlockType]?.slots
  const label = slots && Object.hasOwn(slots, name) ? slots[name]?.label : undefined
  return label ? getTranslation(label, req.i18n as I18nClient) : name
}

const formatBlockTreeError = (
  req: PayloadRequest,
  error: BlockTreeError,
  registry: BlockSlotRegistry,
  blockLabels: ReadonlyMap<string, Block['labels']>,
): string => {
  switch (error.code) {
    case 'duplicateId':
      return translate(req, 'duplicateId')
    case 'parentWithoutSlot':
      return translate(req, 'parentWithoutSlot')
    case 'slotWithoutParent':
      return translate(req, 'slotWithoutParent', { slot: getSlotLabel(req, registry, undefined, error.slot) })
    case 'parentNotFound':
      return translate(req, 'parentNotFound')
    case 'unknownSlot':
      return translate(req, 'unknownSlot', {
        parentBlockType: getBlockTypeLabel(req, error.parentBlockType, blockLabels),
        slot: getSlotLabel(req, registry, error.parentBlockType, error.slot),
      })
    case 'childNotAccepted':
      return translate(req, 'childNotAccepted', {
        blockType: getBlockTypeLabel(req, error.blockType, blockLabels),
        parentBlockType: getBlockTypeLabel(req, error.parentBlockType, blockLabels),
        slot: getSlotLabel(req, registry, error.parentBlockType, error.slot),
      })
    case 'topLevelOnly':
      return translate(req, 'topLevelOnly', {
        blockType: getBlockTypeLabel(req, error.blockType, blockLabels),
      })
    case 'slotOnly':
      return translate(req, 'slotOnly', {
        blockType: getBlockTypeLabel(req, error.blockType, blockLabels),
      })
    case 'cycle':
      return translate(req, 'cycle')
  }
}

type ValidationContext = {
  configBlocks: ReadonlyMap<string, Block>
  registry: BlockSlotRegistry
  blockLabels: ReadonlyMap<string, Block['labels']>
}

function collectErrors(
  fields: readonly Field[],
  data: Record<string, unknown>,
  prefix: string,
  req: PayloadRequest,
  ctx: ValidationContext,
  errors: ValidationFieldError[],
): void {
  for (const field of fields) {
    switch (field.type) {
      case 'row':
      case 'collapsible':
        collectErrors(field.fields, data, prefix, req, ctx, errors)
        break

      case 'tabs':
        for (const tab of field.tabs) {
          if ('name' in tab && tab.name) {
            const tabData = data[tab.name]
            if (isRecord(tabData)) {
              collectErrors(tab.fields, tabData, joinPath(prefix, tab.name), req, ctx, errors)
            }
          } else {
            collectErrors(tab.fields, data, prefix, req, ctx, errors)
          }
        }
        break

      case 'group':
        if ('name' in field && field.name) {
          const groupData = data[field.name]
          if (isRecord(groupData)) {
            collectErrors(field.fields, groupData, joinPath(prefix, field.name), req, ctx, errors)
          }
        } else {
          collectErrors(field.fields, data, prefix, req, ctx, errors)
        }
        break

      case 'array': {
        const rows = data[field.name]
        if (!Array.isArray(rows)) break
        const arrayPath = joinPath(prefix, field.name)
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]
          if (isRecord(row)) {
            collectErrors(field.fields, row, `${arrayPath}.${i}`, req, ctx, errors)
          }
        }
        break
      }

      case 'blocks': {
        const rows = data[field.name]
        if (!Array.isArray(rows)) break
        const fieldPath = joinPath(prefix, field.name)

        if (isTargetBlocksField(field, ctx.registry)) {
          // Runs on drafts too (Payload skips field validation on drafts); admin toast shows label || path
          for (const error of validateBlockTree(rows as BlockTreeItem[], ctx.registry)) {
            const message = formatBlockTreeError(req, error, ctx.registry, ctx.blockLabels)
            errors.push({
              path: `${fieldPath}.${error.index}.parent`,
              label: translate(req, 'errorLabel', {
                position: error.index + 1,
                blockType: getBlockTypeLabel(req, error.blockType, ctx.blockLabels),
                message,
              }),
              message,
            })
          }
        }

        const inlineBySlug = new Map<string, Block>()
        for (const entry of field.blocks) {
          if (typeof entry !== 'string') inlineBySlug.set(entry.slug, entry)
        }
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]
          if (!isRecord(row) || typeof row.blockType !== 'string') continue
          const block = inlineBySlug.get(row.blockType) ?? ctx.configBlocks.get(row.blockType)
          if (block) {
            collectErrors(block.fields, row, `${fieldPath}.${i}`, req, ctx, errors)
          }
        }
        break
      }
    }
  }
}

export function createCollectionValidateHook(
  slug: string,
  fields: readonly Field[],
  ctx: ValidationContext,
): CollectionBeforeValidateHook {
  return ({ data, originalDoc, req }) => {
    if (!data) return data
    const doc = { ...(isRecord(originalDoc) ? originalDoc : {}), ...(isRecord(data) ? data : {}) }
    const errors: ValidationFieldError[] = []
    collectErrors(fields, doc, '', req, ctx, errors)
    if (errors.length) throw new ValidationError({ collection: slug, errors, req }, req.t)
    return data
  }
}

export function createGlobalValidateHook(
  slug: string,
  fields: readonly Field[],
  ctx: ValidationContext,
): GlobalBeforeValidateHook {
  return ({ data, originalDoc, req }) => {
    if (!data) return data
    const doc = { ...(isRecord(originalDoc) ? originalDoc : {}), ...(isRecord(data) ? data : {}) }
    const errors: ValidationFieldError[] = []
    collectErrors(fields, doc, '', req, ctx, errors)
    if (errors.length) throw new ValidationError({ global: slug, errors, req }, req.t)
    return data
  }
}
