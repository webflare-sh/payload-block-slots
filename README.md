# @webflare/payload-block-slots

A Payload CMS plugin that lets blocks nest in named slots of other blocks inside a single `blocks` field.

Payload cannot recursively nest a `blocks` field inside itself. This plugin keeps the stored data as a flat array of block rows and adds two hidden text fields (`parent` and `slot`) to every block in target fields, along with tree validation, duplication remapping, a drag-and-drop admin tree UI, and a zero-dependency tree builder for your frontend.

Extracted from an internal project.

## Install

```bash
bun add @webflare/payload-block-slots
```

or with npm:

```bash
npm install @webflare/payload-block-slots
```

Peer dependencies: `payload`, `@payloadcms/ui`, `@payloadcms/translations` (`>=4.0.0-beta.11 <5`), and `react` (`^19`).

## Configure

### 1. Register the plugin

```ts
import { buildConfig } from 'payload'
import { blockSlotsPlugin } from '@webflare/payload-block-slots'

export default buildConfig({
  // ...collections, globals, blocks
  plugins: [blockSlotsPlugin()],
})
```

### 2. Declare slots and placement on blocks

Slots live on the block config itself under `custom.blockSlots` — there is no central registry to keep in sync.

```ts
import type { Block } from 'payload'
import type { BlockSlotsConfig } from '@webflare/payload-block-slots'

export const ColumnsBlock: Block = {
  slug: 'columns',
  labels: { singular: { en: 'Columns', de: 'Spalten' }, plural: { en: 'Columns', de: 'Spalten' } },
  custom: {
    blockSlots: {
      slots: {
        left: { label: { en: 'Left', de: 'Links' } },
        right: { accepts: ['richText', 'card'], label: { en: 'Right', de: 'Rechts' } },
      },
      placement: 'any',
    } satisfies BlockSlotsConfig,
  },
  fields: [
    // your block fields
  ],
}
```

Slot options:

- `slots`: map of slot name to `{ accepts?: readonly string[], label?: string | Record<string, string> }`. Slot display order follows the key order of `slots`. Omit `accepts` to allow any block type (subject to `placement`).
- `placement`:
  - `'any'` (default) — allowed at top level and inside slots.
  - `'topLevel'` — only allowed at top level (placing inside a slot produces `topLevelOnly`).
  - `'slotOnly'` — only allowed inside a slot (placing at top level produces `slotOnly`).

### 3. Auto-detection and opt-out

The plugin automatically discovers every `type: 'blocks'` field across all collections and globals (including fields nested inside `array`, `group`, `row`, `collapsible`, named/unnamed `tabs`, and `blocks` inside block rows) where at least one allowed block declares at least one slot.

Auto-detection keeps configuration minimal: there is no separate list of collection or field paths to maintain, and any `blocks` field whose blocks declare no slots is left untouched.

To exclude a specific `blocks` field even when its blocks declare slots, opt out on the field:

```ts
{
  name: 'flatBlocks',
  type: 'blocks',
  custom: { blockSlots: false },
  blocks: ['columns', 'richText'],
}
```

Note on shared config-level blocks (`config.blocks`): when a block defined in `config.blocks` is referenced by slug in any target field, the plugin adds `parent` and `slot` to that block definition once in `config.blocks`. Every field referencing that shared block therefore gets those two columns.

### 4. Disabling the plugin

```ts
blockSlotsPlugin({ disabled: true })
```

When `disabled` is `true`, the hidden `parent` and `slot` fields are still appended to keep the database schema stable, while no hooks, no admin tree component, and no translation changes are added.

### 5. Generate import map and types

Because the plugin injects a client component (`@webflare/payload-block-slots/client#BlockTree`), regenerate Payload's import map and types after enabling it:

```bash
payload generate:importmap
payload generate:types
```

### 6. Translations

Built-in translations for `en` and `de` are deep-merged under the `plugin-block-slots` namespace without overwriting keys already set in your `config.i18n.translations`. The default `translations` object is also exported from `@webflare/payload-block-slots` if you want to reference or extend it for additional locales.

```ts
i18n: {
  translations: {
    en: {
      'plugin-block-slots': {
        title: 'Layout tree',
      },
    },
  },
}
```

## Data model and migrations

Every block allowed in a target field receives two hidden, non-localized text fields:

- `parent`: the `id` of the parent block row in the same `blocks` field (`null` / empty means top level).
- `slot`: the named slot on the parent block (`null` / empty means top level).

If a block in a target field already defines a top-level field named `parent` or `slot`, the plugin throws a startup configuration error naming that block.

Migrations stay in your project. Enabling the plugin adds two nullable text columns (`parent` and `slot`) to each block table used in target fields; generate and run your migration as usual:

```bash
payload migrate:create
```

> **Stored slot names are data.** Only add new slot names over time. Renaming or removing an existing slot name invalidates existing rows unless you migrate the stored `slot` values too.

Duplicating a document automatically remaps `parent` IDs by row position so nested relationships stay intact on the duplicate.

## Validation

A `beforeValidate` hook is added in front of the existing hooks of every collection and global containing at least one target field, so your own hooks only see a valid tree. It runs on drafts as well as published documents (Payload skips field-level validation on drafts) and throws a `ValidationError` pointing to `<fieldPath>.<rowIndex>.parent` with formatted messages.

Error codes from `validateBlockTree`:

| Code | Meaning |
| --- | --- |
| `duplicateId` | Two rows in the same field share an `id`. |
| `parentWithoutSlot` | `parent` is set without `slot`. |
| `slotWithoutParent` | `slot` is set without `parent`. |
| `parentNotFound` | `parent` points to an `id` that does not exist in the field. |
| `unknownSlot` | The parent block type does not declare `slot`. |
| `childNotAccepted` | The slot's `accepts` list does not allow this child `blockType`. |
| `topLevelOnly` | A block with `placement: 'topLevel'` is placed inside a slot. |
| `slotOnly` | A block with `placement: 'slotOnly'` is placed at top level. |
| `cycle` | The block references itself directly or through its parent chain. |

## Admin UI

On every target `blocks` field, the plugin sets `admin.components.Field` to `BlockTree` (unless the field already defines a custom `Field` component), preserving existing `beforeInput`, `afterInput`, `Label`, `Description`, `Error`, and `isSortable` settings.

Each block renders once as a native Payload collapsible row containing its own fields and any declared slots directly inside its body. Every slot and the top level provide slot-filtered **+ Add block** buttons (`BlocksDrawer`) respecting `accepts`, `placement`, and `blocksFilterOptions`, and editors can drag and drop blocks directly between slots and top level with pointer-based drop indicators, a compact drag overlay, and hover auto-expansion of collapsed containers.

Each block's row menu provides **Move up / Move down** within its sibling list, **Add below** in the same parent/slot, **Duplicate** (copying containers together with all descendants and unsaved edits via `ADD_ROW` so Payload renders server-backed fields such as rich text cleanly; failed copies roll back only the fresh copies), **Move to top level** (for nested or detached blocks when allowed), and **Remove** (removing a container together with all descendants and showing an info toast). Orphaned or invalid blocks appear in a dedicated recovery section where they can still be edited, moved, or removed. Duplicating a whole document remaps all `parent` references automatically.

## Frontend rendering

Import `buildBlockTree` from `@webflare/payload-block-slots/core`. This entry point has zero dependencies and works in any frontend framework or runtime.

Your frontend needs the same `slots` and `placement` that Payload validates against. Define them once as a `BlockSlotRegistry` in a module both sides import, and point each block's `custom.blockSlots` at its entry (for example `custom: { blockSlots: registry.columns }`). Then call `buildBlockTree(blocks, registry)`, and render the returned `BlockTreeNode` list recursively: each node renders its block component and passes child nodes into each named slot.

```ts
import { buildBlockTree, type BlockSlotRegistry, type BlockTreeItem, type BlockTreeNode } from '@webflare/payload-block-slots/core'

const registry: BlockSlotRegistry = {
  columns: { slots: { left: {}, right: {} } },
  banner: { placement: 'topLevel' },
}

// Framework-agnostic sketch:
// function renderNode(node: BlockTreeNode<MyBlock>) {
//   const Component = components[node.block.blockType]
//   if (!Component) return null
//   const slots = mapValues(node.slots, (children) => children.map(renderNode))
//   return render(Component, { block: node.block }, slots)
// }
const roots = buildBlockTree(blocks, registry)
```

### Skipping unknown block types

Build the tree *before* filtering out unknown `blockType` values so children of an unknown container drop together with their parent:

```ts
import { buildBlockTree, type BlockSlotRegistry, type BlockTreeItem, type BlockTreeNode } from '@webflare/payload-block-slots/core'

function pruneUnsupported<T extends BlockTreeItem>(
  nodes: readonly BlockTreeNode<T>[],
  hasComponent: (blockType: string) => boolean,
): BlockTreeNode<T>[] {
  const result: BlockTreeNode<T>[] = []
  for (const node of nodes) {
    if (!hasComponent(node.block.blockType)) continue
    const slots: Record<string, BlockTreeNode<T>[]> = {}
    for (const [slot, children] of Object.entries(node.slots)) {
      const kept = pruneUnsupported(children, hasComponent)
      if (kept.length) slots[slot] = kept
    }
    result.push({ block: node.block, slots })
  }
  return result
}

export function buildRenderBlockTree<T extends BlockTreeItem>(
  blocks: readonly T[] | null | undefined,
  hasComponent: (blockType: string) => boolean,
  registry: BlockSlotRegistry,
): BlockTreeNode<T>[] {
  return pruneUnsupported(buildBlockTree(blocks, registry), hasComponent)
}
```

### Vue / Nuxt example

Recursive node renderer (`BlockNode.vue` — in Nuxt subdirectories such as `components/blocks/BlockNode.vue`, use the auto-imported prefixed name `<BlocksBlockNode>` for the recursive self-call):

```vue
<script setup lang="ts">
import { computed } from 'vue'
import type { BlockTreeNode } from '@webflare/payload-block-slots/core'
import { resolveBlockComponent, type PageBlock } from './registry'

const props = defineProps<{ node: BlockTreeNode<PageBlock> }>()
const component = computed(() => resolveBlockComponent(props.node.block.blockType))
</script>

<template>
  <component :is="component" v-if="component" :block="node.block">
    <template v-for="(children, slotName) in node.slots" #[slotName]>
      <BlockNode v-for="(child, i) in children" :key="child.block.id ?? i" :node="child" />
    </template>
  </component>
</template>
```

Two-slot container block (`Columns.vue`):

```vue
<script setup lang="ts">
defineProps<{ block: { id?: string | null; blockType: 'columns' } }>()
</script>

<template>
  <div class="columns-grid">
    <div class="columns-cell"><slot name="left" /></div>
    <div class="columns-cell"><slot name="right" /></div>
  </div>
</template>
```

## Compatibility

- Payload `>=4.0.0-beta.11 <5`
- React `^19`
- ESM-only package (`type: "module"`)

## License

[MIT](./LICENSE)
