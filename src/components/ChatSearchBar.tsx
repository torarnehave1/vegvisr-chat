import { useState, useEffect, useRef, useCallback } from 'react'
import { Search, X, ChevronUp, ChevronDown } from 'lucide-react'
import type { AuthParams, Message, MemberProfile } from '../types/chat'
import type { ChatTransport } from '../../packages/shared-chat/src/contract'

interface Props {
  groupId: string
  auth: AuthParams
  transport: ChatTransport
  /** Currently loaded messages — used as fallback when transport.searchMessages is unavailable (e.g. direct chats). */
  loadedMessages: Message[]
  profileFor: (userId: string) => MemberProfile | undefined
  onJumpToMessage: (message: Message) => void | Promise<void>
  onClose: () => void
}

function formatResultDate(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
}

function getMatchedText(msg: Message, query: string): { text: string; fromTranscript: boolean } {
  const lower = query.toLowerCase()
  if (msg.body && msg.body.toLowerCase().includes(lower)) {
    return { text: msg.body, fromTranscript: false }
  }
  if (msg.transcript_text && msg.transcript_text.toLowerCase().includes(lower)) {
    return { text: msg.transcript_text, fromTranscript: true }
  }
  return { text: msg.body || msg.transcript_text || '', fromTranscript: false }
}

function renderSnippet(text: string, query: string) {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!query) return clean.slice(0, 140)
  const lower = clean.toLowerCase()
  const idx = lower.indexOf(query.toLowerCase())
  if (idx === -1) return clean.slice(0, 140)

  const contextBefore = 40
  const contextAfter = 80
  const start = Math.max(0, idx - contextBefore)
  const end = Math.min(clean.length, idx + query.length + contextAfter)
  const prefix = start > 0 ? '\u2026' : ''
  const suffix = end < clean.length ? '\u2026' : ''
  const before = clean.slice(start, idx)
  const match = clean.slice(idx, idx + query.length)
  const after = clean.slice(idx + query.length, end)

  return (
    <>
      {prefix}
      {before}
      <mark className="rounded bg-notice-soft px-0.5 text-ink font-medium">{match}</mark>
      {after}
      {suffix}
    </>
  )
}

export function ChatSearchBar({
  groupId,
  auth,
  transport,
  loadedMessages,
  profileFor,
  onJumpToMessage,
  onClose,
}: Props) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Message[]>([])
  const [activeIndex, setActiveIndex] = useState(-1)
  const [searching, setSearching] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [nextBefore, setNextBefore] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [hasSearched, setHasSearched] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const reqIdRef = useRef(0)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const runSearch = useCallback(async (raw: string) => {
    const trimmed = raw.trim()
    const myReqId = ++reqIdRef.current
    if (!trimmed) {
      setResults([])
      setActiveIndex(-1)
      setHasMore(false)
      setNextBefore(null)
      setError('')
      setHasSearched(false)
      setSearching(false)
      return
    }

    setSearching(true)
    setError('')

    if (!transport.searchMessages) {
      const lower = trimmed.toLowerCase()
      const matched = loadedMessages
        .filter(m =>
          m.message_type !== 'bot_thinking' &&
          m.message_type !== 'bot_error' &&
          (m.body?.toLowerCase().includes(lower) || m.transcript_text?.toLowerCase().includes(lower))
        )
        .sort((a, b) => b.created_at - a.created_at)
      if (myReqId !== reqIdRef.current) return
      setResults(matched)
      setActiveIndex(matched.length > 0 ? 0 : -1)
      setHasMore(false)
      setNextBefore(null)
      setHasSearched(true)
      setSearching(false)
      return
    }

    try {
      const res = await transport.searchMessages(groupId, trimmed, auth, { limit: 50 })
      if (myReqId !== reqIdRef.current) return
      setResults(res.messages)
      setActiveIndex(res.messages.length > 0 ? 0 : -1)
      setHasMore(!!res.paging?.has_more)
      setNextBefore(res.paging?.next_before ?? null)
      setHasSearched(true)
    } catch (err) {
      if (myReqId !== reqIdRef.current) return
      setError(err instanceof Error ? err.message : 'Search failed')
      setResults([])
      setActiveIndex(-1)
      setHasMore(false)
      setNextBefore(null)
    } finally {
      if (myReqId === reqIdRef.current) setSearching(false)
    }
  }, [groupId, auth, transport, loadedMessages])

  // Debounced search as user types
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runSearch(query)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [query, runSearch])

  const loadMore = async () => {
    const trimmed = query.trim()
    if (!trimmed || !hasMore || !nextBefore || loadingMore || !transport.searchMessages) return
    setLoadingMore(true)
    const myReqId = reqIdRef.current
    try {
      const res = await transport.searchMessages(groupId, trimmed, auth, { before: nextBefore, limit: 50 })
      if (myReqId !== reqIdRef.current) return
      setResults(prev => {
        const seen = new Set(prev.map(m => m.id))
        return [...prev, ...res.messages.filter(m => !seen.has(m.id))]
      })
      setHasMore(!!res.paging?.has_more)
      setNextBefore(res.paging?.next_before ?? null)
    } catch (err) {
      if (myReqId !== reqIdRef.current) return
      setError(err instanceof Error ? err.message : 'Failed to load more results')
    } finally {
      setLoadingMore(false)
    }
  }

  const selectResult = (index: number) => {
    if (index < 0 || index >= results.length) return
    setActiveIndex(index)
    void onJumpToMessage(results[index])
  }

  const stepResult = (delta: number) => {
    if (results.length === 0) return
    const next = activeIndex === -1
      ? 0
      : (activeIndex + delta + results.length) % results.length
    selectResult(next)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (results.length > 0 && hasSearched) {
        stepResult(e.shiftKey ? -1 : 1)
      } else {
        void runSearch(query)
      }
    }
  }

  const trimmedQuery = query.trim()

  return (
    <div className="flex-shrink-0 border-b border-line bg-surface-raised">
      {/* Search input row */}
      <div className="mx-auto flex w-full max-w-5xl items-center gap-2 px-3 py-2">
        <div className="relative flex flex-1 items-center">
          <Search className="pointer-events-none absolute left-3 h-4 w-4 text-ink-faint" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search messages in this chat..."
            aria-label="Search messages in this chat"
            className="h-10 w-full rounded-lg border border-line bg-surface-sunk pl-9 pr-8 text-sm text-ink placeholder:text-ink-faint focus:border-brand focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => { setQuery(''); inputRef.current?.focus() }}
              aria-label="Clear search"
              className="absolute right-2 flex h-6 w-6 items-center justify-center rounded text-ink-faint hover:bg-surface hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Result counter & prev/next controls */}
        {trimmedQuery && (
          <div className="flex items-center gap-1 text-xs text-ink-soft">
            <span className="min-w-[3.5rem] text-center tabular-nums">
              {searching
                ? 'Searching...'
                : results.length > 0
                  ? `${activeIndex + 1} / ${results.length}${hasMore ? '+' : ''}`
                  : hasSearched
                    ? '0 / 0'
                    : ''}
            </span>
            <button
              type="button"
              onClick={() => stepResult(-1)}
              disabled={results.length === 0}
              aria-label="Previous match"
              title="Newer match (Shift+Enter)"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft hover:bg-surface-sunk hover:text-ink disabled:opacity-30"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => stepResult(1)}
              disabled={results.length === 0}
              aria-label="Next match"
              title="Older match (Enter)"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft hover:bg-surface-sunk hover:text-ink disabled:opacity-30"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          title="Close search (Esc)"
          className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-ink-soft hover:bg-surface-sunk hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Error */}
      {error && (
        <div className="mx-auto w-full max-w-5xl px-3 pb-2 text-xs text-danger">
          {error}
        </div>
      )}

      {/* Results list */}
      {trimmedQuery && !searching && hasSearched && !error && (
        <div className="mx-auto max-h-60 w-full max-w-5xl overflow-y-auto border-t border-line/60">
          {results.length === 0 ? (
            <div className="px-4 py-3 text-center text-xs text-ink-faint">
              No messages matching &ldquo;{trimmedQuery}&rdquo;
            </div>
          ) : (
            <ul className="divide-y divide-line/50">
              {results.map((msg, idx) => {
                const prof = profileFor(msg.user_id)
                const sender = prof?.displayName || msg.user_id.slice(0, 8)
                const { text, fromTranscript } = getMatchedText(msg, trimmedQuery)
                const isActive = idx === activeIndex
                return (
                  <li key={msg.id}>
                    <button
                      type="button"
                      onClick={() => selectResult(idx)}
                      className={`flex w-full flex-col gap-0.5 px-4 py-2 text-left transition-colors hover:bg-surface-sunk ${
                        isActive ? 'bg-brand-soft/60' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-ink truncate">
                          {sender}
                          {fromTranscript && (
                            <span className="ml-1.5 rounded bg-surface-sunk px-1 py-0.5 text-[10px] font-normal text-ink-faint">
                              Voice
                            </span>
                          )}
                        </span>
                        <span className="flex-shrink-0 text-[11px] text-ink-faint">
                          {formatResultDate(msg.created_at)}
                        </span>
                      </div>
                      <p className="text-xs text-ink-soft line-clamp-2 break-words">
                        {renderSnippet(text, trimmedQuery)}
                      </p>
                    </button>
                  </li>
                )
              })}
              {hasMore && (
                <li className="px-4 py-2 text-center">
                  <button
                    type="button"
                    onClick={loadMore}
                    disabled={loadingMore}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium text-brand hover:bg-brand-soft disabled:opacity-50"
                  >
                    {loadingMore ? 'Loading more...' : 'Load older matches'}
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
