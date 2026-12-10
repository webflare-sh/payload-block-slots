# AGENTS.md

Instructions for coding agents working in this repository and integrating `@webflare/payload-block-slots` into Payload projects.

## Repository layout

- `src/core.ts` — `@webflare/payload-block-slots/core`: framework-free tree types, `getSlotNames`, `getDeclaredSlotLabels`, `resolveSlotLabel`, `validateBlockTree`, `buildBlockTree`.
- `src/index.ts` — `@webflare/payload-block-slots`: `blockSlotsPlugin`, pure Payload config transformation, type re-exports, `translations` export.
- `src/hooks.ts` — `emptyToNull`, duplication remapping hooks (`rememberBlockIds`, `rewriteDuplicatedParents`), collection/global `beforeValidate` tree validator.
- `src/translations.ts` — `en` and `de` strings under namespace `plugin-block-slots`.
- `src/client/index.ts` — `@webflare/payload-block-slots/client` (`'use client'`), exports `BlockTree`.
- `src/client/BlockTree.tsx` — unified admin `Field` component replacing Payload's default `BlocksField` (`@dnd-kit/core`, `@payloadcms/ui`), rendering each block as a collapsible row with its own fields and nested slots, slot-filtered `BlocksDrawer` insertion, and pointer-based drag-and-drop with `DragOverlay`.
- `src/client/tree.ts` — pure admin tree helpers (`buildAdminBlockTree`, `canDropBlock`, `canInsertBlockType`, `planBlockInsert`, `planBlockMove`, `planSubtreeRemoval`, `getDescendantIndices`, `resolvePointerDropTarget`, `planDeepCopy`, `buildCopiedRows`, `resolveDeepCopy`, `planCascadeRemoval`).
  - Block row menus provide Duplicate (duplicating containers with all children): `planDeepCopy` picks the block and its descendants, `buildCopiedRows` copies their current form state (React components, `lastRenderedPath` and errors dropped; fresh IDs, including nested array rows; descendants point at the copied parent), and `BlockTree` inserts them with Form `ADD_ROW` right after the source. `resolveDeepCopy` checks the result once and only ever rolls back rows carrying the fresh copy IDs.
  - Removing a container directly dispatches `REMOVE_ROW` (highest index first) for the block and its descendants via `planSubtreeRemoval`. `BlockTree` also keeps `planCascadeRemoval` as a fallback if rows are removed externally; it only acts when the current row IDs are an in-order subset of the previous ones, so moves, duplicates, resets, reloads and pre-existing orphans are never deleted.
  - Do not build deep copies on `DUPLICATE_ROW`: it clones the row's form state without its server-rendered field components, and with fields such as rich text this broke the edit view in development (the view suspended, React Strict Mode re-ran its effects and Payload reset the form to its initial state). `ADD_ROW` goes through the same path as adding a new block; whole-document duplication remaps all parents via `beforeDuplicate` → `beforeValidate`.
- `test/core.test.ts`, `test/tree.test.ts`, `test/plugin.test.ts` — Bun unit tests.
- `.agents/skills/integrate-block-slots/SKILL.md` — step-by-step skill for integrating the plugin into a Payload app.

## Commands

```bash
bun install
bun run typecheck
bun test
bun run build
```

## Invariants

- **Stored slot names are data:** only add slot names, never rename or remove existing slot names without migrating stored documents.
- **Zero-import core:** `src/core.ts` must have zero imports and remain completely framework-free.
- **No UI framework code outside `src/client`:** keep React/DOM/dnd-kit strictly inside `src/client/`. Never include Vue or other frontend framework code in this package.
- **Keep `validateBlockTree` and `buildBlockTree` in sync:** `buildBlockTree` must drop exactly what `validateBlockTree` flags (duplicate IDs, missing/unknown parents or slots, unaccepted child types, `topLevelOnly` children, `slotOnly` roots, cycles).
- **Prototype-safe lookups:** always use `Object.hasOwn` when indexing `BlockSlotRegistry` or `slots`.
- **Pure config transformation:** `blockSlotsPlugin` must never mutate incoming Payload `Config`, collections, globals, fields, blocks, or `i18n` objects — return new objects.
- **Client directive:** `dist/client/index.js` and `dist/client/BlockTree.js` must keep `'use client'` at line 1.
- **Domain vocabulary:** use `block`, `slot`, `parent`, and `top level`.

## Comment rules

- No file header comments.
- Keep comments minimal: explain only non-obvious traps, workarounds, and cross-module couplings (for example the `@dnd-kit/core` SSR `useId` workaround, `setModified(true)` after `UPDATE`, stopping drag propagation, `beforeDuplicate` → `beforeValidate` remapping, and why validation runs before draft returns).

## Integrating into a Payload project

See `.agents/skills/integrate-block-slots/SKILL.md` for the full workflow:

1. Install `@webflare/payload-block-slots` and add `blockSlotsPlugin()` to `plugins` in `payload.config.ts`.
2. Declare `custom: { blockSlots: { slots, placement } satisfies BlockSlotsConfig }` on container and placement-constrained blocks.
3. Run `payload migrate:create` (adds nullable `parent` and `slot` columns per block table), `payload generate:importmap`, and `payload generate:types`.
4. Render on the frontend with a recursive named-slot renderer backed by `buildBlockTree` from `@webflare/payload-block-slots/core`, pruning unknown block types *after* building the tree. See [README.md](./README.md#frontend-rendering) for the complete reference and Vue/Nuxt example.
