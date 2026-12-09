---
name: integrate-block-slots
description: Integrate @webflare/payload-block-slots into a Payload CMS 4 project, including block slot config, migrations, import map, generated types, and frontend recursive rendering.
---

# Integrate `@webflare/payload-block-slots`

Use this procedure when adding nested block slots to a Payload 4 project.

## 1. Install the package

```bash
bun add @webflare/payload-block-slots
```

Ensure peer dependencies (`payload`, `@payloadcms/ui`, `@payloadcms/translations` `>=4.0.0-beta.11 <5`, and `react` `^19`) are installed.

## 2. Register the plugin in `payload.config.ts`

```ts
import { buildConfig } from 'payload'
import { blockSlotsPlugin } from '@webflare/payload-block-slots'

export default buildConfig({
  // ...
  plugins: [blockSlotsPlugin()],
})
```

Optional: pass `{ disabled: true }` to keep the database columns (`parent`, `slot`) while temporarily disabling hooks, admin tree UI, and translations.

## 3. Declare slots and placement on blocks

Add `custom.blockSlots` directly on block configs — no central registry is needed:

```ts
import type { Block } from 'payload'
import type { BlockSlotsConfig } from '@webflare/payload-block-slots'

export const ColumnsBlock: Block = {
  slug: 'columns',
  labels: { singular: 'Columns', plural: 'Columns' },
  custom: {
    blockSlots: {
      slots: {
        left: { label: { en: 'Left', de: 'Links' } },
        right: { accepts: ['richText'], label: { en: 'Right', de: 'Rechts' } },
      },
    } satisfies BlockSlotsConfig,
  },
  fields: [
    // existing block fields (do not define top-level `parent` or `slot`)
  ],
}
```

Use `placement: 'topLevel'` for blocks that must stay at top level, or `placement: 'slotOnly'` for blocks that must live inside a slot.

Every `type: 'blocks'` field in any collection or global (including nested inside `array`, `group`, `row`, `collapsible`, `tabs`, or block rows) that references at least one block declaring slots is enabled automatically. To exclude a specific field, set `custom: { blockSlots: false }` on that field.

Important data rules:
- Never define top-level `parent` or `slot` fields on blocks used in target fields (the plugin adds them and throws on collision).
- Stored slot names are data: only add new slots, never rename or remove existing ones without migrating stored rows.

## 4. Create migration, regenerate import map and types

Run the project's Payload CLI commands:

```bash
payload migrate:create
payload generate:importmap
payload generate:types
```

- `migrate:create` adds nullable `parent` and `slot` text columns to each block table in target fields.
- `generate:importmap` registers `@webflare/payload-block-slots/client#BlockTree` for the admin UI.
- `generate:types` adds `parent?: string | null` and `slot?: string | null` to generated block types.

## 5. Build the frontend recursive renderer

Import `buildBlockTree` and types from `@webflare/payload-block-slots/core` (zero dependencies, framework-free).

1. Define a frontend `BlockSlotRegistry` matching the `slots` and `placement` configured on your Payload blocks.
2. Call `buildBlockTree(blocks, registry)` to turn the flat row array into root `BlockTreeNode` items with `{ block, slots }`.
3. If your frontend skips unknown `blockType` values, prune them **after** `buildBlockTree` so children of an unknown container are dropped together with it.
4. Render nodes recursively: resolve the component for `node.block.blockType`, pass `node.block`, and render `node.slots[slotName]` into each named slot of the component.
