import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { Search } from 'lucide-react'
import { groupTransport, fetchMemberProfiles, fetchGroupBots, moveMessage } from '../services/chat-service'
import { ChatSearchBar } from './ChatSearchBar'
import type { MessageReactions, ReactionType } from '../services/chat-service'
import { sendAiMessage } from '../services/ai-service'
import type { AiProvider, AiMessage } from '../services/ai-service'
import { usePolling } from '../hooks/usePolling'
import { MessageBubble } from './MessageBubble'
import { VoiceRecorder } from './VoiceRecorder'
import type { VoiceRecording } from '../hooks/useVoiceRecorder'
import { BotMentionDropdown } from './BotMentionDropdown'
import { EmojiPicker } from './EmojiPicker'
import { PollCreator } from './PollCreator'
import { AlertMenu } from './AlertMenu'
import type { AuthParams, Message, MemberProfile, ChatBot, Group } from '../types/chat'
import { GroupPickerModal } from './GroupPickerModal'
import { AlbumPicker } from './AlbumPicker'
import type { ChatTransport, ForwardTarget } from '../../packages/shared-chat/src/contract'
import { ChatOpsContext } from './chat-ops'

interface Props {
  /** Private two-person conversation: same tools, participant-only access, no bots or group admin. */
  direct?: boolean
  /** Every message operation for this conversation. Defaults to the group endpoints. */
  messageTransport?: ChatTransport
  groupId: string
  groupName: string
  /** user_id of the group's creator. When set, messages authored by that user
   * show an OWNER badge + amber avatar ring so admin announcements stand out
   * from regular chatter. Bot messages keep their BOT styling. */
  groupCreatedBy?: string
  /** Global role of the viewer. Superadmin gets the delete affordance on every
   * message (human or bot) in every group, matching the worker's authorisation
   * at group-chat-worker/index.js:2236-2253. */
  currentUserRole?: string
  /** True when the group is locked to owner-only posting. Members see a banner
   * instead of the composer; the owner still sees the normal composer. */
  postingLocked?: boolean
  /** Optional handler wired to the "Ask a Question" CTA shown in the locked
   * composer banner. When omitted, the banner renders without the CTA. */
  onAskQuestion?: () => void
  auth: AuthParams
  currentUserId: string
  profileVersion?: number
  onBack: () => void
  onInfo: () => void
  onSettings?: () => void
  onWhatsNew?: () => void
  hasNewFeatures?: boolean
  onSuggestions?: () => void
  hasNewSuggestions?: boolean
}

function dayLabel(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const diff = (today.getTime() - msgDay.getTime()) / 86400000
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })
}

export function GroupChat({ direct = false, messageTransport, groupId, groupName, groupCreatedBy, currentUserRole, postingLocked, onAskQuestion, auth, currentUserId, profileVersion, onBack, onInfo, onSettings, onWhatsNew, hasNewFeatures, onSuggestions, hasNewSuggestions }: Props) {
  const ops = messageTransport || groupTransport
  const readMessages = ops.fetchMessages
  const postMessage = ops.sendMessage
  const chatOps = useMemo(() => ({ transport: ops, groupId }), [ops, groupId])
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const [chatError, setChatError] = useState('')
  // Failed actions (upload, voice, reaction, forward, …) are shown, not only logged.
  const [actionError, setActionError] = useState('')
  const reportError = useCallback((action: string, err: unknown) => {
    console.error(`${action} failed:`, err)
    setActionError(`${action} failed: ${err instanceof Error ? err.message : 'unknown error'}`)
  }, [])
  const onPollError = useCallback((error: Error) => { setChatError(error.message); if (direct) setMessages(new Map()) }, [direct])
  const [messages, setMessages] = useState<Map<number, Message>>(new Map())
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [loading, setLoading] = useState(true)
  const [hasMore, setHasMore] = useState(false)
  const [nextBefore, setNextBefore] = useState<number | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [aiMode, setAiMode] = useState(false)
  const [aiProvider, setAiProvider] = useState<AiProvider>('grok')
  const [aiHistory, setAiHistory] = useState<AiMessage[]>([])
  const [profiles, setProfiles] = useState<Map<string, MemberProfile>>(new Map())
  const [bots, setBots] = useState<ChatBot[]>([])
  const [mentionFilter, setMentionFilter] = useState<string | null>(null) // null = dropdown hidden
  const [activeBotBanner, setActiveBotBanner] = useState<ChatBot | null>(null)
  const [pendingMedia, setPendingMedia] = useState<{ file: File; previewUrl: string } | null>(null)
  const [showPollCreator, setShowPollCreator] = useState(false)
  const [creatingPoll, setCreatingPoll] = useState(false)
  const [allReactions, setAllReactions] = useState<Record<number, MessageReactions>>({})
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  // Forward / move modals: when a message is staged, the GroupPickerModal opens
  // with the user's other groups. Picking one calls the worker endpoint.
  const [forwardTarget, setForwardTarget] = useState<Message | null>(null)
  const [moveTarget, setMoveTarget] = useState<Message | null>(null)
  const [pickerGroups, setPickerGroups] = useState<ForwardTarget[] | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // 📎 opens a small menu: a file from this device, or a picture/video from the user's albums.
  const [attachMenuOpen, setAttachMenuOpen] = useState(false)
  const attachMenuRef = useRef<HTMLDivElement>(null)
  const [albumPickerOpen, setAlbumPickerOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [highlightedMessageId, setHighlightedMessageId] = useState<number | null>(null)
  const highlightTimerRef = useRef<number | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const profileFor = (userId: string): MemberProfile | undefined => direct
    ? { user_id: userId, displayName: userId === currentUserId ? 'Du' : groupName }
    : profiles.get(userId)

  const sortedMessages = Array.from(messages.values()).sort((a, b) => a.created_at - b.created_at)
  const lastTimestamp = direct ? Math.max(0, ...sortedMessages.map(m => m.id)) : sortedMessages.length > 0 ? sortedMessages[sortedMessages.length - 1].created_at : 0

  // Merge new messages into map (dedup)
  const mergeMessages = useCallback((msgs: Message[]) => {
    setMessages(prev => {
      const next = new Map(prev)
      for (const m of msgs) next.set(m.id, m)
      return next
    })
  }, [])

  // Initial load
  useEffect(() => {
    let cancelled = false
    setChatError('')
    setMessages(new Map())
    setLoading(true)
    setHasMore(false)
    setNextBefore(null)
    setSearchOpen(false)
    setHighlightedMessageId(null)

    readMessages(groupId, auth, { latest: true, limit: 50 })
      .then(res => {
        if (cancelled) return
        mergeMessages(res.messages)
        if (res.paging) {
          setHasMore(res.paging.has_more)
          setNextBefore(res.paging.next_before)
        }
      })
      .catch(error => { if (!cancelled) setChatError(error.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [groupId, auth, mergeMessages, readMessages])

  // Fetch member profiles (re-fetch when profileVersion changes, e.g. after settings save)
  useEffect(() => {
    if (direct) return
    fetchMemberProfiles(groupId, auth)
      .then(setProfiles)
      .catch(console.error)
  }, [groupId, auth, profileVersion, direct])

  // Fetch bots in group
  useEffect(() => {
    if (direct) return
    fetchGroupBots(groupId, auth).then(setBots).catch(() => setBots([]))
  }, [groupId, auth, direct])

  // Poll for new messages
  // Groups poll the newest page (latest=1, timestamp-ordered); private conversations poll by message id.
  usePolling(loading || chatError ? null : groupId, auth, lastTimestamp, mergeMessages, direct ? ops : undefined, onPollError)

  // Fetch reactions for visible messages
  useEffect(() => {
    const ids = sortedMessages.map(m => m.id)
    if (ids.length === 0) return
    ops.fetchReactions(groupId, ids, auth)
      .then(setAllReactions)
      .catch(console.error)
  }, [groupId, auth, sortedMessages.length, ops]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleReact = async (messageId: number, reaction: ReactionType) => {
    try {
      const result = await ops.toggleReaction(groupId, messageId, reaction, auth)
      setAllReactions(prev => ({
        ...prev,
        [messageId]: { counts: result.reactions, mine: result.my_reactions },
      }))
    } catch (err) {
      reportError('Reaction', err)
    }
  }

  // Scroll to bottom helper
  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ block: 'end' })
    })
  }, [])

  const scrollAndHighlight = useCallback((messageId: number) => {
    atBottomRef.current = false
    setHighlightedMessageId(messageId)
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMessageId(current => (current === messageId ? null : current))
    }, 2500)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = scrollRef.current?.querySelector(`[data-message-id="${messageId}"]`)
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
    })
  }, [])

  useEffect(() => () => {
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current)
  }, [])

  const handleJumpToMessage = useCallback(async (target: Message) => {
    atBottomRef.current = false
    if (messages.has(target.id)) {
      scrollAndHighlight(target.id)
      return
    }
    try {
      const [olderRes, newerRes] = await Promise.all([
        readMessages(groupId, auth, { before: target.id + 1, latest: true, limit: 25 }).catch(() => null),
        readMessages(groupId, auth, { after: target.id, limit: 25 }).catch(() => null),
      ])
      const batch: Message[] = [target]
      if (olderRes?.messages) batch.push(...olderRes.messages)
      if (newerRes?.messages) batch.push(...newerRes.messages)
      mergeMessages(batch)
    } catch {
      mergeMessages([target])
    }
    scrollAndHighlight(target.id)
  }, [messages, groupId, auth, readMessages, mergeMessages, scrollAndHighlight])

  // Auto-scroll to bottom on new messages (if already at bottom)
  useEffect(() => {
    if (atBottomRef.current) {
      scrollToBottom()
    }
  }, [sortedMessages.length, scrollToBottom])

  // Scroll to bottom after initial load completes
  useEffect(() => {
    if (!loading && sortedMessages.length > 0) {
      scrollToBottom()
    }
  }, [loading, scrollToBottom]) // eslint-disable-line react-hooks/exhaustive-deps

  // Track if at bottom
  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40

    // Load older messages when scrolled to top
    if (el.scrollTop < 50 && hasMore && !loadingOlder && nextBefore) {
      setLoadingOlder(true)
      const prevHeight = el.scrollHeight
      readMessages(groupId, auth, { before: nextBefore, limit: 50, latest: true })
        .then(res => {
          mergeMessages(res.messages)
          if (res.paging) {
            setHasMore(res.paging.has_more)
            setNextBefore(res.paging.next_before)
          } else {
            setHasMore(false)
          }
          // Preserve scroll position
          requestAnimationFrame(() => {
            if (el) el.scrollTop = el.scrollHeight - prevHeight
          })
        })
        .catch(console.error)
        .finally(() => setLoadingOlder(false))
    }
  }

  const handleCreatePoll = async (question: string, options: string[]) => {
    if (creatingPoll) return
    setCreatingPoll(true)
    try {
      const created = await ops.createPoll(groupId, question, options, auth)
      if (created.message) mergeMessages([created.message])
      setShowPollCreator(false)
    } catch (err) {
      reportError('Create poll', err)
    } finally {
      setCreatingPoll(false)
    }
  }

  const handleSend = async () => {
    const text = input.trim()
    if (!text || sending || loading || chatError) return
    setSending(true)
    setActionError('')
    setInput('')

    const replyId = replyTo?.id
    setReplyTo(null)

    if (aiMode) {
      // AI mode: send to AI, then post AI response as a message
      const userMsg: AiMessage = { role: 'user', content: text }
      const history = [...aiHistory, userMsg]
      try {
        // Post user text as a normal message first
        const userSent = await postMessage(groupId, { body: text, reply_to_id: replyId }, auth)
        mergeMessages([userSent])
        atBottomRef.current = true

        const aiRes = await sendAiMessage(history, auth.phone, aiProvider, auth.user_id)
        const assistantMsg: AiMessage = { role: 'assistant', content: aiRes.message }
        setAiHistory([...history, assistantMsg])

        // Post AI response as a message with AI prefix
        const aiSent = await postMessage(
          groupId,
          { body: `[AI ${aiProvider}] ${aiRes.message}` },
          auth,
        )
        mergeMessages([aiSent])
        atBottomRef.current = true
      } catch (err) {
        reportError('AI message', err)
        setInput(text)
      }
    } else {
      try {
        const msg = await postMessage(groupId, { body: text, reply_to_id: replyId }, auth)
        mergeMessages([msg])
        atBottomRef.current = true
      } catch (err) {
        reportError('Send', err)
        setInput(text)
      }
    }
    setSending(false)
  }

  const handleDelete = async (id: number) => {
    // Confirm when deleting someone else's message (owner-moderation flow).
    // Own messages stay one-click — matches the pre-existing behaviour.
    const target = messages.get(id)
    if (target && target.user_id !== currentUserId) {
      if (!window.confirm('Delete this message? The author won\'t be notified.')) return
    }
    try {
      await ops.deleteMessage(groupId, id, auth)
      setMessages(prev => {
        const next = new Map(prev)
        next.delete(id)
        return next
      })
    } catch (err) {
      reportError('Delete', err)
    }
  }

  // Lazy-load the user's group list the first time forward or move is opened.
  // Cached on pickerGroups so the second open is instant.
  const ensurePickerGroups = useCallback(async () => {
    if (pickerGroups) return pickerGroups
    try {
      // Private conversations are labelled so a forward never lands in the wrong place unnoticed.
      const list = (await ops.listForwardTargets(auth)).map((target: ForwardTarget) =>
        target.kind === 'direct' ? { ...target, name: `${target.name} (privat)` } : target)
      setPickerGroups(list)
      return list
    } catch (err) {
      reportError('Loading conversations', err)
      setPickerGroups([])
      return []
    }
  }, [auth, pickerGroups, ops, reportError])

  const handleForwardOpen = async (msg: Message) => {
    await ensurePickerGroups()
    setForwardTarget(msg)
  }
  const handleMoveOpen = async (msg: Message) => {
    await ensurePickerGroups()
    setMoveTarget(msg)
  }

  // Resolve a display name for the original author at forward time. Bots use
  // their own user_id (bot:<id>) — for those, the BotMention pattern stores
  // the display name in sender_avatar_url-adjacent state; fall back to the
  // profile cache for humans. If neither resolves, leave null and the worker
  // stores NULL → the bubble just renders "Forwarded" without a name.
  const resolveAuthorName = (msg: Message): string | null => {
    if (msg.user_id?.startsWith('bot:')) {
      // We don't have the bot's name in props here, but the message body shows
      // the bot's avatar/name via sender_avatar_url + the bot cache. Returning
      // null is fine — the receiving group will show "Forwarded" without a name.
      return null
    }
    const p = profiles.get(msg.user_id)
    return p?.displayName || null
  }

  const handleForwardConfirm = async (target: Group) => {
    if (!forwardTarget) return
    try {
      await ops.forwardMessage(groupId, forwardTarget.id, target.id, resolveAuthorName(forwardTarget), auth)
      setForwardTarget(null)
    } catch (err) {
      reportError('Forward', err)
    }
  }

  const handleMoveConfirm = async (target: Group) => {
    if (!moveTarget) return
    try {
      await moveMessage(groupId, moveTarget.id, target.id, auth)
      setMessages(prev => {
        const next = new Map(prev)
        next.delete(moveTarget.id)
        return next
      })
      setMoveTarget(null)
    } catch (err) {
      reportError('Move', err)
    }
  }

  // Returns false on failure so the recorder keeps the recording for another try.
  const handleVoiceSend = async (recording: VoiceRecording): Promise<boolean> => {
    try {
      setSending(true)
      setActionError('')
      const ext = recording.mimeType.includes('mp4') ? 'm4a' : 'webm'
      const fileName = `voice_${Date.now()}.${ext}`
      const upload = await ops.uploadVoice(groupId, recording.blob, fileName, auth)

      // Transcribe before sending (like the Flutter app does)
      let transcriptText: string | undefined
      let transcriptLang: string | undefined
      let transcriptionStatus = 'pending'
      try {
        const tr = await ops.transcribe(groupId, { upload }, auth)
        transcriptText = tr.text || undefined
        transcriptLang = tr.language || undefined
        transcriptionStatus = transcriptText ? 'complete' : 'none'
      } catch {
        transcriptionStatus = 'none'
      }

      const msg = await postMessage(
        groupId,
        {
          body: recording.title,
          message_type: 'voice',
          ...upload.payload,
          audio_duration_ms: recording.durationMs,
          transcript_text: transcriptText,
          transcript_lang: transcriptLang,
          transcription_status: transcriptionStatus,
        },
        auth,
      )
      mergeMessages([msg])
      atBottomRef.current = true
      return true
    } catch (err) {
      reportError('Voice message', err)
      return false
    } finally {
      setSending(false)
    }
  }

  const handleDictate = async (blob: Blob, mimeType: string, _durationMs: number): Promise<boolean> => {
    try {
      setSending(true)
      setActionError('')
      const ext = mimeType.includes('mp4') ? 'm4a' : 'webm'
      const fileName = `dictate_${Date.now()}.${ext}`
      // Upload first so the audio is preserved (can be referenced later)
      const upload = await ops.uploadVoice(groupId, blob, fileName, auth)
      const tr = await ops.transcribe(groupId, { upload }, auth)
      if (!tr.text) {
        setActionError('Dictation found no speech in the recording.')
        return false
      }
      const msg = await postMessage(groupId, { body: tr.text, message_type: 'text' }, auth)
      mergeMessages([msg])
      atBottomRef.current = true
      return true
    } catch (err) {
      reportError('Dictation', err)
      return false
    } finally {
      setSending(false)
    }
  }

  // Manual transcribe for existing voice messages
  const handleTranscribe = async (message: Message) => {
    if (!message.audio_url) return
    try {
      const tr = await ops.transcribe(groupId, { message }, auth)
      mergeMessages([tr.message || { ...message, transcript_text: tr.text, transcript_lang: tr.language || undefined, transcription_status: tr.text ? 'complete' : 'none' }])
    } catch (err) {
      reportError('Transcription', err)
      // Update status to failed locally so UI shows retry
      mergeMessages([{ ...message, transcription_status: 'failed' }])
    }
  }

  // Detect @mention while typing
  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    setInput(val)

    // Find if cursor is inside an @mention
    const cursorPos = e.target.selectionStart ?? val.length
    const textBeforeCursor = val.slice(0, cursorPos)
    const mentionMatch = textBeforeCursor.match(/@([a-z0-9_-]*)$/i)

    if (mentionMatch && bots.length > 0) {
      setMentionFilter(mentionMatch[1])
    } else {
      setMentionFilter(null)
    }

    // Update bot banner based on full input
    const allMentions = val.match(/@([a-z0-9_-]+)/gi) || []
    const mentionedBot = allMentions.length > 0
      ? bots.find(b => allMentions.some(m => m.slice(1).toLowerCase() === b.username.toLowerCase()))
      : null
    setActiveBotBanner(mentionedBot || null)
  }

  const handleBotSelect = (bot: ChatBot) => {
    const textarea = inputRef.current
    if (!textarea) return

    const cursorPos = textarea.selectionStart ?? input.length
    const textBeforeCursor = input.slice(0, cursorPos)
    const textAfterCursor = input.slice(cursorPos)

    // Replace the partial @mention with the full @username
    const replaced = textBeforeCursor.replace(/@[a-z0-9_-]*$/i, `@${bot.username} `)
    setInput(replaced + textAfterCursor)
    setMentionFilter(null)
    setActiveBotBanner(bot)

    // Refocus textarea
    requestAnimationFrame(() => {
      textarea.focus()
      const newPos = replaced.length
      textarea.setSelectionRange(newPos, newPos)
    })
  }

  // Returns false on failure so the staged file stays in the preview for another try.
  const handleMediaFile = async (file: File): Promise<boolean> => {
    try {
      setSending(true)
      setActionError('')
      const upload = await ops.uploadMedia(groupId, file, file.name, auth)
      const contentType = upload.contentType
      const isVideo = contentType.startsWith('video/')
      const isPdf = contentType === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
      const msg = await postMessage(
        groupId,
        {
          message_type: isPdf ? 'pdf' : isVideo ? 'video' : 'image',
          ...upload.payload,
          // PDFs use the "body" field for the display filename so the receiver
          // sees the original name (browsers strip it from R2 object keys).
          ...(isPdf ? { body: file.name } : {}),
        },
        auth,
      )
      mergeMessages([msg])
      atBottomRef.current = true
      return true
    } catch (err) {
      reportError('Attachment', err)
      return false
    } finally {
      setSending(false)
    }
  }

  const stageMedia = (file: File) => {
    // For PDFs we skip the preview object-URL (browsers can't render PDFs in
    // an <img>/<video> and we don't want a broken thumbnail). The pending-media
    // banner falls back to the filename+size treatment.
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
    const previewUrl = isPdf ? '' : URL.createObjectURL(file)
    setPendingMedia({ file, previewUrl })
  }

  const confirmMedia = async () => {
    if (!pendingMedia || sending) return
    const staged = pendingMedia
    if (!await handleMediaFile(staged.file)) return
    URL.revokeObjectURL(staged.previewUrl)
    setPendingMedia(current => current === staged ? null : current)
  }

  const cancelMedia = () => {
    if (!pendingMedia) return
    URL.revokeObjectURL(pendingMedia.previewUrl)
    setPendingMedia(null)
  }

  const handleMediaSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    stageMedia(file)
  }

  // Paste image from clipboard
  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault()
        const file = item.getAsFile()
        if (file) stageMedia(file)
        return
      }
    }
  }

  // Drag & drop
  const [dragOver, setDragOver] = useState(false)

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setDragOver(true)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)

    // Case 1: Dropped file(s) from desktop or file picker
    const file = e.dataTransfer.files[0]
    if (file && (file.type.startsWith('image/') || file.type.startsWith('video/'))) {
      stageMedia(file)
      return
    }

    // Case 2: Dropped image URL from another web app (e.g. photos app)
    // Try to extract image URL from HTML or plain text
    const html = e.dataTransfer.getData('text/html')
    const plainUrl = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')

    let imageUrl: string | null = null
    if (html) {
      const match = html.match(/<img[^>]+src=["']([^"']+)["']/)
      if (match) imageUrl = match[1]
    }
    if (!imageUrl && plainUrl && /^https?:\/\/.+\.(png|jpe?g|gif|webp|svg|mp4|webm|mov)/i.test(plainUrl)) {
      imageUrl = plainUrl.trim()
    }

    if (imageUrl) {
      try {
        const res = await fetch(imageUrl)
        const blob = await res.blob()
        if (blob.type.startsWith('image/') || blob.type.startsWith('video/')) {
          const ext = blob.type.split('/')[1]?.split(';')[0] || 'png'
          const droppedFile = new File([blob], `dropped_${Date.now()}.${ext}`, { type: blob.type })
          stageMedia(droppedFile)
        }
      } catch (err) {
        console.error('Failed to fetch dropped image URL:', err)
      }
    }
  }

  useEffect(() => {
    if (!attachMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) setAttachMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setAttachMenuOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [attachMenuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  return (
    <ChatOpsContext.Provider value={chatOps}>
    <div
      className="flex flex-col h-full relative"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-line bg-surface flex-shrink-0">
        <button onClick={onBack} aria-label="Back to conversations" className="md:hidden flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl text-lg text-ink-soft hover:bg-surface-sunk hover:text-ink/60">
          &#x2190;
        </button>
        <h2
          className="text-ink font-semibold flex-1 cursor-pointer hover:text-brand transition-colors flex items-center gap-2 min-w-0"
          onClick={onInfo}
        >
          <span className="break-words">{groupName}</span>
          {postingLocked && (
            <span
              title="Announcement channel — only the owner can post"
              className="inline-flex items-center gap-1 rounded-full bg-notice-soft text-notice text-[10px] font-semibold px-2 py-0.5 flex-shrink-0 normal-case tracking-normal"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 11l18-5v12L3 14v-3z" />
                <path d="M11.6 16.8a3 3 0 11-5.8-1.6" />
              </svg>
              ANNOUNCE
            </span>
          )}
        </h2>
        <button
          type="button"
          onClick={() => setSearchOpen(o => !o)}
          aria-label="Search messages"
          aria-expanded={searchOpen}
          title="Search messages"
          className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl transition-colors ${
            searchOpen
              ? 'bg-brand-soft text-brand'
              : 'text-ink-soft hover:bg-surface-sunk hover:text-ink'
          }`}
        >
          <Search className="h-[18px] w-[18px]" />
        </button>
        <button
          onClick={() => {
            setAiMode(prev => !prev)
            if (!aiMode) setAiHistory([])
          }}
          className={`text-sm px-2.5 py-1 rounded-lg transition-colors ${
            aiMode
              ? 'bg-agent-soft text-agent border border-agent/40'
              : 'text-ink-soft hover:text-ink hover:bg-surface-sunk'
          }`}
          title={aiMode ? `AI on (${aiProvider}) — click to disable` : 'Enable AI mode'}
        >
          AI
        </button>
        {aiMode && (
          <select
            value={aiProvider}
            onChange={e => setAiProvider(e.target.value as AiProvider)}
            title="AI provider"
            className="text-xs bg-surface-sunk border border-line text-ink-soft rounded px-1.5 py-0.5"
          >
            <option value="grok">Grok</option>
            <option value="openai">OpenAI</option>
          </select>
        )}
        {!direct && <AlertMenu groupId={groupId} auth={auth} currentUserId={currentUserId} />}
        {/* Overflow — What's New, Suggestions, Questions, Profile, Group info.
            These were five separate 16px glyphs competing with the group name;
            at that size a lightbulb and a question mark are not distinguishable.
            One 44px control, labelled rows, one dot for "something is new". */}
        <div className="relative flex-shrink-0" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen(o => !o)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="More actions"
            title="More"
            className={`relative flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
              menuOpen
                ? 'bg-surface-sunk text-ink'
                : 'text-ink-soft hover:text-ink hover:bg-surface-sunk'
            }`}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" />
            </svg>
            {(hasNewFeatures || hasNewSuggestions) && !menuOpen && (
              <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-brand" />
            )}
          </button>
          {menuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-12 z-50 w-60 overflow-hidden rounded-xl border border-line bg-surface-raised shadow-xl"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onInfo() }}
                className="flex min-h-11 w-full items-center gap-3 px-4 text-left text-sm text-ink-soft hover:bg-surface-sunk text-ink"
              >
                <span className="w-5 text-center">&#x2139;</span>Group info
              </button>
              {onAskQuestion && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onAskQuestion() }}
                  className="flex min-h-11 w-full items-center gap-3 px-4 text-left text-sm text-ink-soft hover:bg-surface-sunk text-ink"
                >
                  <span className="w-5 text-center">&#x2753;</span>Questions
                </button>
              )}
              {onSuggestions && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onSuggestions() }}
                  className="flex min-h-11 w-full items-center gap-3 px-4 text-left text-sm text-ink-soft hover:bg-surface-sunk text-ink"
                >
                  <span className="w-5 text-center">&#x1F4A1;</span>
                  <span className="flex-1">Suggestions</span>
                  {hasNewSuggestions && <span className="h-2 w-2 rounded-full bg-notice" />}
                </button>
              )}
              {onWhatsNew && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onWhatsNew() }}
                  className="flex min-h-11 w-full items-center gap-3 px-4 text-left text-sm text-ink-soft hover:bg-surface-sunk text-ink"
                >
                  <span className="w-5 text-center">&#x1F514;</span>
                  <span className="flex-1">What&apos;s New</span>
                  {hasNewFeatures && <span className="h-2 w-2 rounded-full bg-brand" />}
                </button>
              )}
              {onSettings && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onSettings() }}
                  className="flex min-h-11 w-full items-center gap-3 border-t border-line px-4 text-left text-sm text-ink-soft hover:bg-surface-sunk"
                >
                  <span className="w-5 text-center">&#x2699;</span>Profile &amp; theme
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {searchOpen && (
        <ChatSearchBar
          groupId={groupId}
          auth={auth}
          transport={ops}
          loadedMessages={sortedMessages}
          profileFor={profileFor}
          onJumpToMessage={handleJumpToMessage}
          onClose={() => setSearchOpen(false)}
        />
      )}

      {chatError && <p role="alert" className="p-3 text-danger">{chatError} Velg samtalen på nytt for å prøve igjen.</p>}
      {actionError && (
        <div role="alert" className="flex items-start gap-2 px-4 py-2 text-sm text-danger bg-danger-soft border-b border-danger/30">
          <span className="flex-1 break-words">{actionError}</span>
          <button type="button" onClick={() => setActionError('')} className="flex-shrink-0" title="Dismiss">&#x2715;</button>
        </div>
      )}
      {/* Messages */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-3 py-3"
      >
        {/* Content column: the window is full-width now, so cap the message
            column and centre it — same width as the composer below. */}
        <div className="mx-auto w-full max-w-5xl">
        {loadingOlder && (
          <div className="text-center text-ink-faint text-sm py-2">Loading older...</div>
        )}
        {loading ? (
          <div className="text-center text-ink-faint py-8">Loading messages...</div>
        ) : sortedMessages.length === 0 ? (
          <div className="text-center text-ink-faint py-8">No messages yet. Say hello!</div>
        ) : (
          sortedMessages.map((msg, i) => {
            const prev = i > 0 ? sortedMessages[i - 1] : null
            const showDay =
              !prev ||
              new Date(msg.created_at).toDateString() !== new Date(prev.created_at).toDateString()

            return (
              <div
                key={msg.id}
                data-message-id={msg.id}
                className={
                  highlightedMessageId === msg.id
                    ? 'rounded-xl bg-brand-soft/60 ring-2 ring-brand/50 transition-colors duration-300'
                    : undefined
                }
              >
                {showDay && (
                  <div className="text-center text-ink-faint text-xs py-2 my-1">
                    {dayLabel(msg.created_at)}
                  </div>
                )}
                <MessageBubble
                  message={msg}
                  isOwn={msg.user_id === currentUserId}
                  isOwner={!!groupCreatedBy && msg.user_id === groupCreatedBy && !msg.user_id?.startsWith('bot:')}
                  profile={profileFor(msg.user_id)}
                  onDelete={
                    // Private conversations have no owner or admin override: only the author deletes.
                    msg.user_id === currentUserId
                    || (!direct && (currentUserId === groupCreatedBy || currentUserRole === 'Superadmin'))
                      ? handleDelete
                      : undefined
                  }
                  onTranscribe={msg.message_type === 'voice' && !msg.transcript_text ? handleTranscribe : undefined}
                  auth={auth}
                  currentUserId={currentUserId}
                  reactions={allReactions[msg.id]}
                  onReact={handleReact}
                  onReply={(m) => { setReplyTo(m); inputRef.current?.focus() }}
                  replyToMessage={msg.reply_to_id ? messages.get(msg.reply_to_id) ?? null : null}
                  replyToProfile={msg.reply_to_id && messages.get(msg.reply_to_id) ? profileFor(messages.get(msg.reply_to_id)!.user_id) : undefined}
                  onForward={handleForwardOpen}
                  onMove={
                    !direct && (currentUserId === groupCreatedBy || currentUserRole === 'Superadmin')
                      ? handleMoveOpen
                      : undefined
                  }
                />
              </div>
            )
          })
        )}
        <div ref={bottomRef} />
        </div>
      </div>

      {/* Bot description banner */}
      {activeBotBanner && (
        <div className="flex-shrink-0 border-t border-agent/30 bg-agent-soft px-4 py-2 flex items-center gap-3">
          {activeBotBanner.avatar_url ? (
            <img src={activeBotBanner.avatar_url} alt={activeBotBanner.name} className="w-8 h-8 rounded-full object-cover flex-shrink-0" />
          ) : (
            <div className="w-8 h-8 rounded-full bg-agent-soft text-agent flex items-center justify-center text-xs font-medium flex-shrink-0">B</div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-agent">{activeBotBanner.name}</span>
              <span className="text-[10px] text-agent bg-agent-soft px-1.5 py-px rounded">@{activeBotBanner.username}</span>
            </div>
            {activeBotBanner.system_prompt && (
              <p className="text-xs text-ink-faint truncate mt-0.5">{activeBotBanner.system_prompt}</p>
            )}
          </div>
          <button
            onClick={() => setActiveBotBanner(null)}
            className="text-ink-faint hover:text-ink text-sm flex-shrink-0"
          >&#x2715;</button>
        </div>
      )}

      {/* Media preview before sending */}
      {pendingMedia && (
        <div className="flex-shrink-0 border-t border-line bg-surface px-3 py-2">
          <div className="max-w-5xl mx-auto flex items-center gap-3">
            {pendingMedia.file.type.startsWith('video/') ? (
              <video src={pendingMedia.previewUrl} className="h-20 rounded-lg object-cover" />
            ) : pendingMedia.file.type === 'application/pdf' || pendingMedia.file.name.toLowerCase().endsWith('.pdf') ? (
              <div className="h-20 w-16 rounded-lg bg-danger-soft flex items-center justify-center text-danger text-xs font-bold">
                PDF
              </div>
            ) : (
              <img src={pendingMedia.previewUrl} alt="Preview" className="h-20 rounded-lg object-cover" />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm text-ink-soft truncate">{pendingMedia.file.name}</p>
              <p className="text-[11px] text-ink-faint">{(pendingMedia.file.size / 1024).toFixed(0)} KB</p>
            </div>
            <button
              onClick={confirmMedia}
              disabled={sending}
              className="px-4 py-2 bg-brand text-brand-ink rounded-xl text-sm font-bold disabled:opacity-70 hover:bg-brand-strong transition-colors"
            >
              {sending ? '...' : 'Send'}
            </button>
            <button
              onClick={cancelMedia}
              disabled={sending}
              className="px-3 py-2 text-ink-soft hover:text-danger rounded-xl text-sm transition-colors"
              title="Cancel"
            >
              &#x2715;
            </button>
          </div>
        </div>
      )}

      {/* Input */}
      <div className="flex-shrink-0 border-t border-line bg-surface px-3 py-2 relative">
        {/* @mention dropdown */}
        {mentionFilter !== null && bots.length > 0 && (
          <BotMentionDropdown
            bots={bots}
            filter={mentionFilter}
            onSelect={handleBotSelect}
          />
        )}
        {replyTo && (
          <div className="max-w-5xl mx-auto mb-2 flex items-center gap-2 bg-surface-sunk border border-line rounded-xl px-3 py-2">
            <div className="flex-1 min-w-0 border-l-2 border-brand pl-2">
              <div className="text-[10px] text-brand font-medium">
                {profileFor(replyTo.user_id)?.displayName || replyTo.user_id?.slice(0, 8)}
              </div>
              <div className="text-xs text-ink-soft truncate">
                {replyTo.message_type === 'voice' ? 'Voice message' :
                 replyTo.message_type === 'image' ? 'Photo' :
                 replyTo.message_type === 'video' ? 'Video' :
                 replyTo.message_type === 'poll' ? 'Poll' :
                 replyTo.body?.slice(0, 80) || '...'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              className="text-ink-faint hover:text-ink text-sm flex-shrink-0"
              title="Cancel reply"
            >
              &#x2715;
            </button>
          </div>
        )}
        {showPollCreator && (
          <div className="max-w-5xl mx-auto mb-2">
            <PollCreator
              onSubmit={handleCreatePoll}
              onCancel={() => setShowPollCreator(false)}
              disabled={creatingPoll}
            />
          </div>
        )}
        {(() => {
          const canPost = !postingLocked || currentUserId === groupCreatedBy
          if (!canPost) {
            const ownerName = (groupCreatedBy && profiles.get(groupCreatedBy)?.displayName) || 'the owner'
            return (
              <div className="max-w-5xl mx-auto flex items-center justify-between gap-3 py-1.5">
                <span className="text-sm text-ink-soft">
                  Only <span className="text-notice">@{ownerName}</span> can post here.
                </span>
                {onAskQuestion && (
                  <button
                    type="button"
                    onClick={onAskQuestion}
                    className="rounded-lg border border-notice/30 bg-notice-soft px-3 py-1.5 text-xs font-semibold text-notice hover:opacity-90 transition-colors"
                  >
                    Ask a Question &rarr;
                  </button>
                )}
              </div>
            )
          }
          return (
            <div data-chat-composer className="flex gap-2 items-end max-w-5xl mx-auto">
              <div ref={attachMenuRef} className="relative flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setAttachMenuOpen(o => !o)}
                  aria-haspopup="menu"
                  aria-expanded={attachMenuOpen}
                  className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${attachMenuOpen ? 'text-brand bg-surface-sunk' : 'text-ink-soft hover:text-ink hover:bg-surface-sunk'}`}
                  title="Attach image, video or PDF"
                >
                  &#x1F4CE;
                </button>
                {attachMenuOpen && (
                  <div role="menu" className="absolute bottom-full left-0 z-40 mb-2 w-60 overflow-hidden rounded-xl border border-line bg-surface-raised py-1 shadow-xl">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setAttachMenuOpen(false); fileInputRef.current?.click() }}
                      className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm text-ink hover:bg-surface-sunk"
                    >
                      <span aria-hidden>&#x1F4C1;</span> From this device
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setAttachMenuOpen(false); setAlbumPickerOpen(true) }}
                      className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm text-ink hover:bg-surface-sunk"
                    >
                      <span aria-hidden>&#x1F5BC;&#xFE0F;</span> From my albums
                    </button>
                  </div>
                )}
              </div>
              <button
                onClick={() => setShowPollCreator(!showPollCreator)}
                className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl transition-colors ${showPollCreator ? 'text-brand bg-surface-sunk' : 'text-ink-soft hover:text-ink hover:bg-surface-sunk'}`}
                title="Create a poll"
              >
                &#x1F4CA;
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/*,application/pdf,.pdf"
                onChange={handleMediaSelect}
                className="hidden"
              />
              <VoiceRecorder onSend={handleVoiceSend} onDictate={handleDictate} />
              <EmojiPicker onSelect={(emoji) => {
                setInput(prev => prev + emoji)
                inputRef.current?.focus()
              }} />
              <textarea
                ref={inputRef}
                value={input}
                onChange={handleInputChange}
                onPaste={handlePaste}
                maxLength={direct ? 10000 : undefined}
                disabled={loading || Boolean(chatError)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    setMentionFilter(null)
                    handleSend()
                  }
                  if (e.key === 'Escape') {
                    setMentionFilter(null)
                  }
                }}
                placeholder={bots.length > 0 ? 'Type @ to mention a bot...' : 'Type a message...'}
                rows={1}
                className="min-h-11 flex-1 resize-none overflow-y-auto rounded-xl border border-line bg-surface-sunk px-3 py-3 text-sm text-ink max-h-32 focus:border-brand focus:outline-none"
              />
              <button
                onClick={handleSend}
                disabled={!input.trim() || sending || loading || Boolean(chatError)}
                className="flex h-11 flex-shrink-0 items-center rounded-xl bg-brand px-5 text-sm font-bold text-white transition-colors hover:bg-brand-strong disabled:opacity-70"
              >
                {sending ? '...' : 'Send'}
              </button>
            </div>
          )
        })()}
      </div>

      {/* Drag overlay */}
      {dragOver && (
        <div className="absolute inset-0 bg-brand/20 border-2 border-dashed border-brand rounded-xl flex flex-col items-center justify-center z-50 pointer-events-none">
          <span className="text-brand text-lg font-medium bg-surface px-6 py-3 rounded-xl">Drop image or video here</span>
          <span className="text-brand/50 text-xs mt-2 bg-surface px-4 py-1 rounded-lg">From desktop, file picker, or another app</span>
        </div>
      )}

      {albumPickerOpen && (
        <AlbumPicker
          onClose={() => setAlbumPickerOpen(false)}
          onPick={(file) => {
            setAlbumPickerOpen(false)
            if (pendingMedia) URL.revokeObjectURL(pendingMedia.previewUrl)
            stageMedia(file)
          }}
        />
      )}

      <GroupPickerModal
        open={!!forwardTarget}
        title="Forward to…"
        ctaLabel="Forward"
        groups={pickerGroups || []}
        excludeGroupIds={[groupId]}
        onCancel={() => setForwardTarget(null)}
        onPick={handleForwardConfirm}
      />
      <GroupPickerModal
        open={!!moveTarget}
        title="Move to…"
        ctaLabel="Move"
        groups={(pickerGroups || []).filter(group => group.kind !== 'direct')}
        excludeGroupIds={[groupId]}
        onCancel={() => setMoveTarget(null)}
        onPick={handleMoveConfirm}
      />
    </div>
    </ChatOpsContext.Provider>
  )
}
