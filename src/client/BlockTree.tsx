'use client'

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { getTranslation, type ClientTranslationKeys, type I18nClient, type TFunction } from '@payloadcms/translations'
import {
  ArrowIcon,
  Banner,
  BlocksDrawer,
  Button,
  CirclePlusIcon,
  Collapsible,
  DuplicateIcon,
  ErrorPill,
  FieldDescription,
  FieldError,
  FieldLabel,
  MoreIcon,
  NullifyLocaleField,
  Pill,
  PlusIcon,
  Popup,
  PopupList,
  RenderCustomComponent,
  RenderFields,
  RowLabel,
  SectionTitle,
  ShimmerEffect,
  XIcon,
  fieldBaseClass,
  mergeFieldStyles,
  toast,
  useConfig,
  useDocumentInfo,
  useDrawerSlug,
  useField,
  useForm,
  useFormFields,
  useFormSubmitted,
  useLocale,
  useModal,
  useTranslation,
} from '@payloadcms/ui'
import type {
  BlocksFieldClientProps,
  ClientBlock,
  ClientField,
  FormState,
  Row,
  SanitizedFieldPermissions,
  SanitizedFieldsPermissions,
  Validate,
} from 'payload'
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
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
  canInsertBlockType,
  createRowId,
  getDescendantIndices,
  planBlockInsert,
  planBlockMove,
  planCascadeRemoval,
  planDeepCopy,
  planSubtreeRemoval,
  resolveDeepCopy,
  resolvePointerDropTarget,
  type DropTarget,
  type DroppableNodeInfo,
  type FormFieldStateLike,
  type PendingDeepCopy,
  type ResolvedDrop,
  type TreeRow,
} from './tree.js'

export type BlockTreeProps = BlocksFieldClientProps & {
  registry: BlockSlotRegistry
}

const baseClass = 'blocks-field'
const AUTO_EXPAND_DELAY_MS = 400
const MEASURING_CONFIG = { droppable: { strategy: MeasuringStrategy.Always } }

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null)
const formatPos = (index: number) => String(index + 1).padStart(2, '0')

const sameTarget = (a: DropTarget | null, b: DropTarget | null): boolean =>
  a === b || (a !== null && b !== null && a.parent === b.parent && a.slot === b.slot && a.index === b.index)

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

const countSubtree = (node: BlockTreeNode<TreeRow>): number =>
  1 + Object.values(node.slots).reduce((total, list) => total + list.reduce((n, child) => n + countSubtree(child), 0), 0)

const hasVisibleFields = (fields: readonly ClientField[] | undefined): boolean =>
  Boolean(fields?.some((f) => !f.admin?.hidden && !f.admin?.disabled))

function resolveBlockPermissions(
  permissions: BlocksFieldClientProps['permissions'],
  blockSlug: string,
): SanitizedFieldsPermissions | SanitizedFieldPermissions {
  if (permissions === true) return true
  if (permissions && typeof permissions === 'object') {
    const blocksPerm = 'blocks' in permissions ? permissions.blocks : undefined
    const blockSpecific =
      blocksPerm && typeof blocksPerm === 'object' && blockSlug in blocksPerm
        ? blocksPerm[blockSlug]
        : blocksPerm
    if (blockSpecific === true) return true
    if (blockSpecific && typeof blockSpecific === 'object' && 'fields' in blockSpecific && blockSpecific.fields) {
      return blockSpecific.fields as SanitizedFieldsPermissions
    }
    if (!blockSpecific) {
      const hasRead = permissions.read === true
      const missingWrite = !permissions.create || !permissions.update
      if (hasRead && (missingWrite || (Object.keys(permissions).length === 1 && permissions.read))) {
        return { read: true }
      }
    }
  }
  return true
}

function wrapDragListeners(
  listeners: ReturnType<typeof useDraggable>['listeners'],
): ReturnType<typeof useDraggable>['listeners'] {
  if (!listeners) return listeners
  const wrapped: Record<string, (event: unknown) => void> = {}
  for (const [key, handler] of Object.entries(listeners)) {
    if (typeof handler === 'function') {
      // Stop drag activation from bubbling into an enclosing array row's DraggableSortable
      wrapped[key] = (event: unknown) => {
        if (
          event &&
          typeof event === 'object' &&
          'stopPropagation' in event &&
          typeof event.stopPropagation === 'function'
        ) {
          event.stopPropagation()
        }
        ;(handler as (e: unknown) => void)(event)
      }
    }
  }
  return wrapped
}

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

const childCountBadgeStyle: CSSProperties = {
  fontSize: 11,
  fontVariantNumeric: 'tabular-nums',
  color: 'var(--color-text-secondary)',
  backgroundColor: 'var(--color-bg)',
  border: '1px solid var(--color-border)',
  padding: '0 6px',
  borderRadius: 'var(--radius-small)',
  flexShrink: 0,
  lineHeight: '18px',
}

function DropIndicator({ position }: { position: 'top' | 'bottom' }) {
  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        [position]: -5,
        height: 2,
        backgroundColor: 'var(--color-border-selected-strong)',
        borderRadius: 2,
        pointerEvents: 'none',
        zIndex: 20,
      }}
    >
      <span
        style={{
          position: 'absolute',
          left: -3,
          top: -3,
          width: 8,
          height: 8,
          borderRadius: '50%',
          backgroundColor: 'var(--color-border-selected-strong)',
        }}
      />
    </div>
  )
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never
type DroppableMeta = DistributiveOmit<DroppableNodeInfo, 'id' | 'rect'>

type BlockNodeProps = {
  node: BlockTreeNode<TreeRow>
  parentId: string | null
  slotName: string | null
  siblingIndex: number
  siblingCount: number
  depth: number
  rows: readonly TreeRow[]
  fieldRows: readonly Row[]
  path: string
  schemaPath: string
  registry: BlockSlotRegistry
  permissions: BlocksFieldClientProps['permissions']
  errorPaths: readonly string[]
  errorsByIndex: ReadonlyMap<number, string[]>
  submitted: boolean
  isReadOnly: boolean
  isSortable: boolean
  hasMaxRows: boolean
  maxRows?: number
  activeIndex: number | null
  draggedIndices: ReadonlySet<number>
  dropTarget: DropTarget | null
  clientBlocksAfterFilter: readonly ClientBlock[]
  getBlockConfig: (blockType: string) => ClientBlock | undefined
  getBlockLabel: (blockType: string) => string
  onToggleCollapse: (rowID: string, collapsed: boolean) => void
  onMoveBlock: (fromIndex: number, target: DropTarget) => void
  onDuplicateBlock: (index: number) => void
  onRemoveBlock: (index: number) => void
  onOpenAddDrawer: (target: DropTarget) => void
  i18n: I18nClient
  t: TFunction<ClientTranslationKeys>
  blockSingularLabel: string
  detached?: boolean
  rootCount: number
}

function SlotArea({
  containerId,
  containerBlockType,
  slotName,
  childrenNodes,
  depth,
  isSelfOrDescendant,
  parentProps,
}: {
  containerId: string
  containerBlockType: string
  slotName: string
  childrenNodes: readonly BlockTreeNode<TreeRow>[]
  depth: number
  isSelfOrDescendant: boolean
  parentProps: Omit<BlockNodeProps, 'node' | 'parentId' | 'slotName' | 'siblingIndex' | 'siblingCount' | 'depth' | 'detached'>
}) {
  const {
    rows,
    registry,
    isReadOnly,
    hasMaxRows,
    activeIndex,
    dropTarget,
    clientBlocksAfterFilter,
    onOpenAddDrawer,
    i18n,
    t,
    blockSingularLabel,
  } = parentProps

  const slotLabel = getSlotLabel(registry, containerBlockType, slotName, i18n)
  const dragging = activeIndex !== null && !isReadOnly
  const canDropHere =
    dragging &&
    !isSelfOrDescendant &&
    canDropBlock(rows, activeIndex, { parent: containerId, slot: slotName, index: childrenNodes.length }, registry)
  const isTargetSlot = dropTarget?.parent === containerId && dropTarget?.slot === slotName
  const isEmpty = childrenNodes.length === 0

  const droppableData: DroppableMeta = {
    kind: 'slot',
    parent: containerId,
    slot: slotName,
    childCount: childrenNodes.length,
    depth,
    isSelfOrDescendant,
  }
  const { setNodeRef } = useDroppable({
    id: `slot:${containerId}:${slotName}`,
    data: droppableData,
    disabled: !dragging || (!canDropHere && !isSelfOrDescendant),
  })

  const canAddHere =
    !isReadOnly &&
    !hasMaxRows &&
    clientBlocksAfterFilter.some((block) =>
      canInsertBlockType(rows, { parent: containerId, slot: slotName }, block.slug, registry),
    )

  return (
    <div
      ref={setNodeRef}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--spacer-2)',
        padding: '10px 12px',
        borderRadius: 'var(--radius-medium)',
        border: isTargetSlot
          ? '1px solid var(--color-border-selected-strong)'
          : isEmpty
            ? '1px dashed var(--color-border)'
            : '1px solid var(--color-border)',
        backgroundColor:
          isTargetSlot && isEmpty ? 'var(--color-bg-selected)' : 'var(--color-bg-secondary)',
        opacity: dragging && !isSelfOrDescendant && !canDropHere ? 0.55 : 1,
        transition: 'border-color 120ms ease, background-color 120ms ease',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: isTargetSlot ? 'var(--color-text-selected)' : 'var(--color-text-secondary)',
          }}
        >
          {slotLabel}
        </span>
      </div>

      {isEmpty ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            minHeight: 28,
          }}
        >
          <span
            style={{
              fontSize: 12,
              color: isTargetSlot ? 'var(--color-text-selected)' : 'var(--color-text-tertiary)',
            }}
          >
            {translate(t, 'slotEmpty', { slot: slotLabel })}
          </span>
          {canAddHere && (
            <Button
              aria-label={translate(t, 'addToSlot', { slot: slotLabel })}
              buttonStyle="ghost"
              icon={<CirclePlusIcon />}
              iconPosition="left"
              onClick={() => onOpenAddDrawer({ parent: containerId, slot: slotName, index: 0 })}
              size="medium"
            >
              {t('fields:addLabel', { label: blockSingularLabel })}
            </Button>
          )}
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacer-2)' }}>
            {childrenNodes.map((child, childIdx) => (
              <BlockNode
                key={child.block.id ?? `${containerId}-${slotName}-${child.block.index}`}
                {...parentProps}
                depth={depth + 1}
                node={child}
                parentId={containerId}
                siblingCount={childrenNodes.length}
                siblingIndex={childIdx}
                slotName={slotName}
              />
            ))}
          </div>
          {canAddHere && (
            <div style={{ alignSelf: 'flex-start' }}>
              <Button
                aria-label={translate(t, 'addToSlot', { slot: slotLabel })}
                buttonStyle="ghost"
                icon={<CirclePlusIcon />}
                iconPosition="left"
                onClick={() => onOpenAddDrawer({ parent: containerId, slot: slotName, index: childrenNodes.length })}
                size="medium"
              >
                {t('fields:addLabel', { label: blockSingularLabel })}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function BlockNode(props: BlockNodeProps) {
  const {
    node,
    parentId,
    slotName,
    siblingIndex,
    siblingCount,
    depth,
    rows,
    fieldRows,
    path,
    schemaPath,
    registry,
    permissions,
    errorPaths,
    errorsByIndex,
    submitted,
    isReadOnly,
    isSortable,
    hasMaxRows,
    maxRows,
    activeIndex,
    draggedIndices,
    dropTarget,
    clientBlocksAfterFilter,
    getBlockConfig,
    getBlockLabel,
    onToggleCollapse,
    onMoveBlock,
    onDuplicateBlock,
    onRemoveBlock,
    onOpenAddDrawer,
    i18n,
    t,
    blockSingularLabel,
    detached = false,
    rootCount,
  } = props

  const { block } = node
  const rowIndex = block.index
  const fieldRow = fieldRows[rowIndex]
  const blockConfig = getBlockConfig(block.blockType)
  const blockLabel = getBlockLabel(block.blockType)
  const rowPath = `${path}.${rowIndex}`
  const rowID = fieldRow?.id ?? str(block.id) ?? String(rowIndex)
  const isLoading = Boolean(fieldRow?.isLoading)
  const isCollapsed = fieldRow?.collapsed ?? isLoading
  const slotNames = detached ? [] : getSlotNames(registry, block.blockType)
  const containerId = str(block.id)
  const hasSlots = slotNames.length > 0 && containerId !== null
  const childCount = Object.values(node.slots).reduce((n, list) => n + list.length, 0)

  const fieldErrorCount = errorPaths.filter((p) => p.startsWith(`${rowPath}.`)).length
  const treeErrors = errorsByIndex.get(rowIndex) ?? []
  const totalErrorCount = (submitted ? fieldErrorCount : 0) + treeErrors.length
  const hasError = totalErrorCount > 0

  const isDraggingSelf = activeIndex === rowIndex
  const isSelfOrDescendant = draggedIndices.has(rowIndex)
  const dragging = activeIndex !== null && !isReadOnly

  const { attributes, listeners, setActivatorNodeRef, setNodeRef: setDraggableRef } = useDraggable({
    id: `drag:${rowIndex}`,
    data: { index: rowIndex },
    disabled: isReadOnly || !isSortable,
  })
  const wrappedListeners = useMemo(() => wrapDragListeners(listeners), [listeners])

  const droppableData: DroppableMeta = {
    kind: 'block',
    rowIndex,
    parent: parentId,
    slot: slotName,
    siblingIndex,
    depth,
    isSelfOrDescendant,
    containerId,
    isCollapsedContainer: hasSlots && isCollapsed,
  }
  const { setNodeRef: setDroppableRef } = useDroppable({
    id: `block:${rowIndex}`,
    data: droppableData,
    disabled: !dragging || detached,
  })
  const setBlockRef = useCallback(
    (nodeEl: HTMLDivElement | null) => {
      setDraggableRef(nodeEl)
      setDroppableRef(nodeEl)
    },
    [setDraggableRef, setDroppableRef],
  )

  const showBeforeIndicator =
    !detached &&
    dropTarget !== null &&
    dropTarget.parent === parentId &&
    dropTarget.slot === slotName &&
    dropTarget.index === siblingIndex

  const showAfterIndicator =
    !detached &&
    siblingIndex === siblingCount - 1 &&
    dropTarget !== null &&
    dropTarget.parent === parentId &&
    dropTarget.slot === slotName &&
    dropTarget.index === siblingCount

  const canDuplicate =
    !isReadOnly &&
    !detached &&
    !hasMaxRows &&
    containerId !== null &&
    (typeof maxRows !== 'number' || rows.length + countSubtree(node) <= maxRows)

  const canAddBelow =
    !isReadOnly &&
    !detached &&
    !hasMaxRows &&
    clientBlocksAfterFilter.some((b) => canInsertBlockType(rows, { parent: parentId, slot: slotName }, b.slug, registry))

  const topLevelTarget: DropTarget = { parent: null, slot: null, index: rootCount }
  const canMoveToTopLevel =
    !isReadOnly &&
    (parentId !== null || detached) &&
    canDropBlock(rows, rowIndex, topLevelTarget, registry)

  const showBlockName = !blockConfig?.admin?.disableBlockName
  const showOwnFields = Boolean(blockConfig && hasVisibleFields(blockConfig.fields))
  const blockPermissions = blockConfig ? resolveBlockPermissions(permissions, blockConfig.slug) : true

  const parentPropsForSlots: Omit<
    BlockNodeProps,
    'node' | 'parentId' | 'slotName' | 'siblingIndex' | 'siblingCount' | 'depth' | 'detached'
  > = {
    rows,
    fieldRows,
    path,
    schemaPath,
    registry,
    permissions,
    errorPaths,
    errorsByIndex,
    submitted,
    isReadOnly,
    isSortable,
    hasMaxRows,
    maxRows,
    activeIndex,
    draggedIndices,
    dropTarget,
    clientBlocksAfterFilter,
    getBlockConfig,
    getBlockLabel,
    onToggleCollapse,
    onMoveBlock,
    onDuplicateBlock,
    onRemoveBlock,
    onOpenAddDrawer,
    i18n,
    t,
    blockSingularLabel,
    rootCount,
  }

  const rowClasses = [
    `${baseClass}__row`,
    hasError ? `${baseClass}__row--has-errors` : `${baseClass}__row--no-errors`,
    isDraggingSelf ? `${baseClass}__row--is-dragging` : undefined,
  ]
    .filter(Boolean)
    .join(' ')

  const duplicateLabel =
    hasSlots && childCount > 0 ? translate(t, 'duplicate') : t('general:duplicate')

  return (
    <div
      id={`${path.split('.').join('-')}-row-${rowIndex}`}
      ref={setBlockRef}
      style={{
        position: 'relative',
        opacity: isSelfOrDescendant ? 0.35 : 1,
        transition: 'opacity 120ms ease',
      }}
    >
      {showBeforeIndicator && <DropIndicator position="top" />}
      <Collapsible
        actions={
          !isReadOnly ? (
            <Popup
              button={<MoreIcon />}
              buttonAriaLabel={`${t('general:moreOptions')}: ${blockLabel} ${siblingIndex + 1}`}
              buttonClassName="array-actions__button"
              caret={false}
              className="array-actions"
              horizontalAlign="right"
              popupType="menu"
              render={({ close }) => (
                <PopupList.MenuItem>
                  {isSortable && !detached && siblingIndex > 0 && (
                    <PopupList.Button
                      className="array-actions__action array-actions__move-up"
                      icon={<ArrowIcon direction="up" size={24} />}
                      onClick={() => {
                        onMoveBlock(
                          rowIndex,
                          parentId === null
                            ? { parent: null, slot: null, index: siblingIndex - 1 }
                            : { parent: parentId, slot: slotName!, index: siblingIndex - 1 },
                        )
                        close()
                      }}
                    >
                      {t('general:moveUp')}
                    </PopupList.Button>
                  )}
                  {isSortable && !detached && siblingIndex < siblingCount - 1 && (
                    <PopupList.Button
                      className="array-actions__action"
                      icon={<ArrowIcon direction="down" size={24} />}
                      onClick={() => {
                        onMoveBlock(
                          rowIndex,
                          parentId === null
                            ? { parent: null, slot: null, index: siblingIndex + 2 }
                            : { parent: parentId, slot: slotName!, index: siblingIndex + 2 },
                        )
                        close()
                      }}
                    >
                      {t('general:moveDown')}
                    </PopupList.Button>
                  )}
                  {canAddBelow && (
                    <PopupList.Button
                      className="array-actions__action array-actions__add"
                      icon={<PlusIcon size={24} />}
                      onClick={() => {
                        onOpenAddDrawer(
                          parentId === null
                            ? { parent: null, slot: null, index: siblingIndex + 1 }
                            : { parent: parentId, slot: slotName!, index: siblingIndex + 1 },
                        )
                        close()
                      }}
                    >
                      {t('general:addBelow')}
                    </PopupList.Button>
                  )}
                  {canDuplicate && (
                    <PopupList.Button
                      className="array-actions__action array-actions__duplicate"
                      icon={<DuplicateIcon size={24} />}
                      onClick={() => {
                        onDuplicateBlock(rowIndex)
                        close()
                      }}
                    >
                      {duplicateLabel}
                    </PopupList.Button>
                  )}
                  {canMoveToTopLevel && (
                    <PopupList.Button
                      className="array-actions__action"
                      icon={<ArrowIcon direction="up" size={24} />}
                      onClick={() => {
                        onMoveBlock(rowIndex, topLevelTarget)
                        close()
                      }}
                    >
                      {translate(t, 'moveToTopLevel')}
                    </PopupList.Button>
                  )}
                  <PopupList.Button
                    className="array-actions__action array-actions__remove"
                    icon={<XIcon size={24} />}
                    onClick={() => {
                      onRemoveBlock(rowIndex)
                      close()
                    }}
                  >
                    {t('general:remove')}
                  </PopupList.Button>
                </PopupList.MenuItem>
              )}
            />
          ) : undefined
        }
        className={rowClasses}
        collapsibleStyle={hasError ? 'error' : 'default'}
        dragHandleProps={
          isSortable && !isReadOnly
            ? {
                id: rowID,
                attributes,
                listeners: wrappedListeners ?? {},
                setActivatorNodeRef,
              }
            : undefined
        }
        header={
          <div className={`${baseClass}__block-header`}>
            <RowLabel
              CustomComponent={fieldRow?.customComponents?.RowLabel}
              label={
                <>
                  <span className={`${baseClass}__block-number`}>
                    {formatPos(detached ? rowIndex : siblingIndex)}
                  </span>
                  <Pill
                    className={`${baseClass}__block-pill ${baseClass}__block-pill-${block.blockType}`}
                    pillStyle="white"
                    size="small"
                  >
                    {blockLabel}
                  </Pill>
                  {showBlockName && <SectionTitle path={`${rowPath}.blockName`} readOnly={isReadOnly} />}
                </>
              }
              path={rowPath}
              rowNumber={rowIndex}
            />
            {hasSlots && (
              <span style={childCountBadgeStyle}>
                {childCount === 1
                  ? translate(t, 'childrenOne')
                  : translate(t, 'childrenMany', { count: childCount })}
              </span>
            )}
            {hasError && <ErrorPill count={totalErrorCount} i18n={i18n} withMessage />}
          </div>
        }
        isCollapsed={isCollapsed}
        onToggle={(collapsed) => onToggleCollapse(rowID, collapsed)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacer-3)' }}>
          {treeErrors.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {treeErrors.map((message, idx) => (
                <span key={idx} style={{ fontSize: 12, color: 'var(--color-text-danger)' }}>
                  {message}
                </span>
              ))}
            </div>
          )}

          {isLoading ? (
            <ShimmerEffect />
          ) : (
            showOwnFields &&
            blockConfig && (
              <RenderFields
                className={`${baseClass}__fields`}
                fields={blockConfig.fields}
                parentIndexPath=""
                parentPath={rowPath}
                parentSchemaPath={`${schemaPath}.${blockConfig.slug}`}
                permissions={blockPermissions}
                readOnly={isReadOnly}
              />
            )
          )}

          {hasSlots && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacer-2)' }}>
              {slotNames.map((name) => (
                <SlotArea
                  key={name}
                  childrenNodes={node.slots[name] ?? []}
                  containerBlockType={block.blockType}
                  containerId={containerId}
                  depth={depth + 1}
                  isSelfOrDescendant={isSelfOrDescendant}
                  parentProps={parentPropsForSlots}
                  slotName={name}
                />
              ))}
            </div>
          )}
        </div>
      </Collapsible>
      {showAfterIndicator && <DropIndicator position="bottom" />}
    </div>
  )
}

function RootDropList({
  id,
  rootCount,
  dragging,
  canDropAtRoot,
  children,
}: {
  id: string
  rootCount: number
  dragging: boolean
  canDropAtRoot: boolean
  children: ReactNode
}) {
  const rootDroppableData: DroppableMeta = {
    kind: 'slot',
    parent: null,
    slot: null,
    childCount: rootCount,
    depth: -1,
    isSelfOrDescendant: false,
  }
  const { setNodeRef } = useDroppable({
    id: 'slot:root',
    data: rootDroppableData,
    disabled: !dragging || !canDropAtRoot,
  })
  return (
    <div className={`${baseClass}__rows`} id={id} ref={setNodeRef}>
      {children}
    </div>
  )
}

export function BlockTree(props: BlockTreeProps) {
  const {
    field,
    field: {
      name,
      admin: { className, description, isSortable: isSortableProp } = {},
      blocks,
      label,
      labels: labelsFromProps,
      localized,
      maxRows,
      minRows: minRowsProp,
      required,
    },
    path: pathFromProps,
    permissions,
    readOnly,
    registry = {},
    schemaPath: schemaPathFromProps,
    validate,
  } = props

  const isSortable = isSortableProp !== false

  const schemaPath = schemaPathFromProps ?? name
  const minRows = minRowsProp ?? (required ? 1 : 0)
  const rowsID = useId()
  // Stable ID works around @dnd-kit/core SSR hydration mismatch (clauderic/dnd-kit#926)
  const dndId = useId()
  const drawerSlug = useDrawerSlug('blocks-drawer')

  const { config } = useConfig()
  const { i18n, t } = useTranslation()
  const { setDocFieldPreferences } = useDocumentInfo()
  const { dispatchFields, getFields, setModified } = useForm()
  const submitted = useFormSubmitted()
  const currentLocale = useLocale()
  const { openModal } = useModal()

  const locale = currentLocale?.code
  const localization = config.localization
  const editingDefaultLocale =
    localization && localization.fallback ? locale === localization.defaultLocale : true

  const labels = useMemo(
    () => ({
      plural: t('fields:blocks'),
      singular: t('fields:block'),
      ...labelsFromProps,
    }),
    [labelsFromProps, t],
  )
  const blockSingularLabel = getTranslation(labels.singular, i18n)

  const memoizedValidate = useCallback<Validate>(
    (value, options) => {
      if (!editingDefaultLocale && value === null) return true
      if (typeof validate === 'function') {
        return validate(value as never, {
          ...options,
          maxRows,
          minRows,
          required,
        } as never)
      }
      return true
    },
    [editingDefaultLocale, maxRows, minRows, required, validate],
  )

  const {
    blocksFilterOptions,
    customComponents: { AfterInput, BeforeInput, Description, Error: ErrorComponent, Label } = {},
    disabled,
    errorPaths = [],
    path,
    rows: fieldRows = [],
    showError,
    valid,
    value,
  } = useField<number>({
    hasRows: true,
    potentiallyStalePath: pathFromProps,
    validate: memoizedValidate,
  })

  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const [hoveredCollapsedId, setHoveredCollapsedId] = useState<string | null>(null)
  const [drawerTarget, setDrawerTarget] = useState<DropTarget>({ parent: null, slot: null, index: 0 })

  const resolvedDropRef = useRef<ResolvedDrop | null>(null)
  const pendingDuplicateRef = useRef<PendingDeepCopy | null>(null)

  const { clientBlocks, clientBlocksAfterFilter } = useMemo(() => {
    const resolved: ClientBlock[] = []
    for (const blockOrSlug of blocks ?? []) {
      const block =
        typeof blockOrSlug === 'string'
          ? (config.blocksMap as Record<string, ClientBlock> | undefined)?.[blockOrSlug]
          : blockOrSlug
      if (block) resolved.push(block)
    }
    if (Array.isArray(blocksFilterOptions)) {
      return {
        clientBlocks: resolved,
        clientBlocksAfterFilter: resolved.filter((b) => blocksFilterOptions.includes(b.slug)),
      }
    }
    return { clientBlocks: resolved, clientBlocksAfterFilter: resolved }
  }, [blocks, blocksFilterOptions, config.blocksMap])

  const getBlockConfig = useCallback(
    (blockType: string): ClientBlock | undefined =>
      (config.blocksMap as Record<string, ClientBlock> | undefined)?.[blockType] ??
      clientBlocks.find((entry) => entry.slug === blockType),
    [clientBlocks, config.blocksMap],
  )

  const getBlockLabel = useCallback(
    (blockType: string): string => {
      const block = getBlockConfig(blockType)
      return block?.labels?.singular ? getTranslation(block.labels.singular, i18n) : blockType
    },
    [getBlockConfig, i18n],
  )

  const rowsSnapshot = useFormFields(([fields]) => {
    const rowsInState = fields?.[path]?.rows
    if (!Array.isArray(rowsInState) || rowsInState.length === 0) return ''
    return JSON.stringify(
      rowsInState.map((row, index): TreeRow => {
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

  const draggedIndices = useMemo(
    () => (activeIndex !== null ? getDescendantIndices(rows, activeIndex) : new Set<number>()),
    [activeIndex, rows],
  )

  const errorsByIndex = useMemo(() => {
    const map = new Map<number, string[]>()
    for (const error of tree.errors) {
      const list = map.get(error.index) ?? []
      list.push(formatTreeError(error, registry, t, i18n, getBlockLabel))
      map.set(error.index, list)
    }
    for (const row of rows) {
      if (row.serverError && !map.has(row.index)) map.set(row.index, [row.serverError])
    }
    return map
  }, [tree.errors, rows, registry, t, i18n, getBlockLabel])

  const bannerErrors = useMemo(
    () =>
      rows.flatMap((row) =>
        (errorsByIndex.get(row.index) ?? []).map((message) =>
          translate(t, 'errorLabel', { position: row.index + 1, blockType: getBlockLabel(row.blockType), message }),
        ),
      ),
    [rows, errorsByIndex, t, getBlockLabel],
  )

  const toggleCollapseAll = useCallback(
    (collapsed: boolean) => {
      const collapsedIDs: string[] = []
      const updatedRows = fieldRows.map((row) => {
        if (collapsed && row.id) collapsedIDs.push(row.id)
        return { ...row, collapsed }
      })
      dispatchFields({ type: 'SET_ALL_ROWS_COLLAPSED', path, updatedRows })
      setDocFieldPreferences(path, { collapsed: collapsedIDs })
    },
    [dispatchFields, fieldRows, path, setDocFieldPreferences],
  )

  const setCollapse = useCallback(
    (rowID: string, collapsed: boolean) => {
      const collapsedIDs: string[] = []
      const updatedRows = fieldRows.map((row) => {
        const nextCollapsed = row.id === rowID ? collapsed : row.collapsed
        if (nextCollapsed && row.id) collapsedIDs.push(row.id)
        return row.id === rowID ? { ...row, collapsed } : row
      })
      dispatchFields({ type: 'SET_ROW_COLLAPSED', path, updatedRows })
      setDocFieldPreferences(path, { collapsed: collapsedIDs })
    },
    [dispatchFields, fieldRows, path, setDocFieldPreferences],
  )

  const moveBlock = useCallback(
    (fromIndex: number, target: DropTarget) => {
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
    },
    [dispatchFields, path, registry, rows, setModified],
  )

  const insertBlock = useCallback(
    (target: DropTarget, blockType: string | undefined) => {
      if (!blockType) return
      const rowIndex = planBlockInsert(rows, target, registry)
      if (rowIndex === null) return
      const subFieldState: FormState = {
        parent: { value: target.parent, initialValue: target.parent, valid: true },
        slot: { value: target.slot, initialValue: target.slot, valid: true },
      }
      dispatchFields({
        type: 'ADD_ROW',
        blockType,
        path,
        rowIndex,
        subFieldState,
      })
      setModified(true)
      const domId = `${path.split('.').join('-')}-row-${rowIndex}`
      setTimeout(() => {
        document.getElementById(domId)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }, 0)
    },
    [dispatchFields, path, registry, rows, setModified],
  )

  const removeBlock = useCallback(
    (index: number) => {
      const indices = planSubtreeRemoval(rows, index)
      if (indices.length === 0) return
      for (const rowIndex of indices) {
        dispatchFields({ type: 'REMOVE_ROW', path, rowIndex })
      }
      setModified(true)
      const childCountRemoved = indices.length - 1
      if (childCountRemoved > 0) {
        toast.info(
          childCountRemoved === 1
            ? translate(t, 'removedWithChildrenOne')
            : translate(t, 'removedWithChildrenMany', { count: childCountRemoved }),
        )
      }
    },
    [dispatchFields, path, rows, setModified, t],
  )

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

  // Safety net if a container row is ever removed outside our UI (e.g. programmatic form updates).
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

  const duplicateBlock = useCallback(
    (index: number) => {
      if (pendingDuplicateRef.current) return
      const plan = planDeepCopy(rows, index, registry)
      if (!plan) return
      if (typeof maxRows === 'number' && rows.length + plan.copies.length > maxRows) return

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
    },
    [dispatchFields, getFields, maxRows, path, registry, rows, setModified, t],
  )

  useEffect(() => {
    if (activeIndex !== null) {
      document.body.classList.add('is-dragging')
      return () => {
        document.body.classList.remove('is-dragging')
      }
    }
  }, [activeIndex])

  useEffect(() => {
    if (!hoveredCollapsedId || activeIndex === null) return
    const timer = setTimeout(() => {
      setCollapse(hoveredCollapsedId, false)
    }, AUTO_EXPAND_DELAY_MS)
    return () => clearTimeout(timer)
  }, [hoveredCollapsedId, activeIndex, setCollapse])

  const openAddDrawer = useCallback(
    (target: DropTarget) => {
      setDrawerTarget(target)
      openModal(drawerSlug)
    },
    [drawerSlug, openModal],
  )

  const drawerBlocks = useMemo(
    () =>
      clientBlocksAfterFilter.filter((block) =>
        canInsertBlockType(rows, { parent: drawerTarget.parent, slot: drawerTarget.slot }, block.slug, registry),
      ),
    [clientBlocksAfterFilter, drawerTarget.parent, drawerTarget.slot, registry, rows],
  )

  const isReadOnly = Boolean(readOnly || disabled)
  const hasMaxRows = typeof maxRows === 'number' && rows.length >= maxRows
  const canAddAtRoot =
    !isReadOnly &&
    !hasMaxRows &&
    clientBlocksAfterFilter.some((block) =>
      canInsertBlockType(rows, { parent: null, slot: null }, block.slug, registry),
    )

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor),
  )

  const collisionDetection = useCallback<CollisionDetection>(
    (args) => {
      const fromIndex = args.active.data.current?.index
      if (typeof fromIndex !== 'number') {
        resolvedDropRef.current = null
        return []
      }
      const point = args.pointerCoordinates ?? {
        x: args.collisionRect.left + args.collisionRect.width / 2,
        y: args.collisionRect.top + args.collisionRect.height / 2,
      }
      const droppables: DroppableNodeInfo[] = []
      for (const container of args.droppableContainers) {
        const rect = args.droppableRects.get(container.id)
        const meta = container.data.current as DroppableMeta | undefined
        if (!rect || !meta) continue
        droppables.push({ ...meta, id: String(container.id), rect })
      }
      const resolved = resolvePointerDropTarget(point, droppables, rows, fromIndex, registry)
      resolvedDropRef.current = resolved
      return resolved ? [{ id: resolved.overId }] : []
    },
    [registry, rows],
  )

  const syncDropState = useCallback(() => {
    const resolved = resolvedDropRef.current
    const nextTarget = resolved?.target ?? null
    const nextCollapsed = resolved?.hoveredCollapsedContainerId ?? null
    setDropTarget((prev) => (sameTarget(prev, nextTarget) ? prev : nextTarget))
    setHoveredCollapsedId((prev) => (prev === nextCollapsed ? prev : nextCollapsed))
  }, [])

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const index = event.active.data.current?.index
    if (typeof index === 'number') setActiveIndex(index)
  }, [])

  const clearDrag = useCallback(() => {
    resolvedDropRef.current = null
    setActiveIndex(null)
    setDropTarget(null)
    setHoveredCollapsedId(null)
  }, [])

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      event.activatorEvent?.stopPropagation?.()
      const fromIndex = event.active.data.current?.index
      const target = resolvedDropRef.current?.target ?? null
      clearDrag()
      if (typeof fromIndex === 'number' && target) moveBlock(fromIndex, target)
    },
    [clearDrag, moveBlock],
  )

  const dragging = activeIndex !== null && !isReadOnly
  const activeRow = activeIndex !== null ? rows[activeIndex] : undefined
  const activeBlockConfig = activeRow ? getBlockConfig(activeRow.blockType) : undefined
  const activeIsNestedOrDetached = activeRow ? activeRow.parent !== null || activeRow.slot !== null : false
  const canDropActiveAtRoot =
    dragging && canDropBlock(rows, activeIndex, { parent: null, slot: null, index: tree.roots.length }, registry)

  const fieldErrorCount = errorPaths.length
  const fieldHasErrors = (submitted && fieldErrorCount + (valid ? 0 : 1) > 0) || bannerErrors.length > 0
  const displayedErrorCount =
    fieldErrorCount > 0 ? fieldErrorCount : bannerErrors.length > 0 ? bannerErrors.length : fieldHasErrors ? 1 : 0
  const showMinRows = rows.length < minRows || (required && rows.length === 0)
  const showRequired = Boolean(readOnly && rows.length === 0)
  const shouldShowSummaryBanner = !valid && (showRequired || showMinRows)
  const shouldShowFieldError = Boolean(showError && !shouldShowSummaryBanner)
  const styles = useMemo(() => mergeFieldStyles(field), [field])
  const isAnyExpanded = fieldRows.some((r) => !(r.collapsed ?? Boolean(r.isLoading)))

  const sharedNodeProps = {
    rows,
    fieldRows,
    path,
    schemaPath,
    registry,
    permissions,
    errorPaths,
    errorsByIndex,
    submitted,
    isReadOnly,
    isSortable,
    hasMaxRows,
    maxRows,
    activeIndex,
    draggedIndices,
    dropTarget,
    clientBlocksAfterFilter,
    getBlockConfig,
    getBlockLabel,
    onToggleCollapse: setCollapse,
    onMoveBlock: moveBlock,
    onDuplicateBlock: duplicateBlock,
    onRemoveBlock: removeBlock,
    onOpenAddDrawer: openAddDrawer,
    i18n,
    t,
    blockSingularLabel,
    rootCount: tree.roots.length,
  }

  const activeDragChildCount = activeIndex !== null ? draggedIndices.size - 1 : 0

  return (
    <div
      className={[
        fieldBaseClass,
        baseClass,
        className,
        fieldHasErrors ? `${baseClass}--has-error` : `${baseClass}--has-no-error`,
      ]
        .filter(Boolean)
        .join(' ')}
      id={`field-${path?.replace(/\./g, '__')}`}
      style={styles}
    >
      {shouldShowFieldError && (
        <RenderCustomComponent
          CustomComponent={ErrorComponent}
          Fallback={<FieldError path={path} showError={showError} />}
        />
      )}

      <header className={`${baseClass}__header`}>
        <div className={`${baseClass}__header-wrap`}>
          <div className={`${baseClass}__header-content`}>
            <h3 className={`${baseClass}__title`}>
              <RenderCustomComponent
                CustomComponent={Label}
                Fallback={
                  <FieldLabel as="span" label={label} localized={localized} path={path} required={required} />
                }
              />
            </h3>
            {displayedErrorCount > 0 && <ErrorPill count={displayedErrorCount} i18n={i18n} withMessage />}
          </div>

          {rows.length > 0 && (
            <ul className={`${baseClass}__header-actions`}>
              <li>
                <Button
                  aria-controls={rowsID}
                  aria-expanded={isAnyExpanded}
                  buttonStyle="ghost"
                  onClick={() => toggleCollapseAll(true)}
                >
                  {t('fields:collapseAll')}
                </Button>
              </li>
              <li>
                <Button
                  aria-controls={rowsID}
                  aria-expanded={isAnyExpanded}
                  buttonStyle="ghost"
                  onClick={() => toggleCollapseAll(false)}
                >
                  {t('fields:showAll')}
                </Button>
              </li>
            </ul>
          )}
        </div>

        <RenderCustomComponent
          CustomComponent={Description}
          Fallback={<FieldDescription description={description} path={path} />}
        />
      </header>

      {BeforeInput}

      <NullifyLocaleField fieldValue={value} localized={Boolean(localized)} path={path} readOnly={readOnly} />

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

      <DndContext
        collisionDetection={collisionDetection}
        id={dndId}
        measuring={MEASURING_CONFIG}
        onDragCancel={clearDrag}
        onDragEnd={handleDragEnd}
        onDragMove={syncDropState}
        onDragOver={syncDropState}
        onDragStart={handleDragStart}
        sensors={sensors}
      >
        <RootDropList
          canDropAtRoot={canDropActiveAtRoot}
          dragging={dragging}
          id={rowsID}
          rootCount={tree.roots.length}
        >
          {tree.roots.map((root, rootIdx) => (
            <BlockNode
              key={root.block.id ?? `root-${root.block.index}`}
              {...sharedNodeProps}
              depth={0}
              node={root}
              parentId={null}
              siblingCount={tree.roots.length}
              siblingIndex={rootIdx}
              slotName={null}
            />
          ))}

          {dragging && (activeIsNestedOrDetached || tree.roots.length === 0) && canDropActiveAtRoot && (
            <div
              style={{
                padding: '6px 10px',
                borderRadius: 'var(--radius-small)',
                border: `1px dashed ${
                  dropTarget?.parent === null && dropTarget.index === tree.roots.length
                    ? 'var(--color-border-selected-strong)'
                    : 'var(--color-border)'
                }`,
                backgroundColor:
                  dropTarget?.parent === null && dropTarget.index === tree.roots.length
                    ? 'var(--color-bg-selected)'
                    : 'transparent',
                color:
                  dropTarget?.parent === null && dropTarget.index === tree.roots.length
                    ? 'var(--color-text-selected)'
                    : 'var(--color-text-tertiary)',
                fontSize: 12,
              }}
            >
              {translate(t, 'topLevelDrop')}
            </div>
          )}

          {!valid && (
            <Fragment>
              {showMinRows && (
                <Banner type="danger">
                  {t('validation:requiresAtLeast', {
                    count: minRows,
                    label:
                      getTranslation(minRows > 1 ? labels.plural : labels.singular, i18n) ||
                      t(minRows > 1 ? 'general:row' : 'general:rows'),
                  })}
                </Banner>
              )}
              {showRequired && (
                <Banner>
                  {t('validation:fieldHasNo', {
                    label: getTranslation(labels.plural, i18n),
                  })}
                </Banner>
              )}
            </Fragment>
          )}
        </RootDropList>

        {tree.detached.length > 0 && (
          <div
            style={{
              marginTop: 8,
              padding: 10,
              borderRadius: 'var(--radius-medium)',
              border: '1px dashed var(--color-border-danger-strong)',
              backgroundColor: 'var(--color-bg-danger-tertiary)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--spacer-2)',
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-danger)' }}>
              {translate(t, 'needsAttention')}
            </span>
            {tree.detached.map((row) => (
              <BlockNode
                key={row.id ?? `detached-${row.index}`}
                {...sharedNodeProps}
                depth={0}
                detached
                node={{ block: row, slots: {} }}
                parentId={null}
                siblingCount={tree.detached.length}
                siblingIndex={row.index}
                slotName={null}
              />
            ))}
          </div>
        )}

        <DragOverlay dropAnimation={null}>
          {activeRow && (
            <div aria-hidden="true" className="drag-overlay-preview">
              <Collapsible
                collapsibleStyle="default"
                dragHandleProps={{ id: '', attributes: {} as never, listeners: {} }}
                header={
                  <div className={`${baseClass}__block-header`}>
                    <RowLabel
                      CustomComponent={fieldRows[activeRow.index]?.customComponents?.RowLabel}
                      label={
                        <>
                          <span className={`${baseClass}__block-number`}>{formatPos(activeRow.index)}</span>
                          <Pill
                            className={`${baseClass}__block-pill ${baseClass}__block-pill-${activeRow.blockType}`}
                            pillStyle="white"
                            size="small"
                          >
                            {getBlockLabel(activeRow.blockType)}
                          </Pill>
                          {!activeBlockConfig?.admin?.disableBlockName && activeRow.blockName && (
                            <span className="section-title__text">{activeRow.blockName}</span>
                          )}
                        </>
                      }
                      path={`${path}.${activeRow.index}`}
                      rowNumber={activeRow.index}
                    />
                    {activeDragChildCount > 0 && (
                      <span style={childCountBadgeStyle}>
                        {activeDragChildCount === 1
                          ? translate(t, 'childrenOne')
                          : translate(t, 'childrenMany', { count: activeDragChildCount })}
                      </span>
                    )}
                  </div>
                }
                isCollapsed
              >
                <Fragment />
              </Collapsible>
            </div>
          )}
        </DragOverlay>
      </DndContext>

      {canAddAtRoot && (
        <div className={`${baseClass}__drawer-toggler`}>
          <Button
            buttonStyle="ghost"
            disabled={disabled}
            icon={<CirclePlusIcon />}
            iconPosition="left"
            onClick={() => openAddDrawer({ parent: null, slot: null, index: tree.roots.length })}
          >
            {t('fields:addLabel', { label: blockSingularLabel })}
          </Button>
        </div>
      )}

      {!isReadOnly && (
        <BlocksDrawer
          addRow={(_, blockType) => insertBlock(drawerTarget, blockType)}
          addRowIndex={0}
          blocks={drawerBlocks}
          drawerSlug={drawerSlug}
          labels={labels}
        />
      )}

      {AfterInput}
    </div>
  )
}
