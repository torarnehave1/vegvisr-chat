/**
 * The signed-in user's Vegvisr photo albums (albums.vegvisr.org + photos-api.vegvisr.org).
 * Same token as the rest of the chat: the X-API-Token header. Both services and the
 * imgix host the files live on allow any origin, so the browser can read them directly.
 *
 * Same contract as Khalle's src/api/albums.ts.
 */
import { readStoredUser } from '../lib/auth'

const ALBUMS_BASE = 'https://albums.vegvisr.org'
const PHOTOS_BASE = 'https://photos-api.vegvisr.org'

export type AlbumSummary = { name: string; imageCount?: number; updatedAt?: string | null }
export type AlbumItem = { key: string; url: string; name: string; isVideo: boolean }

const VIDEO_RE = /\.(mp4|mov|m4v|webm)(\?|$)/i
// Sound and documents are left out: the chat sends pictures and videos from albums.
const SKIP_RE = /\.(avi|mkv|mp3|wav|m4a|ogg|pdf)(\?|$)/i

async function call(url: string): Promise<Response> {
  const token = readStoredUser()?.emailVerificationToken
  if (!token) throw new Error('Sign in to see your albums.')
  const res = await fetch(url, { cache: 'no-store', headers: { 'X-API-Token': token } })
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    try {
      const body = await res.json()
      if (body?.error) message = typeof body.error === 'string' ? body.error : JSON.stringify(body.error)
    } catch {
      /* not JSON */
    }
    throw new Error(message)
  }
  return res
}

export async function listAlbums(): Promise<AlbumSummary[]> {
  const body = await (await call(`${ALBUMS_BASE}/photo-albums?includeMeta=1`)).json()
  const raw: unknown[] = Array.isArray(body?.albums) ? body.albums : []
  return raw
    .map((a) => {
      const o = a as { name?: unknown; imageCount?: number; updatedAt?: string | null }
      return typeof a === 'string' ? { name: a } : { name: String(o?.name || ''), imageCount: o?.imageCount, updatedAt: o?.updatedAt }
    })
    .filter((a) => a.name)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.name.localeCompare(b.name))
}

export async function listAlbumItems(album: string): Promise<AlbumItem[]> {
  const body = await (await call(`${PHOTOS_BASE}/list-r2-images?album=${encodeURIComponent(album)}`)).json()
  const images = (Array.isArray(body?.images) ? body.images : []) as { key?: string; url?: string; displayName?: string; name?: string }[]
  return images
    .filter((i) => i?.url && !SKIP_RE.test(String(i.key || i.url)))
    .map((i) => ({
      key: String(i.key),
      url: String(i.url),
      name: String(i.displayName || i.name || String(i.key).split('/').pop() || 'picture'),
      isVideo: VIDEO_RE.test(String(i.key || i.url)),
    }))
}

/** A small square version for the grid when the host can resize (imgix), else the file itself. */
export function thumbnailUrl(url: string, size = 240): string {
  try {
    const u = new URL(url)
    if (!u.hostname.includes('imgix')) return url
    u.searchParams.set('w', String(size))
    u.searchParams.set('h', String(size))
    u.searchParams.set('fit', 'crop')
    u.searchParams.set('auto', 'format')
    return u.toString()
  } catch {
    return url
  }
}

const CHUNK = 4 * 1024 * 1024
const CHUNK_TRIES = 4

/**
 * The file in 4 MB Range pieces, each retried on its own. One long download of a large video
 * (a screen recording is often 50-100 MB) gets cut off mid-body in some Chromium builds and
 * surfaces as "Failed to fetch"; short ranged requests to the same imgix URL arrive whole.
 * A host that ignores Range answers 200 with the whole file, which is used as it is.
 */
async function downloadInPieces(url: string): Promise<Blob> {
  const parts: Blob[] = []
  let type = ''
  let start = 0
  for (;;) {
    let piece: Blob | null = null
    let whole = false
    let lastError: unknown = null
    for (let attempt = 0; attempt < CHUNK_TRIES && !piece; attempt++) {
      try {
        const res = await fetch(url, { headers: { Range: `bytes=${start}-${start + CHUNK - 1}` } })
        if (res.status === 416) return new Blob(parts, { type })
        if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`)
        whole = res.status === 200
        type = type || (res.headers.get('content-type') || '').split(';')[0].trim()
        piece = await res.blob()
      } catch (e) {
        lastError = e
      }
    }
    if (!piece) throw lastError instanceof Error ? lastError : new Error(String(lastError))
    if (whole) return new Blob([piece], { type: type || piece.type })
    parts.push(piece)
    start += piece.size
    if (piece.size < CHUNK) return new Blob(parts, { type })
  }
}

/** The album file as a File, so it goes through the same preview + upload as a picked file. */
export async function albumItemAsFile(item: AlbumItem): Promise<File> {
  const blob = await downloadInPieces(item.url)
  if (!blob.type.startsWith('image/') && !blob.type.startsWith('video/')) {
    throw new Error(`not a picture or video (${blob.type || 'unknown type'})`)
  }
  const fileName = item.key.split('/').pop() || `album_${Date.now()}`
  return new File([blob], fileName, { type: blob.type })
}
