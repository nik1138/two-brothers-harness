import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { findInvalidationKey, findMatches, nextMatch, prevMatch } from './find'
import type { FindMatch } from './find'
import { matchesBinding } from './keybindings'
import type { KeyBinding } from './keybindings'
import { applyProgrammaticFollow } from './followScroll'
import type { FollowState } from './followScroll'

const FIND_TEXT_SELECTOR = [
  '.bubble-title',
  '.bubble-body',
  '.dissent-note',
  '.system-activity',
  '.tool-header',
  '.approval-header',
  '.approval-body',
  '.audit-header',
].join(', ')

const FIND_HIGHLIGHT_ALL = 'two-brothers-find'
const FIND_HIGHLIGHT_ACTIVE = 'two-brothers-find-active'
const FIND_SCROLL_PAD = 16

interface FindTextBlock {
  text: string
  nodes: Text[]
  el: HTMLElement
}

interface FindHighlightRegistry {
  set(name: string, highlight: Highlight): void
  delete(name: string): void
}

const findHighlights: FindHighlightRegistry | null = (() => {
  if (typeof CSS === 'undefined' || typeof Highlight !== 'function') return null
  const registry = (CSS as unknown as { highlights?: unknown }).highlights
  if (!registry || typeof (registry as FindHighlightRegistry).set !== 'function') return null
  return registry as FindHighlightRegistry
})()

export interface UseTranscriptFindOptions {
  scrollEl: Ref<HTMLElement | null>
  visibleTimeline: MaybeRefOrGetter<readonly unknown[] | null | undefined>
  auditVisible: MaybeRefOrGetter<boolean>
  expandedFolds: MaybeRefOrGetter<ReadonlySet<string> | null | undefined>
  liveRunId: MaybeRefOrGetter<string | null | undefined>
  dockedApprovalId: MaybeRefOrGetter<string | null | undefined>
  findBinding: MaybeRefOrGetter<KeyBinding>
  keepPinnedToBottom: () => void
  followState: Ref<FollowState>
}

export function useTranscriptFind(options: UseTranscriptFindOptions) {
  const findOpen = ref(false)
  const findQuery = ref('')
  const findCaseSensitive = ref(false)
  const findActiveIndex = ref(-1)
  const findTotal = ref(0)
  const findInputEl = ref<HTMLInputElement | null>(null)

  const findStatus = computed(() => {
    if (!findOpen.value || findQuery.value.trim() === '') return ''
    if (findTotal.value === 0) return 'No results'
    return `${findActiveIndex.value + 1}/${findTotal.value}`
  })

  let findBlocks: FindTextBlock[] | null = null
  let findResults: FindMatch[] = []
  let findReturnFocus: HTMLElement | null = null

  function collectFindBlocks(): FindTextBlock[] {
    const root = options.scrollEl.value
    if (!root) return []
    const blocks: FindTextBlock[] = []
    for (const el of root.querySelectorAll<HTMLElement>(FIND_TEXT_SELECTOR)) {
      if (el.closest('[data-find-skip]')) continue
      const nodes: Text[] = []
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node !== null) {
        const text = node as Text
        if (text.data.length > 0) nodes.push(text)
        node = walker.nextNode()
      }
      if (nodes.length === 0) continue
      blocks.push({ text: nodes.map((text) => text.data).join(''), nodes, el })
    }
    return blocks
  }

  function findTextPoint(block: FindTextBlock, target: number): { node: Text; offset: number } | null {
    if (target === block.text.length) {
      const last = block.nodes[block.nodes.length - 1]
      return last ? { node: last, offset: last.data.length } : null
    }
    let base = 0
    for (const node of block.nodes) {
      const end = base + node.data.length
      if (target >= base && target < end) return { node, offset: target - base }
      base = end
    }
    return null
  }

  function findRange(match: FindMatch): Range | null {
    const block = findBlocks?.[match.blockIndex]
    if (!block) return null
    const start = findTextPoint(block, match.start)
    const end = findTextPoint(block, match.end)
    if (!start || !end) return null
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  }

  function clearFindHighlights() {
    findHighlights?.delete(FIND_HIGHLIGHT_ALL)
    findHighlights?.delete(FIND_HIGHLIGHT_ACTIVE)
  }

  function paintFindHighlights() {
    if (!findHighlights) return
    const ranges: Range[] = []
    for (const match of findResults) {
      const range = findRange(match)
      if (range) ranges.push(range)
    }
    if (ranges.length === 0) {
      clearFindHighlights()
      return
    }
    const activeResult =
      findActiveIndex.value >= 0 ? findResults[findActiveIndex.value] : undefined
    const activeRange = activeResult ? findRange(activeResult) : null
    try {
      const allHighlight = new Highlight(...ranges)
      allHighlight.priority = 0
      findHighlights.set(FIND_HIGHLIGHT_ALL, allHighlight)
      if (activeRange) {
        const activeHighlight = new Highlight(activeRange)
        activeHighlight.priority = 1
        findHighlights.set(FIND_HIGHLIGHT_ACTIVE, activeHighlight)
      } else {
        findHighlights.delete(FIND_HIGHLIGHT_ACTIVE)
      }
    } catch {
      clearFindHighlights()
    }
  }

  function scrollRectIntoBand(target: DOMRect) {
    const el = options.scrollEl.value
    if (!el) return
    const view = el.getBoundingClientRect()
    let delta = 0
    if (target.top < view.top + FIND_SCROLL_PAD) {
      delta = target.top - view.top - FIND_SCROLL_PAD
    } else if (target.bottom > view.bottom - FIND_SCROLL_PAD) {
      delta = target.bottom - view.bottom + FIND_SCROLL_PAD
    }
    if (delta === 0) return
    const top = Math.max(0, Math.min(el.scrollTop + delta, el.scrollHeight - el.clientHeight))
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({ top, behavior: reduceMotion ? 'auto' : 'smooth' })
    options.followState.value = applyProgrammaticFollow(options.followState.value, {
      scrollHeight: el.scrollHeight,
      scrollTop: top,
      clientHeight: el.clientHeight,
    })
  }

  function revealActiveMatch() {
    const match = findActiveIndex.value >= 0 ? findResults[findActiveIndex.value] : undefined
    const el = options.scrollEl.value
    if (!match || !el) return
    const range = findRange(match)
    if (!range) return
    const rect = range.getBoundingClientRect()
    const block = findBlocks?.[match.blockIndex]
    const target =
      rect.width > 0 || rect.height > 0 ? rect : (block?.el.getBoundingClientRect() ?? null)
    if (!target) return
    scrollRectIntoBand(target)
  }

  function rebuildFind(resetActive: boolean) {
    if (findBlocks === null) findBlocks = collectFindBlocks()
    findResults = findMatches(findBlocks.map((b) => ({ text: b.text })), findQuery.value, {
      caseSensitive: findCaseSensitive.value,
    })
    const total = findResults.length
    findTotal.value = total
    if (total === 0) {
      findActiveIndex.value = -1
    } else if (resetActive || findActiveIndex.value < 0 || findActiveIndex.value >= total) {
      findActiveIndex.value = 0
    }
    paintFindHighlights()
  }

  function moveFind(direction: 1 | -1) {
    if (findTotal.value === 0) return
    findActiveIndex.value =
      direction === 1
        ? nextMatch(findActiveIndex.value, findTotal.value)
        : prevMatch(findActiveIndex.value, findTotal.value)
    paintFindHighlights()
    revealActiveMatch()
  }

  function findLayerAbove(): boolean {
    return (
      document.querySelector('[role="dialog"]') !== null ||
      document.querySelector('.chat-shell[inert]') !== null
    )
  }

  function openFind() {
    if (findLayerAbove()) return
    if (findOpen.value) {
      findInputEl.value?.focus()
      findInputEl.value?.select()
      return
    }
    const active = document.activeElement
    findReturnFocus = active instanceof HTMLElement ? active : null
    findOpen.value = true
    void nextTick(() => {
      if (!findOpen.value) return
      findInputEl.value?.focus()
      findInputEl.value?.select()
      options.keepPinnedToBottom()
      rebuildFind(true)
      revealActiveMatch()
    })
  }

  function closeFind() {
    if (!findOpen.value) return
    findOpen.value = false
    findActiveIndex.value = -1
    findTotal.value = 0
    findResults = []
    findBlocks = null
    clearFindHighlights()
    const back = findReturnFocus
    findReturnFocus = null
    if (back?.isConnected) back.focus({ preventScroll: true })
    void nextTick(options.keepPinnedToBottom)
  }

  function onFindEnter(event: KeyboardEvent) {
    if (event.isComposing) return
    event.preventDefault()
    moveFind(event.shiftKey ? -1 : 1)
  }

  function onFindKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return
    if (event.key === 'Escape') {
      if (!findOpen.value || findLayerAbove()) return
      event.preventDefault()
      closeFind()
      return
    }
    if (event.repeat) return
    if (!matchesBinding(event, toValue(options.findBinding))) return
    if (findLayerAbove()) return
    event.preventDefault()
    openFind()
  }

  watch([findQuery, findCaseSensitive], () => {
    if (!findOpen.value) return
    rebuildFind(true)
    revealActiveMatch()
  })

  function invalidateFindBlocks(): void {
    findBlocks = null
    if (!findOpen.value) return
    void nextTick(() => {
      findBlocks = null
      if (!findOpen.value) return
      rebuildFind(false)
    })
  }

  const findCacheKey = computed(() =>
    findInvalidationKey({
      timeline: toValue(options.visibleTimeline),
      auditVisible: toValue(options.auditVisible),
      expandedFolds: toValue(options.expandedFolds),
      liveRunId: toValue(options.liveRunId),
      dockedApprovalId: toValue(options.dockedApprovalId),
    }),
  )

  watch(findCacheKey, invalidateFindBlocks)

  onMounted(() => {
    window.addEventListener('keydown', onFindKeydown, true)
  })

  onUnmounted(() => {
    window.removeEventListener('keydown', onFindKeydown, true)
    clearFindHighlights()
  })

  return {
    findOpen,
    findQuery,
    findCaseSensitive,
    findActiveIndex,
    findTotal,
    findInputEl,
    findStatus,
    openFind,
    closeFind,
    onFindEnter,
    onFindKeydown,
    moveFind,
    scrollRectIntoBand,
    revealActiveMatch,
    invalidateFindBlocks,
    findLayerAbove,
  }
}
