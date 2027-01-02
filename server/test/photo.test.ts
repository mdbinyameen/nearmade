import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import sharp from 'sharp'

// Stands in for Azure: the sign-in address and a Blob container.
const blobs = new Map<string, Buffer>()
let signIns = 0, reads = 0
const azure = createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://azure')
  if (url.pathname === '/token') {
    signIns++
    const ok = req.headers['x-identity-header'] === 'proof' && url.searchParams.get('resource') === 'https://storage.azure.com'
    return void res.writeHead(ok ? 200 : 400).end(JSON.stringify({ access_token: 'pass', expires_on: String(Math.floor(Date.now() / 1000) + 3600) }))
  }
  if (req.headers.authorization !== 'Bearer pass' || !req.headers['x-ms-version']) return void res.writeHead(403).end()
  const parts: Buffer[] = []
  for await (const part of req) parts.push(part)
  if (req.method === 'PUT') {
    if (req.headers['x-ms-blob-type'] !== 'BlockBlob' || req.headers['content-type'] !== 'image/jpeg') return void res.writeHead(400).end()
    blobs.set(url.pathname, Buffer.concat(parts))
    return void res.writeHead(201).end()
  }
  const blob = blobs.get(url.pathname)
  if (!blob) return void res.writeHead(404).end()
  if (req.method === 'DELETE') { blobs.delete(url.pathname); return void res.writeHead(202).end() }
  reads++
  res.writeHead(200).end(blob)
})
await new Promise<void>(done => azure.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${(azure.address() as AddressInfo).port}`
Object.assign(process.env, { IDENTITY_ENDPOINT: `${base}/token`, IDENTITY_HEADER: 'proof', PHOTO_BUCKET_URL: `${base}/photos` })
delete process.env.PHOTO_KEY_ID
const { readPhoto, removePhoto, savePhoto } = await import('../src/photo.ts')
after(() => azure.close())

test('photos are kept in Azure Blob with the app\'s own sign-in', async () => {
  const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: 'orange' } }).jpeg().toBuffer()
  const id = await savePhoto(jpeg.toString('base64'))
  assert.deepEqual([...blobs.keys()].sort(), [`/photos/${id}`, `/photos/${id}-small`])
  assert.equal((await sharp(await readPhoto(`${id}-small`)).metadata()).width, 640)
  assert.equal(signIns, 1, 'both photo sizes use the same Azure sign-in')
  const start = reads
  const results = await Promise.all(Array.from({ length: 8 }, () => readPhoto(`${id}-small`)))
  assert.ok(results.every(r => r?.equals(results[0]!)))
  assert.equal(reads - start, 1, 'concurrent thumbnail reads share the store request')
  const before = signIns
  await removePhoto(id)
  assert.equal(await readPhoto(id), undefined)
  assert.equal(await readPhoto(`${id}-small`), undefined)
  assert.equal(signIns, before) // the sign-in is reused
  assert.equal(blobs.size, 0)
})
