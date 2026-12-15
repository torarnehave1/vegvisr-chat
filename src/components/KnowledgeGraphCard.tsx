import { useState, useEffect } from 'react'
import { readStoredUser } from '../lib/auth'

interface GraphPreview {
  id: string
  title: string
  description: string | null
  headerImage: string | null
  nodeCount: number
  edgeCount: number
  metaArea: string | null
  world: string | null
  publicationState: string | null
}

interface Props {
  graphId: string
  url: string
}

const KNOWLEDGE_BASE = 'https://knowledge.vegvisr.org'

export function KnowledgeGraphCard({ graphId, url }: Props) {
  const [preview, setPreview] = useState<GraphPreview | null>(null)
  const [imageFailed, setImageFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    setImageFailed(false)

    const token = readStoredUser()?.emailVerificationToken || ''
    const headers: Record<string, string> = {}
    if (token) {
      headers['X-API-Token'] = token
    }

    fetch(`${KNOWLEDGE_BASE}/graph-preview?id=${encodeURIComponent(graphId)}`, { headers })
      .then(res => {
        if (!res.ok) throw new Error('Unavailable')
        return res.json()
      })
      .then(data => {
        if (cancelled) return
        if (!data?.success || !data?.preview) throw new Error('Unavailable')
        setPreview(data.preview)
      })
      .catch(() => {
        if (!cancelled) setPreview(null)
      })

    return () => { cancelled = true }
  }, [graphId])

  // Unauthorized or missing graph: render nothing (MessageBubble already shows the link).
  if (!preview) return null

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-1.5 block max-w-md rounded-lg border border-brand/40 bg-brand-soft hover:bg-brand-soft/80 transition-colors overflow-hidden no-underline"
    >
      {preview.headerImage && !imageFailed && (
        <div className="w-full bg-surface-sunk overflow-hidden">
          <img
            src={preview.headerImage}
            alt={preview.title}
            loading="lazy"
            onError={() => setImageFailed(true)}
            className="w-full max-h-48 object-cover block"
          />
        </div>
      )}
      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-brand flex-shrink-0 mt-0.5"
          >
            <circle cx="12" cy="12" r="2" />
            <circle cx="6" cy="6" r="2" />
            <circle cx="18" cy="6" r="2" />
            <circle cx="6" cy="18" r="2" />
            <circle cx="18" cy="18" r="2" />
            <line x1="8" y1="8" x2="10" y2="10" />
            <line x1="14" y1="10" x2="16" y2="8" />
            <line x1="8" y1="16" x2="10" y2="14" />
            <line x1="14" y1="14" x2="16" y2="16" />
          </svg>
          <span className="text-sm font-semibold text-brand-strong line-clamp-2">
            {preview.title}
          </span>
        </div>
        {preview.description && (
          <div className="mt-1 text-xs text-ink-soft line-clamp-2">
            {preview.description}
          </div>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-ink-soft">
          <span>{preview.nodeCount} nodes</span>
          <span>{preview.edgeCount} edges</span>
          {preview.world && (
            <span className="bg-surface-sunk text-ink-soft px-1.5 py-px rounded">
              {preview.world}
            </span>
          )}
          {preview.metaArea && (
            <span className="bg-surface-sunk text-ink-soft px-1.5 py-px rounded truncate max-w-[200px]">
              {preview.metaArea}
            </span>
          )}
        </div>
      </div>
    </a>
  )
}
