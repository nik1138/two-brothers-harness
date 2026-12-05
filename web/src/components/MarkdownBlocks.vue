<script lang="ts">
import { defineComponent, h } from 'vue'
import type { PropType, VNode } from 'vue'
import { parseMarkdown } from '../markdown'
import type { MarkdownBlock, MarkdownInline } from '../markdown'
import type { ChatMessage } from '../chat'

// -- markdown body rendering -------------------------------------------------
// parseMarkdown() returns a typed tree; every string becomes a Vue text node,
// so payload HTML is escaped by the DOM. Link protocols are allow-listed in
// markdown.ts and no v-html is used anywhere in this view.

type InlineChild = VNode | string

function inlineNodes(nodes: MarkdownInline[]): InlineChild[] {
  const out: InlineChild[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        out.push(node.text)
        break
      case 'break':
        out.push(h('br'))
        break
      case 'code':
        out.push(h('code', { class: 'md-inline-code' }, node.text))
        break
      case 'strong':
        out.push(h('strong', null, inlineNodes(node.children)))
        break
      case 'em':
        out.push(h('em', null, inlineNodes(node.children)))
        break
      case 'link':
        out.push(
          h(
            'a',
            { class: 'body-link', href: node.url, target: '_blank', rel: 'noopener noreferrer' },
            inlineNodes(node.children),
          ),
        )
        break
    }
  }
  return out
}

function renderBlock(block: MarkdownBlock): VNode {
  switch (block.type) {
    case 'paragraph':
      return h('p', { class: 'md-p' }, inlineNodes(block.inlines))
    case 'heading':
      return h(
        `h${block.level}`,
        { class: ['md-heading', `md-h${block.level}`] },
        inlineNodes(block.inlines),
      )
    case 'code':
      return h('div', { class: 'md-code' }, [
        block.lang ? h('span', { class: 'md-code-lang' }, block.lang) : null,
        h('pre', { class: 'md-pre' }, [h('code', null, block.text)]),
      ])
    case 'list': {
      const items = block.items.map((item, i) =>
        h('li', { key: i, class: ['md-li', `md-li-l${item.level}`] }, inlineNodes(item.inlines)),
      )
      return block.ordered
        ? h('ol', { class: 'md-list', start: block.start }, items)
        : h('ul', { class: 'md-list' }, items)
    }
    case 'quote':
      return h(
        'blockquote',
        { class: 'md-quote' },
        block.lines.map((line, i) =>
          h('p', { key: i, class: 'md-quote-line' }, inlineNodes(line)),
        ),
      )
    case 'table':
      return h('div', { class: 'md-table-wrap' }, [
        h('table', { class: 'md-table' }, [
          h('thead', null, [
            h(
              'tr',
              null,
              block.header.map((cell, ci) =>
                h(
                  'th',
                  { key: ci, class: `md-align-${block.align[ci] ?? 'left'}` },
                  inlineNodes(cell),
                ),
              ),
            ),
          ]),
          h(
            'tbody',
            null,
            block.rows.map((row, ri) =>
              h(
                'tr',
                { key: ri },
                row.map((cell, ci) =>
                  h(
                    'td',
                    { key: ci, class: `md-align-${block.align[ci] ?? 'left'}` },
                    inlineNodes(cell),
                  ),
                ),
              ),
            ),
          ),
        ]),
      ])
    case 'rule':
      return h('hr', { class: 'md-rule' })
    case 'note':
      return h('p', { class: 'md-note' }, block.text)
  }
}

const MarkdownBlockView = defineComponent({
  name: 'MarkdownBlockView',
  props: {
    block: { type: Object as PropType<MarkdownBlock>, required: true },
  },
  setup(blockProps) {
    return () => renderBlock(blockProps.block)
  },
})

export const markdownCache = new WeakMap<ChatMessage, MarkdownBlock[]>()

export function markdownBlocks(m: ChatMessage): MarkdownBlock[] {
  if (!m.body) return []
  let blocks = markdownCache.get(m)
  if (!blocks) {
    blocks = parseMarkdown(m.body)
    markdownCache.set(m, blocks)
  }
  return blocks
}

export default defineComponent({
  name: 'MarkdownBlocks',
  props: {
    blocks: { type: Array as PropType<MarkdownBlock[]>, required: true },
  },
  setup(props) {
    return () => props.blocks.map((block, k) => h(MarkdownBlockView, { key: k, block }))
  },
})
</script>

<style>
/* Markdown body: rendered through MarkdownBlocks (runtime render functions),
   whose descendants do not receive the scoped-CSS attribute. Every rule is
   prefixed by .md-body / .bubble-body so nothing leaks. */
.bubble-body.md-body {
  white-space: normal;
  overflow-wrap: anywhere;
}

.md-body > :first-child {
  margin-top: 0;
}

.md-body > :last-child {
  margin-bottom: 0;
}

.md-body .md-p {
  margin: 0.35rem 0;
}

.md-body .md-heading {
  margin: 0.7rem 0 0.3rem;
  line-height: 1.35;
  font-weight: 600;
}

.md-body .md-h1 {
  font-size: 1.25rem;
}

.md-body .md-h2 {
  font-size: 1.15rem;
}

.md-body .md-h3 {
  font-size: 1.05rem;
}

.md-body .md-h4,
.md-body .md-h5,
.md-body .md-h6 {
  font-size: 0.95rem;
}

.md-body .md-list {
  margin: 0.35rem 0;
  padding-left: 1.3rem;
}

.md-body .md-li {
  margin: 0.15rem 0;
  overflow-wrap: anywhere;
}

.md-body .md-li-l1 {
  margin-left: 1.1rem;
}

.md-body .md-li-l2 {
  margin-left: 2.2rem;
}

.md-body .md-li-l3 {
  margin-left: 3.3rem;
}

.md-body .md-inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 0.88em;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-xs);
  padding: 0.02rem 0.3rem;
}

.md-body .md-code {
  margin: 0.45rem 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-hover);
  overflow: hidden;
}

.md-body .md-code-lang {
  display: block;
  padding: 0.22rem 0.6rem;
  border-bottom: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 0.7rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.md-body .md-pre {
  margin: 0;
  padding: var(--space-2) 0.65rem;
  overflow-x: auto;
  font-size: 0.85em;
  line-height: 1.45;
}

.md-body .md-pre code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  white-space: pre;
}

.md-body .md-quote {
  margin: 0.45rem 0;
  padding-left: 0.7rem;
  border-left: 3px solid var(--border-strong);
  color: var(--text-secondary);
}

.md-body .md-quote-line {
  margin: 0.15rem 0;
}

.md-body .md-table-wrap {
  margin: 0.45rem 0;
  overflow-x: auto;
}

.md-body .md-table {
  border-collapse: collapse;
  font-size: 0.88rem;
}

.md-body .md-table th,
.md-body .md-table td {
  border: 1px solid var(--border-subtle);
  padding: var(--space-1) 0.55rem;
  text-align: left;
}

.md-body .md-table th {
  background: var(--surface-hover);
  font-weight: 600;
}

.md-body .md-align-center {
  text-align: center;
}

.md-body .md-align-right {
  text-align: right;
}

.md-body .md-rule {
  margin: 0.7rem 0;
  border: 0;
  border-top: 1px solid var(--border-subtle);
}

.md-body .md-note {
  margin: var(--space-2) 0 0;
  color: var(--text-secondary);
  font-size: 0.78rem;
  font-style: italic;
}

.md-body .body-link {
  color: var(--accent-text);
  text-decoration: underline;
  overflow-wrap: anywhere;
}
</style>
