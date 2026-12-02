import { useEffect, useMemo, useState } from 'react'
import { Check, Play, RefreshCw, X } from 'lucide-react'
import {
  albumItemAsFile,
  listAlbumItems,
  listAlbums,
  thumbnailUrl,
  type AlbumItem,
  type AlbumSummary,
} from '../services/albums'

interface Props {
  onClose: () => void
  /** Gets the chosen picture or video as a File; the composer stages it like a picked file. */
  onPick: (file: File) => void
}

const LAST_ALBUM = 'vegvisr-chat:lastAlbum'

/** "From my albums": pick a picture or video from the user's Vegvisr photo albums. */
export function AlbumPicker({ onClose, onPick }: Props) {
  const [albums, setAlbums] = useState<AlbumSummary[] | null>(null)
  const [album, setAlbum] = useState<string>(() => {
    try { return localStorage.getItem(LAST_ALBUM) || '' } catch { return '' }
  })
  const [search, setSearch] = useState('')
  const [items, setItems] = useState<AlbumItem[] | null>(null)
  const [picked, setPicked] = useState<AlbumItem | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    listAlbums()
      .then((list) => {
        setAlbums(list)
        setAlbum((cur) => (cur && list.some((a) => a.name === cur) ? cur : list[0]?.name || ''))
      })
      .catch((e) => setError(`Your albums could not be loaded: ${e?.message || e}`))
  }, [])

  useEffect(() => {
    if (!album) return
    try { localStorage.setItem(LAST_ALBUM, album) } catch { /* the first album opens next time */ }
    let cancelled = false
    setError(null)
    setItems(null)
    setPicked(null)
    listAlbumItems(album)
      .then((list) => { if (!cancelled) setItems(list) })
      .catch((e) => {
        if (cancelled) return
        setItems([])
        setError(`The album "${album}" could not be opened: ${e?.message || e}`)
      })
    return () => { cancelled = true }
  }, [album])

  const shown = useMemo(
    () => (albums || []).filter((a) => a.name.toLowerCase().includes(search.trim().toLowerCase())),
    [albums, search],
  )

  const use = async () => {
    if (!picked) return
    setBusy(true)
    setError(null)
    try {
      onPick(await albumItemAsFile(picked))
    } catch (e) {
      setError(`${picked.isVideo ? 'The video' : 'The picture'} could not be fetched: ${e instanceof Error ? e.message : e}`)
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-labelledby="album-picker-title" className="flex max-h-[94vh] w-full max-w-5xl flex-col rounded-2xl border border-line bg-surface-raised shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-line px-4 py-3 sm:px-5">
          <div>
            <h3 id="album-picker-title" className="text-lg font-semibold text-ink">From my albums</h3>
            <p className="text-sm text-ink-soft">Pick a picture or video from your Vegvisr photo albums.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl text-ink-soft hover:bg-surface-sunk hover:text-ink">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-wrap overflow-y-auto">
          <nav aria-label="Albums" className="flex flex-[0_0_220px] flex-col gap-1.5 border-r border-line p-3 max-sm:flex-[1_1_100%] max-sm:border-b max-sm:border-r-0">
            <label htmlFor="album-search" className="text-sm text-ink-soft">Find an album</label>
            <input
              id="album-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search albums"
              className="mb-1 min-h-11 rounded-xl border border-line bg-surface-sunk px-3 text-sm text-ink focus:border-brand focus:outline-none"
            />
            {!albums && !error && (
              <p className="flex items-center gap-2 text-sm text-ink-soft"><RefreshCw className="h-4 w-4 animate-spin" /> Loading albums…</p>
            )}
            {albums && !albums.length && (
              <p className="text-sm text-ink-soft">No albums yet. Make one at photos.vegvisr.org.</p>
            )}
            <div className="flex max-h-[40vh] flex-col gap-1 overflow-y-auto max-sm:max-h-[22vh]">
              {shown.map((a) => (
                <button
                  key={a.name}
                  type="button"
                  aria-current={a.name === album}
                  onClick={() => setAlbum(a.name)}
                  className={`flex min-h-11 items-center gap-2 rounded-xl px-3 text-left text-sm ${a.name === album ? 'bg-brand-soft font-medium text-brand' : 'text-ink-soft hover:bg-surface-sunk hover:text-ink'}`}
                >
                  <span className="truncate">{a.name}</span>
                  {typeof a.imageCount === 'number' && <span className="ml-auto text-xs text-ink-faint">{a.imageCount}</span>}
                </button>
              ))}
            </div>
          </nav>

          <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-3 p-3 sm:p-4">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-ink-soft">
                {album ? `${album}${items ? ` · ${items.length} ${items.length === 1 ? 'item' : 'items'}` : ''}` : 'Pick an album'}
              </span>
              {picked && <span className="truncate text-sm text-ink-soft">{picked.name}</span>}
            </div>
            {error && <p className="text-sm text-danger">{error}</p>}
            {album && !items && !error && (
              <p className="flex items-center gap-2 text-sm text-ink-soft"><RefreshCw className="h-4 w-4 animate-spin" /> Loading…</p>
            )}
            {items && !items.length && !error && <p className="text-sm text-ink-soft">This album has no pictures or videos yet.</p>}
            {picked?.isVideo && (
              <video key={picked.key} src={picked.url} controls playsInline preload="metadata" className="max-h-[36vh] w-auto self-center rounded-lg bg-black" />
            )}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">
              {(items || []).map((p) => {
                const on = picked?.key === p.key
                return (
                  <button
                    key={p.key}
                    type="button"
                    aria-pressed={on}
                    aria-label={p.name}
                    title={p.name}
                    onClick={() => setPicked(on ? null : p)}
                    className={`relative aspect-square overflow-hidden rounded-lg border-2 bg-surface-sunk ${on ? 'border-brand' : 'border-transparent hover:border-line'}`}
                  >
                    {p.isVideo ? (
                      <>
                        <video src={`${p.url}#t=0.5`} muted playsInline preload="metadata" className="pointer-events-none h-full w-full object-cover" />
                        <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white">
                          <Play className="h-3 w-3" /> Video
                        </span>
                      </>
                    ) : (
                      <img src={thumbnailUrl(p.url)} alt="" loading="lazy" className="h-full w-full object-cover" />
                    )}
                    {on && (
                      <span className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-brand text-brand-ink">
                        <Check className="h-4 w-4" />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3 sm:px-5">
          <span className="mr-auto text-sm text-ink-faint">The file stays in your album. The chat gets its own copy.</span>
          <button type="button" onClick={onClose} className="min-h-11 rounded-xl px-4 text-sm text-ink-soft hover:bg-surface-sunk hover:text-ink">
            Cancel
          </button>
          <button
            type="button"
            disabled={!picked || busy}
            onClick={use}
            className="flex min-h-11 items-center gap-2 rounded-xl bg-brand px-5 text-sm font-bold text-brand-ink hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy && <RefreshCw className="h-4 w-4 animate-spin" />}
            {busy ? 'Fetching…' : picked?.isVideo ? 'Use this video' : 'Use this picture'}
          </button>
        </div>
      </div>
    </div>
  )
}
