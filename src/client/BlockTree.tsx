'use client'

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from '@dnd-kit/core'
import { getTranslation, type ClientTranslationKeys, type I18nClient, type TFunction } from '@payloadcms/translations'
import { Banner, DragHandleIcon, toast, useConfig, useField, useForm, useFormFields, useTranslation } from '@payloadcms/ui'
import type { BlocksFieldClientProps, ClientBlock, FormState } from 'payload'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  getSlotNames,
  resolveSlotLabel,
  type BlockSlotRegistry,
  type BlockTreeError,
  type BlockTreeNode,
} from '../core.js'
import { TRANSLATION_NAMESPACE, type PluginTranslationKey } from '../translations.js'
import {
  buildAdminBlockTree,
  buildCopiedRows,
  canDropBlock,
  createRowId,
  planBlockMove,
  planCascadeRemoval,
  planDeepCopy,
  resolveDeepCopy,
  type DropTarget,
  type FormFieldStateLike,
  type PendingDeepCopy,
  type TreeRow,
} from './tree.js'

export type BlockTreeProps = BlocksFieldClientProps & {
  registry: BlockSlotRegistry
}


const collisionDetection: CollisionDetection = (args) => {
  const within = pointerWithin(args)
  return within.length > 0 ? within : rectIntersection(args)
}

const dropZoneId = (t: DropTarget) =>
  t.parent === null ? `drop:root:${t.index}` : `drop:slot:${t.parent}:${t.slot}:${t.index}`
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null)
const formatPos = (index: number) => String(index + 1).padStart(2, '0')

const translate = (
  t: TFunction<ClientTranslationKeys>,
  key: PluginTranslationKey,
  vars?: Record<string, unknown>,
): string => (t as (k: string, v?: Record<string, unknown>) => string)(`${TRANSLATION_NAMESPACE}:${key}`, vars)

const getSlotLabel = (
  registry: BlockSlotRegistry,
  parentBlockType: string | undefined,
  slotName: string,
  i18n: I18nClient,
): string => resolveSlotLabel(registry, parentBlockType, slotName, (label) => getTranslation(label, i18n))

const badgeStyle: CSSProperties = {
  fontSize: 11,
  fontVariantNumeric: 'tabular-nums',
  color: 'var(--color-text-secondary)',
  backgroundColor: 'var(--color-bg-secondary)',
  padding: '1px 6px',
  borderRadius: 'var(--radius-small)',
}

const actionButtonStyle: CSSProperties = {
  marginLeft: 'auto',
  fontSize: 12,
  padding: '2px 8px',
  borderRadius: 'var(--radius-small)',
  border: '1px solid var(--color-border)',
  backgroundColor: 'var(--color-bg)',
  color: 'var(--color-text)',
  cursor: 'pointer',
}

const countSubtree = (node: BlockTreeNode<TreeRow>): number =>
  1 + Object.values(node.slots).reduce((total, list) => total + list.reduce((n, child) => n + countSubtree(child), 0), 0)

function formatTreeError(
  error: BlockTreeError,
  registry: BlockSlotRegistry,
  t: TFunction<ClientTranslationKeys>,
  i18n: I18nClient,
  label: (slug: string) => string,
): string {
  switch (error.code) {
    case 'duplicateId':
      return translate(t, 'duplicateId')
    case 'parentWithoutSlot':
      return translate(t, 'parentWithoutSlot')
    case 'slotWithoutParent':
      return translate(t, 'slotWithoutParent', { slot: getSlotLabel(registry, undefined, error.slot ?? '', i18n) })
    case 'parentNotFound':
      return translate(t, 'parentNotFound')
    case 'unknownSlot':
      return translate(t, 'unknownSlot', {
        parentBlockType: label(error.parentBlockType ?? ''),
        slot: getSlotLabel(registry, error.parentBlockType, error.slot ?? '', i18n),
      })
    case 'childNotAccepted':
      return translate(t, 'childNotAccepted', {
        blockType: label(error.blockType),
        parentBlockType: label(error.parentBlockType ?? ''),
        slot: getSlotLabel(registry, error.parentBlockType, error.slot ?? '', i18n),
      })
    case 'topLevelOnly':
      return translate(t, 'topLevelOnly', { blockType: label(error.blockType) })
    case 'slotOnly':
      return translate(t, 'slotOnly', { blockType: label(error.blockType) })
    case 'cycle':
      return translate(t, 'cycle')
  }
}

function DropZone({
  target,
  active,
  allowed,
  label,
}: {
  target: DropTarget
  active: boolean
  allowed: boolean
  label?: string
}) {
  const { isOver, setNodeRef } = useDroppable({
    id: dropZoneId(target),
    data: { target },
    disabled: !active || !allowed,
  })
  const over = active && allowed && isOver
  const style: CSSProperties = label
    ? {
        minHeight: 26,
        padding: '4px 8px',
        borderRadius: 'var(--radius-small)',
        border: `1px dashed ${over ? 'var(--color-border-selected-strong)' : 'var(--color-border)'}`,
        backgroundColor: over ? 'var(--color-bg-selected)' : 'transparent',
        color: over ? 'var(--color-text-selected)' : 'var(--color-text-tertiary)',
        fontSize: 12,
        opacity: active && !allowed ? 0.4 : 1,
      }
    : {
        height: 8,
        paddingBlock: 2,
        boxSizing: 'border-box',
        backgroundClip: 'content-box',
        backgroundColor: over ? 'var(--color-border-selected-strong)' : 'transparent',
      }
  return (
    <div ref={setNodeRef} style={style}>
      {label}
    </div>
  )
}

type RowCardProps = {
  row: TreeRow
  label: string
  errors: readonly string[]
  childCount?: string
  readOnly: boolean
  dragLabel: string
  moveLabel?: string
  onMoveToTopLevel?: () => void
  duplicateLabel?: string
  duplicateAriaLabel?: string
  onDuplicate?: () => void
}

function RowCard({
  row,
  label,
  errors,
  childCount,
  readOnly,
  dragLabel,
  moveLabel,
  onMoveToTopLevel,
  duplicateLabel,
  duplicateAriaLabel,
  onDuplicate,
}: RowCardProps) {
  const { attributes, isDragging, listeners, setNodeRef, transform } = useDraggable({
    id: `drag:${row.index}`,
    data: { index: row.index },
    disabled: readOnly,
  })
  const hasError = errors.length > 0

  return (
    <div
      ref={setNodeRef}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        padding: '6px 8px',
        borderRadius: 'var(--radius-small)',
        border: `1px solid ${hasError ? 'var(--color-border-danger-strong)' : isDragging ? 'var(--color-border-selected-strong)' : 'var(--color-border)'}`,
        backgroundColor: hasError ? 'var(--color-bg-danger-tertiary)' : 'var(--color-bg)',
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        position: isDragging ? 'relative' : undefined,
        zIndex: isDragging ? 10 : undefined,
        opacity: isDragging ? 0.85 : 1,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {!readOnly && (
          <button
            type="button"
            aria-label={dragLabel}
            {...attributes}
            {...listeners}
            style={{
              display: 'inline-flex',
              padding: 2,
              border: 'none',
              background: 'none',
              color: 'var(--color-text-secondary)',
              cursor: 'grab',
            }}
          >
            <DragHandleIcon />
          </button>
        )}
        <span style={badgeStyle}>{formatPos(row.index)}</span>
        <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text)' }}>{label}</span>
        {row.blockName && <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>{row.blockName}</span>}
        {childCount && <span style={badgeStyle}>{childCount}</span>}
        {onDuplicate && duplicateLabel && !readOnly && (
          <button
            type="button"
            aria-label={duplicateAriaLabel ?? duplicateLabel}
            onClick={onDuplicate}
            style={actionButtonStyle}
          >
            {duplicateLabel}
          </button>
        )}
        {onMoveToTopLevel && moveLabel && !readOnly && (
          <button type="button" onClick={onMoveToTopLevel} style={actionButtonStyle}>
            {moveLabel}
          </button>
        )}
      </div>
      {hasError && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: readOnly ? 0 : 26 }}>
          {errors.map((message, idx) => (
            <span key={idx} style={{ fontSize: 12, color: 'var(--color-text-danger)' }}>
              {message}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

type TreeNodeProps = {
  node: BlockTreeNode<TreeRow>
  rows: readonly TreeRow[]
  registry: BlockSlotRegistry
  activeIndex: number | null
  readOnly: boolean
  maxRows?: number
  errorsByIndex: ReadonlyMap<number, string[]>
  getBlockLabel: (blockType: string) => string
  onDuplicateBlock: (index: number) => void
  i18n: I18nClient
  t: TFunction<ClientTranslationKeys>
}

function TreeNode({
  node,
  rows,
  registry,
  activeIndex,
  readOnly,
  maxRows,
  errorsByIndex,
  getBlockLabel,
  onDuplicateBlock,
  i18n,
  t,
}: TreeNodeProps) {
  const { block } = node
  const slotNames = getSlotNames(registry, block.blockType)
  const containerId = str(block.id)
  const label = getBlockLabel(block.blockType)
  const childCount = Object.values(node.slots).reduce((n, list) => n + list.length, 0)
  const dragging = activeIndex !== null && !readOnly
  const canDuplicate =
    !readOnly &&
    slotNames.length > 0 &&
    containerId !== null &&
    (typeof maxRows !== 'number' || rows.length + countSubtree(node) <= maxRows)

  return (
    <div>
      <RowCard
        row={block}
        label={label}
        errors={errorsByIndex.get(block.index) ?? []}
        childCount={
          slotNames.length > 0
            ? childCount === 1
              ? translate(t, 'childrenOne')
              : translate(t, 'childrenMany', { count: childCount })
            : undefined
        }
        readOnly={readOnly}
        dragLabel={translate(t, 'dragHandle', { position: formatPos(block.index), block: label })}
        duplicateLabel={translate(t, 'duplicate')}
        duplicateAriaLabel={translate(t, 'duplicateAria', { block: label })}
        onDuplicate={canDuplicate ? () => onDuplicateBlock(block.index) : undefined}
      />
      {slotNames.length > 0 && (
        <div
          style={{
            marginLeft: 18,
            marginTop: 4,
            paddingLeft: 10,
            borderLeft: '2px solid var(--color-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          {slotNames.map((slotName) => {
            const children = node.slots[slotName] ?? []
            const canDrop =
              dragging &&
              containerId !== null &&
              canDropBlock(rows, activeIndex, { parent: containerId, slot: slotName, index: children.length }, registry)
            const slotLabel = getSlotLabel(registry, block.blockType, slotName, i18n)
            return (
              <div key={slotName} style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-text-secondary)' }}>{slotLabel}</span>
                {children.map((child, childIdx) => (
                  <Fragment key={`${child.block.id ?? 'row'}-${child.block.index}`}>
                    {containerId && (
                      <DropZone
                        target={{ parent: containerId, slot: slotName, index: childIdx }}
                        active={dragging}
                        allowed={canDrop}
                      />
                    )}
                    <TreeNode
                      node={child}
                      rows={rows}
                      registry={registry}
                      activeIndex={activeIndex}
                      readOnly={readOnly}
                      maxRows={maxRows}
                      errorsByIndex={errorsByIndex}
                      getBlockLabel={getBlockLabel}
                      onDuplicateBlock={onDuplicateBlock}
                      i18n={i18n}
                      t={t}
                    />
                  </Fragment>
                ))}
                {containerId && (
                  <DropZone
                    target={{ parent: containerId, slot: slotName, index: children.length }}
                    active={dragging}
                    allowed={canDrop}
                    label={children.length === 0 ? translate(t, 'slotEmpty', { slot: slotLabel }) : undefined}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function BlockTree({ field, path: pathFromProps, readOnly, registry = {} }: BlockTreeProps) {
  const { disabled, path } = useField({ potentiallyStalePath: pathFromProps })
  const { dispatchFields, getFields, setModified } = useForm()
  const { config } = useConfig()
  const { i18n, t } = useTranslation()
  // Stable ID works around @dnd-kit/core SSR hydration mismatch (clauderic/dnd-kit#926)
  const dndId = useId()
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const pendingDuplicateRef = useRef<PendingDeepCopy | null>(null)

  const rowsSnapshot = useFormFields(([fields]) => {
    const fieldRows = fields?.[path]?.rows
    if (!Array.isArray(fieldRows) || fieldRows.length === 0) return ''
    return JSON.stringify(
      fieldRows.map((row, index): TreeRow => {
        const parentField = fields[`${path}.${index}.parent`]
        return {
          index,
          id: str(fields[`${path}.${index}.id`]?.value) ?? str(row.id),
          blockType: str(fields[`${path}.${index}.blockType`]?.value) ?? str(row.blockType) ?? '',
          parent: str(parentField?.value),
          slot: str(fields[`${path}.${index}.slot`]?.value),
          blockName: str(fields[`${path}.${index}.blockName`]?.value),
          serverError: parentField?.valid === false ? str(parentField.errorMessage) : null,
        }
      }),
    )
  })

  const rows = useMemo<TreeRow[]>(() => (rowsSnapshot ? (JSON.parse(rowsSnapshot) as TreeRow[]) : []), [rowsSnapshot])
  const tree = useMemo(() => buildAdminBlockTree(rows, registry), [rows, registry])

  const getBlockLabel = (blockType: string): string => {
    const blocksMap = config.blocksMap as Record<string, ClientBlock> | undefined
    const inlineBlocks = Array.isArray(field?.blocks) ? field.blocks : []
    const block =
      blocksMap?.[blockType] ??
      inlineBlocks.find((entry): entry is ClientBlock => typeof entry !== 'string' && entry.slug === blockType)
    return block?.labels?.singular ? getTranslation(block.labels.singular, i18n) : blockType
  }

  const errorsByIndex = new Map<number, string[]>()
  for (const error of tree.errors) {
    const list = errorsByIndex.get(error.index) ?? []
    list.push(formatTreeError(error, registry, t, i18n, getBlockLabel))
    errorsByIndex.set(error.index, list)
  }
  for (const row of rows) {
    if (row.serverError && !errorsByIndex.has(row.index)) errorsByIndex.set(row.index, [row.serverError])
  }

  const bannerErrors = rows.flatMap((row) =>
    (errorsByIndex.get(row.index) ?? []).map((message) =>
      translate(t, 'errorLabel', { position: row.index + 1, blockType: getBlockLabel(row.blockType), message }),
    ),
  )

  const moveBlock = (fromIndex: number, target: DropTarget) => {
    const plan = planBlockMove(rows, fromIndex, target, registry)
    if (!plan) return
    for (const { from, to } of plan.moves) {
      dispatchFields({ type: 'MOVE_ROW', path, moveFromIndex: from, moveToIndex: to })
    }
    dispatchFields({
      type: 'UPDATE',
      path: `${path}.${plan.movedToIndex}.parent`,
      value: target.parent,
      valid: true,
      errorMessage: undefined,
    })
    dispatchFields({
      type: 'UPDATE',
      path: `${path}.${plan.movedToIndex}.slot`,
      value: target.slot,
      valid: true,
      errorMessage: undefined,
    })
    // UPDATE leaves form unmodified when row order didn't change
    setModified(true)
  }

  // Copies go in with ADD_ROW, the same path as "Add block": fresh IDs, final parents, fields rendered by the server.
  // DUPLICATE_ROW is avoided: its clone lacks the rendered field components, which suspended the edit view and,
  // under React Strict Mode, made Payload reset the form. The rows are checked once; failures drop only the copies.
  useEffect(() => {
    const pending = pendingDuplicateRef.current
    if (!pending) return
    const outcome = resolveDeepCopy(rows, pending)
    if (outcome.status === 'waiting') return
    pendingDuplicateRef.current = null
    if (outcome.status === 'failed') {
      for (const rowIndex of outcome.rollbackIndices) {
        dispatchFields({ type: 'REMOVE_ROW', path, rowIndex })
      }
      toast.error(translate(t, 'duplicateFailed'))
    }
  }, [rows, path, dispatchFields, t])

  // Payload's native "Remove" cannot be intercepted, so a removed container is detected by comparing the row IDs
  // with the previous render. Its descendants are removed in the same form state instead of becoming orphans.
  // Only pure removals count (see planCascadeRemoval); the first render and anything else is just remembered.
  const previousRowsRef = useRef<TreeRow[] | null>(null)
  useEffect(() => {
    const previous = previousRowsRef.current
    previousRowsRef.current = rows
    if (!previous || pendingDuplicateRef.current) return
    const plan = planCascadeRemoval(previous, rows)
    if (!plan) return
    for (const rowIndex of plan.rowIndices) {
      dispatchFields({ type: 'REMOVE_ROW', path, rowIndex })
    }
    setModified(true)
    toast.info(
      plan.rowIndices.length === 1
        ? translate(t, 'removedWithChildrenOne')
        : translate(t, 'removedWithChildrenMany', { count: plan.rowIndices.length }),
    )
  }, [rows, path, dispatchFields, setModified, t])

  const duplicateBlock = (index: number) => {
    if (pendingDuplicateRef.current) return
    const plan = planDeepCopy(rows, index, registry)
    if (!plan) return
    if (typeof field?.maxRows === 'number' && rows.length + plan.copies.length > field.maxRows) return

    let copies: ReturnType<typeof buildCopiedRows>
    try {
      copies = buildCopiedRows(getFields() as Record<string, FormFieldStateLike>, path, plan, createRowId)
    } catch {
      toast.error(translate(t, 'duplicateFailed'))
      return
    }
    pendingDuplicateRef.current = { previousLength: rows.length, insertAt: plan.insertAt, rows: copies }
    for (const copy of copies) {
      dispatchFields({
        type: 'ADD_ROW',
        path,
        rowIndex: copy.rowIndex,
        blockType: copy.blockType,
        subFieldState: copy.subFieldState as FormState,
      })
    }
    setModified(true)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  )
  const isReadOnly = Boolean(readOnly || disabled)
  const dragging = activeIndex !== null && !isReadOnly
  const canDropAtRoot = dragging && canDropBlock(rows, activeIndex, { parent: null, slot: null, index: 0 }, registry)

  const handleDragEnd = (event: DragEndEvent) => {
    // Stop the drag from reaching the surrounding array row's DraggableSortable
    event.activatorEvent?.stopPropagation?.()
    const fromIndex = event.active.data.current?.index
    const target = event.over?.data.current?.target as DropTarget | undefined
    setActiveIndex(null)
    if (typeof fromIndex === 'number' && target) moveBlock(fromIndex, target)
  }

  return (
    <div
      style={{
        marginBottom: 16,
        padding: 12,
        borderRadius: 'var(--radius-medium)',
        border: '1px solid var(--color-border)',
        backgroundColor: 'var(--color-bg-secondary)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          marginBottom: 8,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text)' }}>{translate(t, 'title')}</span>
        {!isReadOnly && rows.length > 0 && (
          <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>{translate(t, 'hint')}</span>
        )}
      </div>

      {bannerErrors.length > 0 && (
        <Banner type="danger">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <strong>{translate(t, 'errorsHeading')}</strong>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {bannerErrors.map((message, idx) => (
                <li key={idx}>{message}</li>
              ))}
            </ul>
          </div>
        </Banner>
      )}

      {rows.length === 0 ? (
        <p style={{ margin: 0, fontSize: 12, color: 'var(--color-text-secondary)' }}>{translate(t, 'empty')}</p>
      ) : (
        <DndContext
          id={dndId}
          sensors={sensors}
          collisionDetection={collisionDetection}
          onDragStart={(e) => {
            const index = e.active.data.current?.index
            if (typeof index === 'number') setActiveIndex(index)
          }}
          onDragCancel={() => setActiveIndex(null)}
          onDragEnd={handleDragEnd}
        >
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {tree.roots.map((root, rootIdx) => (
              <Fragment key={`${root.block.id ?? 'row'}-${root.block.index}`}>
                <DropZone
                  target={{ parent: null, slot: null, index: rootIdx }}
                  active={dragging}
                  allowed={canDropAtRoot}
                />
                <TreeNode
                  node={root}
                  rows={rows}
                  registry={registry}
                  activeIndex={activeIndex}
                  readOnly={isReadOnly}
                  maxRows={field?.maxRows}
                  errorsByIndex={errorsByIndex}
                  getBlockLabel={getBlockLabel}
                  onDuplicateBlock={duplicateBlock}
                  i18n={i18n}
                  t={t}
                />
              </Fragment>
            ))}
            <div style={{ marginTop: tree.roots.length > 0 ? 8 : 0 }}>
              <DropZone
                target={{ parent: null, slot: null, index: tree.roots.length }}
                active={dragging}
                allowed={canDropAtRoot}
                label={translate(t, 'topLevelDrop')}
              />
            </div>
          </div>

          {tree.detached.length > 0 && (
            <div
              style={{
                marginTop: 12,
                padding: 8,
                borderRadius: 'var(--radius-small)',
                border: '1px dashed var(--color-border-danger-strong)',
                backgroundColor: 'var(--color-bg-danger-tertiary)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-danger)' }}>
                {translate(t, 'needsAttention')}
              </span>
              {tree.detached.map((row) => {
                const label = getBlockLabel(row.blockType)
                const topLevelTarget: DropTarget = { parent: null, slot: null, index: tree.roots.length }
                const canMoveToTopLevel = canDropBlock(rows, row.index, topLevelTarget, registry)
                return (
                  <RowCard
                    key={`${row.id ?? 'row'}-${row.index}`}
                    row={row}
                    label={label}
                    errors={errorsByIndex.get(row.index) ?? []}
                    readOnly={isReadOnly}
                    dragLabel={translate(t, 'dragHandle', { position: formatPos(row.index), block: label })}
                    moveLabel={translate(t, 'moveToTopLevel')}
                    onMoveToTopLevel={canMoveToTopLevel ? () => moveBlock(row.index, topLevelTarget) : undefined}
                  />
                )
              })}
            </div>
          )}
        </DndContext>
      )}
    </div>
  )
}
