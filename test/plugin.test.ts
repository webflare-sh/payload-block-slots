import { describe, expect, it } from 'bun:test'
import {
  ValidationError,
  type Block,
  type BlocksField,
  type Config,
  type Field,
  type FieldHookArgs,
  type PayloadRequest,
  type TextField,
} from 'payload'
import { blockSlotsPlugin, translations, type BlockSlotsConfig } from '../src/index.js'

const makeConfig = (partial: Omit<Config, 'db' | 'secret'>): Config => ({
  db: {} as Config['db'],
  secret: 'test',
  ...partial,
})

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child)
    }
  }
  return value
}

const makeReq = (language = 'en'): PayloadRequest => {
  const t = (key: string, vars?: Record<string, unknown>) =>
    vars ? `${key}|${JSON.stringify(vars)}` : key
  return {
    context: {},
    i18n: {
      fallbackLanguage: 'en',
      language,
      t,
      translations: {},
    },
    t,
  } as unknown as PayloadRequest
}

const makeColumnsBlock = (extra?: Partial<Block>): Block => ({
  slug: 'columns',
  labels: { singular: { en: 'Columns', de: 'Spalten' }, plural: { en: 'Columns', de: 'Spalten' } },
  custom: {
    blockSlots: {
      slots: {
        left: { label: { en: 'Left', de: 'Links' } },
        right: { accepts: ['richText', 'card'], label: { en: 'Right', de: 'Rechts' } },
      },
    } satisfies BlockSlotsConfig,
  },
  fields: [{ name: 'gap', type: 'text' }],
  ...extra,
})

const makeRichTextBlock = (extra?: Partial<Block>): Block => ({
  slug: 'richText',
  labels: { singular: { en: 'Rich Text', de: 'Fließtext' }, plural: { en: 'Rich Texts', de: 'Fließtexte' } },
  fields: [{ name: 'body', type: 'text' }],
  ...extra,
})

const makeBannerBlock = (): Block => ({
  slug: 'banner',
  labels: { singular: 'Banner', plural: 'Banners' },
  custom: { blockSlots: { placement: 'topLevel' } satisfies BlockSlotsConfig },
  fields: [{ name: 'heading', type: 'text' }],
})

const makeCardBlock = (): Block => ({
  slug: 'card',
  labels: { singular: 'Card', plural: 'Cards' },
  custom: { blockSlots: { placement: 'slotOnly' } satisfies BlockSlotsConfig },
  fields: [{ name: 'title', type: 'text' }],
})

const fieldNames = (fields: readonly Field[]): string[] =>
  fields.filter((f): f is Field & { name: string } => 'name' in f).map((f) => f.name)

describe('blockSlotsPlugin config transformation', () => {
  it('sets plugin slug and transforms config purely without mutating inputs', () => {
    const plugin = blockSlotsPlugin()
    expect(plugin.slug).toBe('block-slots')

    const existingFieldBeforeValidate = () => undefined
    const existingFieldBeforeDuplicate = () => undefined
    const existingCollectionBeforeValidate = ({ data }: { data?: unknown }) => data

    const input = deepFreeze(makeConfig({
      blocks: [makeColumnsBlock(), makeRichTextBlock(), makeBannerBlock()],
      collections: [
        {
          slug: 'pages',
          hooks: { beforeValidate: [existingCollectionBeforeValidate] },
          fields: [
            {
              name: 'content',
              type: 'blocks',
              blocks: ['columns', 'richText', 'banner', makeCardBlock()],
              admin: {
                isSortable: true,
                components: { beforeInput: ['/existing/BeforeInput'] },
              },
              hooks: {
                beforeDuplicate: [existingFieldBeforeDuplicate],
                beforeValidate: [existingFieldBeforeValidate],
              },
            },
            {
              name: 'plainBlocks',
              type: 'blocks',
              blocks: ['richText', 'banner'],
            },
            {
              name: 'optedOut',
              type: 'blocks',
              custom: { blockSlots: false },
              blocks: ['columns', makeRichTextBlock({ slug: 'inlinePlain' })],
            },
          ],
        },
        {
          slug: 'posts',
          fields: [
            { name: 'title', type: 'text' },
            { name: 'notes', type: 'blocks', blocks: [makeRichTextBlock({ slug: 'postNote' })] },
          ],
        },
      ],
      i18n: {
        translations: {
          en: {
            custom: { keepMe: 'yes' },
            'plugin-block-slots': { title: 'Custom Title' },
          },
          fr: {
            custom: { bonjour: 'oui' },
          },
        },
      },
    }))

    const output = plugin(input) as Config

    // Config-level blocks used in target field get parent + slot once
    const outColumns = output.blocks?.find((b) => b.slug === 'columns')!
    const outRichText = output.blocks?.find((b) => b.slug === 'richText')!
    const outBanner = output.blocks?.find((b) => b.slug === 'banner')!
    expect(fieldNames(outColumns.fields)).toEqual(['gap', 'parent', 'slot'])
    expect(fieldNames(outRichText.fields)).toEqual(['body', 'parent', 'slot'])
    expect(fieldNames(outBanner.fields)).toEqual(['heading', 'parent', 'slot'])

    for (const fieldName of ['parent', 'slot']) {
      const f = outColumns.fields.find((x): x is TextField => x.type === 'text' && x.name === fieldName)!
      expect(f.type).toBe('text')
      expect(f.admin?.hidden).toBe(true)
      expect(f.localized).toBeUndefined()
      expect(f.hooks?.beforeValidate?.length).toBe(1)
    }

    const pages = output.collections!.find((c) => c.slug === 'pages')!
    const contentField = pages.fields[0] as BlocksField
    const plainField = pages.fields[1] as BlocksField
    const optedOutField = pages.fields[2] as BlocksField

    // Inline block inside target field gets parent + slot
    const inlineCard = contentField.blocks[3] as Block
    expect(fieldNames(inlineCard.fields)).toEqual(['title', 'parent', 'slot'])

    // Target field sets custom Field component while preserving existing admin props and beforeInput
    expect(contentField.admin?.isSortable).toBe(true)
    expect(contentField.admin?.components?.beforeInput).toEqual(['/existing/BeforeInput'])
    const clientEntry = contentField.admin?.components?.Field as {
      path: string
      clientProps: { registry: Record<string, unknown> }
    }
    expect(clientEntry.path).toBe('@webflare/payload-block-slots/client#BlockTree')
    expect(JSON.parse(JSON.stringify(clientEntry.clientProps.registry))).toEqual({
      columns: {
        slots: {
          left: { label: { en: 'Left', de: 'Links' } },
          right: { accepts: ['richText', 'card'], label: { en: 'Right', de: 'Rechts' } },
        },
      },
      banner: { placement: 'topLevel' },
      card: { placement: 'slotOnly' },
    })

    expect(contentField.hooks?.beforeDuplicate).toHaveLength(2)
    expect(contentField.hooks?.beforeDuplicate?.[0]).toBe(existingFieldBeforeDuplicate)
    expect(contentField.hooks?.beforeValidate).toHaveLength(2)
    expect(contentField.hooks?.beforeValidate?.[0]).toBe(existingFieldBeforeValidate)

    // Untouched fields (no slot-declaring blocks, and opted-out field)
    expect(plainField.admin?.isSortable).toBeUndefined()
    expect(plainField.admin?.components?.Field).toBeUndefined()
    expect(plainField.hooks).toBeUndefined()

    expect(optedOutField.admin?.isSortable).toBeUndefined()
    expect(optedOutField.admin?.components?.Field).toBeUndefined()
    expect(optedOutField.hooks).toBeUndefined()
    const inlinePlain = optedOutField.blocks[1] as Block
    expect(fieldNames(inlinePlain.fields)).toEqual(['body'])

    // Collection hooks appended on pages, untouched on posts
    expect(pages.hooks?.beforeValidate).toHaveLength(2)
    expect(pages.hooks?.beforeValidate?.[1]).toBe(existingCollectionBeforeValidate)
    const posts = output.collections!.find((c) => c.slug === 'posts')!
    expect(posts.hooks).toBeUndefined()

    // Translations deep-merged without overwriting existing keys or other languages/namespaces
    const i18nTranslations = output.i18n?.translations as Record<string, Record<string, Record<string, string>>>
    expect(i18nTranslations.en?.custom?.keepMe).toBe('yes')
    expect(i18nTranslations.en?.['plugin-block-slots']?.title).toBe('Custom Title')
    expect(i18nTranslations.en?.['plugin-block-slots']?.hint).toBe(translations.en['plugin-block-slots'].hint)
    expect(i18nTranslations.de?.['plugin-block-slots']?.title).toBe(translations.de['plugin-block-slots'].title)
    expect(i18nTranslations.fr?.custom?.bonjour).toBe('oui')
  })

  it('discovers nested target fields across array, group, row, collapsible, named/unnamed tabs and block rows', () => {
    const innerTarget = (name: string): BlocksField => ({
      name,
      type: 'blocks',
      blocks: ['columns', 'richText'],
    })

    const wrapperBlock: Block = {
      slug: 'wrapper',
      fields: [innerTarget('nestedInConfigBlock')],
    }

    const input = deepFreeze(makeConfig({
      blocks: [makeColumnsBlock(), makeRichTextBlock(), wrapperBlock],
      collections: [
        {
          slug: 'nested',
          fields: [
            { name: 'items', type: 'array', fields: [innerTarget('inArray')] },
            { name: 'layout', type: 'group', fields: [innerTarget('inNamedGroup')] },
            { type: 'group', fields: [innerTarget('inUnnamedGroup')] },
            { type: 'row', fields: [innerTarget('inRow')] },
            { type: 'collapsible', label: 'More', fields: [innerTarget('inCollapsible')] },
            {
              type: 'tabs',
              tabs: [
                { name: 'mainTab', fields: [innerTarget('inNamedTab')] },
                { label: 'Extra', fields: [innerTarget('inUnnamedTab')] },
              ],
            },
            {
              name: 'outerBlocks',
              type: 'blocks',
              blocks: [
                'wrapper',
                { slug: 'inlineWrapper', fields: [innerTarget('nestedInInlineBlock')] },
              ],
            },
          ],
        },
        {
          slug: 'viaConfigBlockOnly',
          fields: [{ name: 'outer', type: 'blocks', blocks: ['wrapper'] }],
        },
      ],
      globals: [
        {
          slug: 'homepage',
          fields: [{ name: 'blocks', type: 'blocks', blocks: ['columns', 'richText'] }],
        },
      ],
    }))

    const output = blockSlotsPlugin()(input) as Config

    const nestedCol = output.collections!.find((c) => c.slug === 'nested')!
    expect(nestedCol.hooks?.beforeValidate).toHaveLength(1)

    const viaConfigOnly = output.collections!.find((c) => c.slug === 'viaConfigBlockOnly')!
    expect(viaConfigOnly.hooks?.beforeValidate).toHaveLength(1)

    const homepage = output.globals!.find((g) => g.slug === 'homepage')!
    expect(homepage.hooks?.beforeValidate).toHaveLength(1)

    const findBlocksField = (fields: readonly Field[], targetName: string): BlocksField | undefined => {
      for (const f of fields) {
        if (f.type === 'blocks') {
          if (f.name === targetName) return f
          for (const entry of f.blocks) {
            if (typeof entry !== 'string') {
              const found = findBlocksField(entry.fields, targetName)
              if (found) return found
            }
          }
        } else if (f.type === 'array' || f.type === 'group' || f.type === 'row' || f.type === 'collapsible') {
          const found = findBlocksField(f.fields, targetName)
          if (found) return found
        } else if (f.type === 'tabs') {
          for (const tab of f.tabs) {
            const found = findBlocksField(tab.fields, targetName)
            if (found) return found
          }
        }
      }
      return undefined
    }

    for (const name of [
      'inArray',
      'inNamedGroup',
      'inUnnamedGroup',
      'inRow',
      'inCollapsible',
      'inNamedTab',
      'inUnnamedTab',
      'nestedInInlineBlock',
    ]) {
      const f = findBlocksField(nestedCol.fields, name)
      expect((f?.admin?.components?.Field as { path: string } | undefined)?.path).toBe(
        '@webflare/payload-block-slots/client#BlockTree',
      )
    }

    const outWrapper = output.blocks!.find((b) => b.slug === 'wrapper')!
    const inConfigWrapper = findBlocksField(outWrapper.fields, 'nestedInConfigBlock')
    expect((inConfigWrapper?.admin?.components?.Field as { path: string } | undefined)?.path).toBe(
      '@webflare/payload-block-slots/client#BlockTree',
    )
    // wrapper itself is not inside a target field, so it does not get parent/slot
    expect(fieldNames(outWrapper.fields)).toEqual(['nestedInConfigBlock'])
  })

  it('throws a clear config error when a block in a target field already defines parent or slot', () => {
    const withParent = makeConfig({
      blocks: [makeColumnsBlock(), makeRichTextBlock({ slug: 'badInline', fields: [{ name: 'parent', type: 'text' }] })],
      collections: [{ slug: 'pages', fields: [{ name: 'blocks', type: 'blocks', blocks: ['columns', 'badInline'] }] }],
    })
    expect(() => blockSlotsPlugin()(withParent)).toThrow(/badInline.*parent/)

    const withSlotInRow = makeConfig({
      collections: [
        {
          slug: 'pages',
          fields: [
            {
              name: 'blocks',
              type: 'blocks',
              blocks: [
                makeColumnsBlock(),
                {
                  slug: 'rowConflict',
                  fields: [{ type: 'row', fields: [{ name: 'slot', type: 'text' }] }],
                },
              ],
            },
          ],
        },
      ],
    })
    expect(() => blockSlotsPlugin()(withSlotInRow)).toThrow(/rowConflict.*slot/)

    // A nested named group containing a `parent` field does not collide with the block's top-level `parent`
    const nestedGroupAllowed = makeConfig({
      collections: [
        {
          slug: 'pages',
          fields: [
            {
              name: 'blocks',
              type: 'blocks',
              blocks: [
                makeColumnsBlock(),
                {
                  slug: 'nestedOk',
                  fields: [{ name: 'meta', type: 'group', fields: [{ name: 'parent', type: 'text' }] }],
                },
              ],
            },
          ],
        },
      ],
    })
    expect(() => blockSlotsPlugin()(nestedGroupAllowed)).not.toThrow()
  })

  it('supports disabled mode: keeps parent/slot fields, adds no field or collection hooks, no admin component and no translations', () => {
    const input = deepFreeze(makeConfig({
      blocks: [makeColumnsBlock(), makeRichTextBlock()],
      collections: [
        {
          slug: 'pages',
          fields: [{ name: 'content', type: 'blocks', blocks: ['columns', 'richText', makeCardBlock()] }],
        },
      ],
      globals: [
        {
          slug: 'site',
          fields: [{ name: 'content', type: 'blocks', blocks: ['columns', 'richText'] }],
        },
      ],
    }))

    const output = blockSlotsPlugin({ disabled: true })(input) as Config

    const outColumns = output.blocks!.find((b) => b.slug === 'columns')!
    expect(fieldNames(outColumns.fields)).toEqual(['gap', 'parent', 'slot'])

    const pages = output.collections![0]!
    const contentField = pages.fields[0] as BlocksField
    const inlineCard = contentField.blocks[2] as Block
    expect(fieldNames(inlineCard.fields)).toEqual(['title', 'parent', 'slot'])

    expect(contentField.admin).toBeUndefined()
    expect(contentField.hooks).toBeUndefined()
    expect(pages.hooks).toBeUndefined()
    expect(output.globals![0]!.hooks).toBeUndefined()
    expect(output.i18n).toBeUndefined()
  })
})

describe('blockSlotsPlugin hooks', () => {
  it('validates nested fields on drafts, merges originalDoc, and throws ValidationError with formatted paths and labels', () => {
    const config = blockSlotsPlugin()(makeConfig({
      blocks: [makeColumnsBlock(), makeRichTextBlock(), makeBannerBlock(), makeCardBlock()],
      collections: [
        {
          slug: 'pages',
          fields: [
            {
              name: 'rows',
              type: 'array',
              fields: [{ name: 'blocks', type: 'blocks', blocks: ['columns', 'richText', 'banner', 'card'] }],
            },
            {
              name: 'layout',
              type: 'group',
              fields: [
                {
                  type: 'tabs',
                  tabs: [
                    {
                      name: 'main',
                      fields: [{ name: 'blocks', type: 'blocks', blocks: ['columns', 'richText', 'banner', 'card'] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      globals: [
        {
          slug: 'home',
          fields: [{ name: 'blocks', type: 'blocks', blocks: ['columns', 'richText', 'banner', 'card'] }],
        },
      ],
    })) as Config

    const collectionHook = config.collections![0]!.hooks!.beforeValidate![0]!
    const globalHook = config.globals![0]!.hooks!.beforeValidate![0]!

    const req = makeReq('en')

    // Valid draft passes and returns data unchanged
    const validData = {
      _status: 'draft',
      rows: [
        {
          blocks: [
            { id: 'c1', blockType: 'columns' },
            { id: 'k1', blockType: 'card', parent: 'c1', slot: 'right' },
          ],
        },
      ],
    }
    const validResult = collectionHook({
      data: validData,
      originalDoc: {},
      req,
      collection: config.collections![0] as never,
      context: {},
      operation: 'update',
    })
    expect(validResult).toBe(validData)

    // Invalid draft across nested array + named group/tab throws ValidationError
    const invalidDraft = {
      _status: 'draft',
      rows: [
        {
          blocks: [
            { id: 'c1', blockType: 'columns' },
            { id: 'b1', blockType: 'banner', parent: 'c1', slot: 'left' },
            { id: 'k1', blockType: 'card' },
            { id: 'c2', blockType: 'columns', parent: 'c1', slot: 'right' },
          ],
        },
      ],
      layout: {
        main: {
          blocks: [{ id: 'orphan', blockType: 'richText', parent: 'missing', slot: 'left' }],
        },
      },
    }

    let caught: unknown
    try {
      collectionHook({
        data: invalidDraft,
        originalDoc: {},
        req,
        collection: config.collections![0] as never,
        context: {},
        operation: 'update',
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(ValidationError)
    const validationErr = caught as ValidationError
    expect(validationErr.data.collection).toBe('pages')
    expect(validationErr.data.errors).toEqual([
      {
        path: 'rows.0.blocks.1.parent',
        message: 'plugin-block-slots:topLevelOnly|{"blockType":"Banner"}',
        label:
          'plugin-block-slots:errorLabel|{"position":2,"blockType":"Banner","message":"plugin-block-slots:topLevelOnly|{\\"blockType\\":\\"Banner\\"}"}',
      },
      {
        path: 'rows.0.blocks.2.parent',
        message: 'plugin-block-slots:slotOnly|{"blockType":"Card"}',
        label:
          'plugin-block-slots:errorLabel|{"position":3,"blockType":"Card","message":"plugin-block-slots:slotOnly|{\\"blockType\\":\\"Card\\"}"}',
      },
      {
        path: 'rows.0.blocks.3.parent',
        message:
          'plugin-block-slots:childNotAccepted|{"blockType":"Columns","parentBlockType":"Columns","slot":"Right"}',
        label:
          'plugin-block-slots:errorLabel|{"position":4,"blockType":"Columns","message":"plugin-block-slots:childNotAccepted|{\\"blockType\\":\\"Columns\\",\\"parentBlockType\\":\\"Columns\\",\\"slot\\":\\"Right\\"}"}',
      },
      {
        path: 'layout.main.blocks.0.parent',
        message: 'plugin-block-slots:parentNotFound',
        label:
          'plugin-block-slots:errorLabel|{"position":1,"blockType":"Rich Text","message":"plugin-block-slots:parentNotFound"}',
      },
    ])

    // Partial update merges originalDoc so existing invalid blocks are still validated
    expect(() =>
      collectionHook({
        data: { _status: 'draft' },
        originalDoc: {
          rows: [{ blocks: [{ id: 'k1', blockType: 'card' }] }],
        },
        req: makeReq('de'),
        collection: config.collections![0] as never,
        context: {},
        operation: 'update',
      }),
    ).toThrow(ValidationError)

    // Global hook throws ValidationError with global slug
    let globalCaught: unknown
    try {
      globalHook({
        data: { blocks: [{ id: 'a', blockType: 'columns', parent: 'a', slot: 'left' }] },
        originalDoc: {},
        req,
        global: config.globals![0] as never,
        context: {},
        operation: 'update',
      })
    } catch (error) {
      globalCaught = error
    }
    expect(globalCaught).toBeInstanceOf(ValidationError)
    expect((globalCaught as ValidationError).data.global).toBe('home')
    expect((globalCaught as ValidationError).data.errors[0]?.path).toBe('blocks.0.parent')
    expect((globalCaught as ValidationError).data.errors[0]?.message).toBe('plugin-block-slots:cycle')
  })

  it('normalizes whitespace to null on parent/slot and remaps parent ids on duplicate', () => {
    const config = blockSlotsPlugin()(makeConfig({
      blocks: [makeColumnsBlock(), makeRichTextBlock()],
      collections: [
        {
          slug: 'pages',
          fields: [{ name: 'blocks', type: 'blocks', blocks: ['columns', 'richText'] }],
        },
      ],
    })) as Config

    const outColumns = config.blocks!.find((b) => b.slug === 'columns')!
    const parentField = outColumns.fields.find((f) => 'name' in f && f.name === 'parent')!
    const emptyToNull = ('hooks' in parentField ? parentField.hooks?.beforeValidate?.[0] : undefined)!
    expect(emptyToNull({ value: '' } as FieldHookArgs)).toBeNull()
    expect(emptyToNull({ value: '   ' } as FieldHookArgs)).toBeNull()
    expect(emptyToNull({ value: 'abc' } as FieldHookArgs)).toBe('abc')
    expect(emptyToNull({ value: null } as FieldHookArgs)).toBeNull()

    const blocksField = config.collections![0]!.fields[0] as BlocksField
    const rememberBlockIds = blocksField.hooks!.beforeDuplicate![0]!
    const rewriteDuplicatedParents = blocksField.hooks!.beforeValidate![0]!

    const req = makeReq()
    const originalRows = [
      { id: 'old-c1', blockType: 'columns', parent: null, slot: null },
      { id: 'old-t1', blockType: 'richText', parent: 'old-c1', slot: 'left' },
      { id: 'old-c2', blockType: 'columns', parent: 'old-c1', slot: 'right' },
      { id: 'old-t2', blockType: 'richText', parent: 'old-c2', slot: 'left' },
    ]

    // 1. beforeDuplicate records original row ids keyed by field path
    const afterBeforeDup = rememberBlockIds({
      path: ['rows', 0, 'blocks'],
      req,
      value: originalRows,
    } as unknown as FieldHookArgs)
    expect(afterBeforeDup).toBe(originalRows)

    // 2. Payload replaces row ids with new ones; beforeValidate remaps parent references by position
    const duplicatedWithNewIds = [
      { id: 'new-c1', blockType: 'columns', parent: null, slot: null },
      { id: 'new-t1', blockType: 'richText', parent: 'old-c1', slot: 'left' },
      { id: 'new-c2', blockType: 'columns', parent: 'old-c1', slot: 'right' },
      { id: 'new-t2', blockType: 'richText', parent: 'old-c2', slot: 'left' },
    ]

    const remapped = rewriteDuplicatedParents({
      path: ['rows', 0, 'blocks'],
      req,
      value: duplicatedWithNewIds,
    } as unknown as FieldHookArgs)

    expect(remapped).toEqual([
      { id: 'new-c1', blockType: 'columns', parent: null, slot: null },
      { id: 'new-t1', blockType: 'richText', parent: 'new-c1', slot: 'left' },
      { id: 'new-c2', blockType: 'columns', parent: 'new-c1', slot: 'right' },
      { id: 'new-t2', blockType: 'richText', parent: 'new-c2', slot: 'left' },
    ])

    // 3. Subsequent beforeValidate without beforeDuplicate is a no-op
    const unchanged = rewriteDuplicatedParents({
      path: ['rows', 0, 'blocks'],
      req,
      value: duplicatedWithNewIds,
    } as unknown as FieldHookArgs)
    expect(unchanged).toBe(duplicatedWithNewIds)
  })

  it('validates blocks nested inside block rows, respects German labels, and skips opted-out fields', () => {
    const wrapper: Block = {
      slug: 'wrapper',
      fields: [{ name: 'inner', type: 'blocks', blocks: ['columns', 'richText'] }],
    }
    const config = blockSlotsPlugin()(makeConfig({
      blocks: [makeColumnsBlock(), makeRichTextBlock(), wrapper],
      collections: [
        {
          slug: 'pages',
          fields: [
            { name: 'outer', type: 'blocks', blocks: ['wrapper'] },
            { name: 'ignored', type: 'blocks', custom: { blockSlots: false }, blocks: ['columns', 'richText'] },
          ],
        },
      ],
    })) as Config

    const hook = config.collections![0]!.hooks!.beforeValidate![0]!
    let caught: unknown
    try {
      hook({
        data: {
          outer: [
            {
              id: 'w1',
              blockType: 'wrapper',
              inner: [
                { id: 'c1', blockType: 'columns' },
                { id: 'c1', blockType: 'richText' },
                { id: 't1', blockType: 'richText', parent: 'c1' },
                { id: 't2', blockType: 'richText', slot: 'left' },
                { id: 't3', blockType: 'richText', parent: 'c1', slot: 'unknown' },
                { id: 'c2', blockType: 'columns', parent: 'c1', slot: 'right' },
              ],
            },
          ],
          ignored: [{ id: 'bad', blockType: 'richText', parent: 'missing', slot: 'left' }],
        },
        originalDoc: {},
        req: makeReq('de'),
        collection: config.collections![0] as never,
        context: {},
        operation: 'create',
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(ValidationError)
    const err = caught as ValidationError
    expect(err.data.errors.map((e) => [e.path, e.message])).toEqual([
      ['outer.0.inner.1.parent', 'plugin-block-slots:duplicateId'],
      ['outer.0.inner.2.parent', 'plugin-block-slots:parentWithoutSlot'],
      ['outer.0.inner.3.parent', 'plugin-block-slots:slotWithoutParent|{"slot":"Links"}'],
      ['outer.0.inner.4.parent', 'plugin-block-slots:unknownSlot|{"parentBlockType":"Spalten","slot":"unknown"}'],
      [
        'outer.0.inner.5.parent',
        'plugin-block-slots:childNotAccepted|{"blockType":"Spalten","parentBlockType":"Spalten","slot":"Rechts"}',
      ],
    ])
  })

  it('localizes slot labels for slotWithoutParent when unambiguous and falls back to raw key on conflict or unknown slot', () => {
    const sidebar: Block = {
      slug: 'sidebar',
      labels: { singular: { en: 'Sidebar', de: 'Seitenleiste' }, plural: { en: 'Sidebars', de: 'Seitenleisten' } },
      custom: {
        blockSlots: {
          slots: {
            body: { label: { en: 'Body', de: 'Inhalt' } },
            right: { label: { en: 'Right', de: 'Rechts' } },
          },
        } satisfies BlockSlotsConfig,
      },
      fields: [],
    }
    const panel: Block = {
      slug: 'panel',
      labels: { singular: { en: 'Panel', de: 'Bereich' }, plural: { en: 'Panels', de: 'Bereiche' } },
      custom: {
        blockSlots: {
          slots: {
            body: { label: { en: 'Body', de: 'Hauptbereich' } },
          },
        } satisfies BlockSlotsConfig,
      },
      fields: [],
    }

    const config = blockSlotsPlugin()(makeConfig({
      blocks: [makeColumnsBlock(), makeRichTextBlock(), sidebar, panel],
      collections: [
        {
          slug: 'pages',
          fields: [{ name: 'blocks', type: 'blocks', blocks: ['columns', 'richText', 'sidebar', 'panel'] }],
        },
      ],
    })) as Config

    const hook = config.collections![0]!.hooks!.beforeValidate![0]!
    const run = (blocks: Record<string, unknown>[], lang: string) => {
      try {
        hook({
          data: { blocks },
          originalDoc: {},
          req: makeReq(lang),
          collection: config.collections![0] as never,
          context: {},
          operation: 'create',
        })
        return []
      } catch (error) {
        expect(error).toBeInstanceOf(ValidationError)
        return (error as ValidationError).data.errors.map((e) => [e.path, e.message])
      }
    }

    const blocks = [
      { id: 'p1', blockType: 'panel' },
      { id: 't1', blockType: 'richText', slot: 'right' },
      { id: 't2', blockType: 'richText', slot: 'body' },
      { id: 't3', blockType: 'richText', slot: 'undeclared' },
      { id: 't4', blockType: 'richText', parent: 'p1', slot: 'right' },
      { id: 't5', blockType: 'richText', parent: 'p1', slot: 'undeclared' },
    ]

    expect(run(blocks, 'de')).toEqual([
      ['blocks.1.parent', 'plugin-block-slots:slotWithoutParent|{"slot":"Rechts"}'],
      ['blocks.2.parent', 'plugin-block-slots:slotWithoutParent|{"slot":"body"}'],
      ['blocks.3.parent', 'plugin-block-slots:slotWithoutParent|{"slot":"undeclared"}'],
      ['blocks.4.parent', 'plugin-block-slots:unknownSlot|{"parentBlockType":"Bereich","slot":"right"}'],
      ['blocks.5.parent', 'plugin-block-slots:unknownSlot|{"parentBlockType":"Bereich","slot":"undeclared"}'],
    ])

    // In English both sidebar.body and panel.body translate to "Body", so the label is unambiguous
    expect(run([{ id: 't2', blockType: 'richText', slot: 'body' }], 'en')).toEqual([
      ['blocks.0.parent', 'plugin-block-slots:slotWithoutParent|{"slot":"Body"}'],
    ])
  })
})
