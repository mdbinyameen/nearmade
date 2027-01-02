import { randomUUID } from 'node:crypto'
import { AwsClient } from 'aws4fetch'
import sharp from 'sharp'
import { ActionError } from './actions.ts'

// Any S3-style store, or Azure Blob. The defaults are the local one in compose.yaml.
const bucket = (process.env.PHOTO_BUCKET_URL ?? 'http://localhost:7070/photos').replace(/\/$/, '')
const s3 = new AwsClient({
  accessKeyId: process.env.PHOTO_KEY_ID ?? 'fdk', secretAccessKey: process.env.PHOTO_SECRET ?? 'fdk-local',
  region: process.env.PHOTO_REGION ?? 'us-east-1', service: 's3', retries: 2,
})
// On Azure App Service the bucket is a Blob container, and the app signs in as itself, so there is no storage key to leak.
const azure = Boolean(process.env.IDENTITY_ENDPOINT && !process.env.PHOTO_KEY_ID)
let token = { value: '', until: 0 }
let signingIn: Promise<string> | undefined
function azureToken() {
  if (Date.now() < token.until) return token.value
  return signingIn ??= signInToStore().finally(() => { signingIn = undefined })
}
async function signInToStore() {
  const response = await fetch(`${process.env.IDENTITY_ENDPOINT}?api-version=2019-08-01&resource=https%3A%2F%2Fstorage.azure.com`, {
    headers: { 'x-identity-header': process.env.IDENTITY_HEADER ?? '' }, signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Photo store: sign-in failed with ${response.status}`)
  const { access_token, expires_on } = await response.json() as { access_token: string; expires_on: string }
  token = { value: access_token, until: Number(expires_on) * 1000 - 300_000 }
  return token.value
}
// Every replacement gets a fresh UUID, so a phone need not revalidate a fresh image.
export const photoCache = 'public, max-age=86400, immutable'
async function store(method: 'PUT' | 'GET' | 'DELETE', name: string, body?: Buffer) {
  // A deleted photo can stay in a CDN for up to a day.
  const cache = photoCache
  const request = { method, body: body && new Uint8Array(body), signal: AbortSignal.timeout(15_000) }
  const response = azure
    ? await fetch(`${bucket}/${name}`, { ...request, headers: {
      authorization: `Bearer ${await azureToken()}`, 'x-ms-version': '2023-11-03',
      ...(body && { 'x-ms-blob-type': 'BlockBlob', 'content-type': 'image/jpeg', 'x-ms-blob-cache-control': cache }),
    } })
    : await s3.fetch(`${bucket}/${name}`, { ...request, ...(body && { headers: { 'content-type': 'image/jpeg', 'cache-control': cache } }) })
  if (!response.ok && response.status !== 404) throw new Error(`Photo store: ${method} failed with ${response.status}`)
  return response
}

/** Checks a photo, then stores it with a small version for lists. */
export async function savePhoto(base64: string) {
  const full = cleanJpeg(Buffer.from(base64, 'base64'))
  const small = await sharp(full).resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 74, mozjpeg: true }).toBuffer()
    .catch(() => { throw unreadable() })
  const id = randomUUID()
  await Promise.all([store('PUT', id, full), store('PUT', `${id}-small`, small)])
  return id
}
export const removePhoto = async (id: string) => { await Promise.all([store('DELETE', id), store('DELETE', `${id}-small`)]) }
// Share simultaneous list requests. Don't retain bytes after the store responds.
const pending = new Map<string, Promise<Buffer | undefined>>()
export async function readPhoto(name: string) {
  if (!/^[0-9a-f-]{36}(-small)?$/.test(name)) return undefined
  const current = pending.get(name)
  if (current) return current
  const photo = store('GET', name)
    .then(async response => response.ok ? Buffer.from(await response.arrayBuffer()) : undefined)
    .finally(() => pending.delete(name))
  pending.set(name, photo)
  return photo
}

const unreadable = () => new ActionError('That photo could not be read. Send a JPEG up to 4096 pixels wide or tall.')

/**
 * Keeps only the picture. Phones hide the place a photo was taken in its metadata, and these are taken in sellers' homes.
 * Everything after the end of the picture goes too, because phones store extra previews there.
 */
export function cleanJpeg(data: Buffer): Buffer {
  const problem = unreadable()
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8) throw problem
  const parts = [data.subarray(0, 2)]
  let at = 2
  let sized = false
  while (at + 2 <= data.length && data[at] === 0xff) {
    const marker = data[at + 1]
    if (marker === 0xff) { at++; continue }
    if (marker === 0xd9) {
      if (!sized) break
      return Buffer.concat([...parts, data.subarray(at, at + 2)])
    }
    if (at + 4 > data.length) break
    let end = at + 2 + data.readUInt16BE(at + 2)
    if (end > data.length) break
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (end - at < 9) break
      const height = data.readUInt16BE(at + 5), width = data.readUInt16BE(at + 7)
      if (!height || !width || height > 4096 || width > 4096) break
      sized = true
    }
    // Picture data follows this header, up to the next real marker.
    if (marker === 0xda) while (end < data.length && !(data[end] === 0xff && data[end + 1] > 0 && data[end + 1] < 0xff && (data[end + 1] < 0xd0 || data[end + 1] > 0xd7))) end++
    const label = data.toString('latin1', at + 4, at + 15)
    const metadata = marker === 0xfe || (marker >= 0xe0 && marker <= 0xef && !/^(JFIF\0|ICC_PROFILE|Adobe)/.test(label))
    if (!metadata) parts.push(data.subarray(at, end))
    at = end
  }
  throw problem
}
