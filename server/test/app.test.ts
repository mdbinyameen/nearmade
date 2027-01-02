import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer as createHttp } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import sharp from 'sharp'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { allergenNames, answerTime, cancelUnanswered, commissionFor } from '../src/actions.ts'
import { writeDraft, type Draft } from '../src/ai.ts'
import { createApp } from '../src/app.ts'
import { resetLink } from '../src/auth.ts'
import { openDb } from '../src/db.ts'

let clock = new Date('2027-01-04T10:00:00Z') // a Monday
// Each run gets its own database, removed at the end.
const admin = await openDb()
const name = `nearmade_test_${process.pid}`
await admin.run(`CREATE DATABASE ${name}`)
const testUrl = new URL(process.env.DATABASE_URL ?? 'postgres://fdk:fdk@localhost:5433/fdk'); testUrl.pathname = `/${name}`
// Two connection pools and two servers, as in a real launch.
const [db, secondDb] = await Promise.all([openDb(testUrl.href), openDb(testUrl.href)])
const places: Record<string, { lat: number; lng: number }> = { 'E17 7JN': { lat: 51.58431, lng: -0.02162 }, 'E17 9QT': { lat: 51.5902, lng: -0.0101 }, 'M1 1AE': { lat: 53.4774, lng: -2.2309 } }
let base = ''
let server: ReturnType<typeof createApp>, second: ReturnType<typeof createApp>

const post = async (path: string, body: unknown, token?: string) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json() as any }
}
const ok = async (action: string, input: unknown, token?: string) => {
  const r = await post(`/api/${action}`, input, token)
  assert.equal(r.status, 200, `${action}: ${r.body.error}`)
  return r.body
}
const fails = async (action: string, input: unknown, token: string | undefined, pattern: RegExp) => {
  const r = await post(`/api/${action}`, input, token)
  assert.notEqual(r.status, 200, `${action} should fail`)
  assert.match(r.body.error, pattern)
}
const account = async (name: string) => (await post('/auth/sign-up', { email: `${name}@example.com`, password: 'long-enough-1', name })).body.token as string
const complete = async (orderId: string) => ok('update_order_status', { orderId, status: 'completed', pin: (await ok('get_order', { orderId }, buyer)).pin }, seller)
const pay = (order: any) => fetch(order.paymentUrl, { method: 'POST' })

const kitchen = { name: 'Test Kitchen', about: 'Home food', cuisine: 'Thai', address: '7 Secret Road', postcode: 'E17 7JN', openDays: [5, 6], openFrom: '11:00', openTo: '20:00', noticeHours: 24, offersDelivery: true, deliveryRadiusKm: 4, deliveryFeePence: 200, minimumOrderPence: 0 }
const answers = (changes = {}) => ({ ...Object.fromEntries(allergenNames.map(a => [a, 'does_not_contain'])), ...changes })
const dish = { name: 'Green curry', description: 'Spicy', pricePence: 800, ingredients: 'Coconut, fish sauce', allergens: answers({ fish: 'contains' }), portionsPerDay: 5 }
// A JPEG with a location in its metadata and a hidden preview after its end.
const segment = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker, 0, body.length + 2]), body])
const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8]), segment(0xe1, Buffer.from('Exif\0\0SECRET-PLACE')),
  (await sharp({ create: { width: 1200, height: 900, channels: 3, background: 'orange' } }).jpeg().toBuffer()).subarray(2), Buffer.from('SECRET-PLACE'),
])
const photo = jpeg.toString('base64')
const draft: Draft = { isFood: true, name: 'Pad thai', description: 'Rice noodles.', ingredients: 'Rice noodles', category: 'meals', diets: [], pricePence: 7, portionsPerDay: null, allergensToCheck: [{ allergen: 'peanuts', reason: 'Often on top' }], questions: ['Which oil?'] }
const asked: { photo?: Buffer; notes?: string }[] = []
const friday = '2027-01-08T18:00:00Z'
let seller = '', buyer = '', staff = '', kitchenId = '', dishId = ''

before(async () => {
  // Links contain the port, so pick a free one before creating the app.
  const probe = createServer().listen(0, '127.0.0.1'); await once(probe, 'listening')
  const { port } = probe.address() as AddressInfo
  probe.close(); await once(probe, 'close')
  base = `http://127.0.0.1:${port}`
  const app = (db: typeof secondDb) => createApp({ db, baseUrl: base, now: () => clock, findPostcode: async p => places[p], findFoodBusinesses: async () => [], writeDraft: async from => { asked.push(from); return { ...draft, isFood: from.notes !== 'my cat' } } })
  server = app(db); second = app(secondDb)
  server.listen(port, '127.0.0.1'); second.listen(0, '127.0.0.1'); await Promise.all([once(server, 'listening'), once(second, 'listening')])

  seller = await account('seller'); buyer = await account('buyer'); await account('staff')
  await db.run("UPDATE users SET isAdmin = 1 WHERE email = 'staff@example.com'")
  staff = (await post('/auth/sign-in', { email: 'staff@example.com', password: 'long-enough-1' })).body.token
  kitchenId = (await ok('save_kitchen', kitchen, seller)).id
  dishId = (await ok('save_dish', dish, seller)).id
})
after(async () => {
  for (const s of [server, second]) { s.closeAllConnections(); s.close() }
  await Promise.all([db.close(), secondDb.close()])
  await admin.run(`DROP DATABASE ${name}`)
  await admin.close()
})

const order = (extra = {}) => ({ kitchenId, items: [{ dishId, quantity: 1 }], fulfilment: 'pickup', dueAt: friday, ...extra })

test('a kitchen is hidden until staff approve its documents', async () => {
  const documents = { registrationRef: 'R1', hygieneCertificateRef: 'H1', insuranceRef: 'I1', documentsExpire: '2027-12-01', sellerIsResponsible: true }
  assert.equal((await ok('search_kitchens', { postcode: 'E17 9QT' })).kitchens.length, 0)
  await fails('review_kitchen', { kitchenId, decision: 'approve', message: 'ok' }, staff, /submitted documents/)
  for (const kind of ['hygiene', 'insurance']) await ok('save_kitchen_document', { kind, photo }, seller)
  await ok('submit_kitchen_documents', documents, seller)
  await fails('review_kitchen', { kitchenId, decision: 'approve', message: 'ok' }, seller, /does not allow/)
  await ok('review_kitchen', { kitchenId, decision: 'approve', message: 'ok' }, staff)
  assert.equal((await ok('search_kitchens', { postcode: 'E17 9QT' })).kitchens.length, 1)
  assert.equal((await ok('search_kitchens', { postcode: 'M1 1AE' })).kitchens.length, 0)
})

test('public menu and notices use public information only', async () => {
  const page = await (await fetch(base + '/k/' + kitchenId)).text()
  assert.match(page, /Green curry/)
  assert.match(page, /Contains fish/)
  assert.doesNotMatch(page, /Secret Road|7JN|seller@example|51\.5843/)
  for (const path of ['/privacy', '/terms', '/delete-account']) assert.equal((await fetch(base + path)).status, 200)
  assert.doesNotMatch(page + await (await fetch(base + '/privacy')).text(), /private trial/)
})

test('day search checks opening hours and holiday return at London midnight', async () => {
  const search = async (day: string) => (await ok('search_kitchens', { postcode: 'E17 7JN', day })).kitchens.length
  assert.equal(await search('2027-01-08'), 1)
  assert.equal(await search('2027-01-07'), 0)
  await fails('search_kitchens', { postcode: 'E17 7JN', readyNow: true, deliveryOnly: true }, undefined, /pickup/)
  const saved = clock
  try {
    await ok('pause_orders', { paused: true, untilDay: '2027-04-02' }, seller)
    assert.equal(await search('2027-01-08'), 0)
    clock = new Date('2027-04-01T22:59:59Z')
    assert.equal((await ok('get_kitchen', { kitchenId })).pausedUntilDay, '2027-04-02')
    clock = new Date('2027-04-01T23:00:00Z')
    assert.equal((await ok('get_kitchen', { kitchenId })).paused, false)
  } finally { clock = saved; await ok('pause_orders', { paused: false }, seller) }
})

test('sold out today hides a dish from browsing and checkout, then restores it', async () => {
  const saved = clock
  try {
    await ok('set_dish_active', { dishId, active: false, todayOnly: true }, seller)
    assert.equal((await ok('get_kitchen', { kitchenId })).dishes.length, 0)
    await fails('price_order', order(), buyer, /no longer/)
    await fails('place_order', order(), buyer, /no longer/)
    clock = new Date('2027-01-05T00:00:00Z')
    assert.equal((await ok('get_kitchen', { kitchenId })).dishes.length, 1)
  } finally { clock = saved; await ok('set_dish_active', { dishId, active: true }, seller) }
})

test('quotes check the requested slot, and a changed price cannot reserve stock without confirmation', async () => {
  await fails('price_order', order({ dueAt: '2027-01-05T09:00:00Z' }), buyer, /notice/)
  await fails('price_order', order({ dueAt: '2027-01-06T18:00:00Z' }), buyer, /not open/)
  const all = order({ items: [{ dishId, quantity: 5 }] })
  const quote = await ok('price_order', all, buyer)
  const wrong = { ...all, expectedTotalPence: quote.totalPence - 10 }
  assert.equal((await post('/api/place_order', wrong, buyer)).status, 409)
  assert.equal((await ok('price_order', all, buyer)).totalPence, quote.totalPence)
  const confirmed = { ...all, expectedTotalPence: quote.totalPence }
  const held = await ok('place_order', confirmed, buyer)
  assert.equal((await ok('place_order', confirmed, buyer)).id, held.id)
  assert.equal((await post('/api/place_order', wrong, buyer)).status, 409)
  await fails('price_order', all, buyer, /Only 0/)
  await ok('cancel_order', { orderId: held.id }, buyer)
})

test('seller can open any of 201 historical orders and cleanup preserves totals', async () => {
  const { sweepPrivateData } = await import('../src/retention.ts')
  try {
    await db.run(`INSERT INTO orders (id, buyerId, kitchenId, status, payment, payToken, fulfilment, dueAt, dueDay, items,
      subtotalPence, deliveryFeePence, totalPence, createdAt, allergyNote) SELECT 'past-'||n, users.id, ?, 'completed',
      'paid', 'past-'||n, 'pickup', '2025-01-01T12:00:00Z', '2025-01-01', '[{}]', 100, 0, 100, 1, 'example'
      FROM users CROSS JOIN generate_series(1,201) n WHERE email = 'buyer@example.com'`, kitchenId)
    const history = async (offset: number) => (await ok('list_kitchen_orders', { includeFinished: true, offset }, seller)).orders
    assert.equal((await history(0)).length, 200)
    const [last] = await history(200)
    assert.equal((await ok('get_kitchen_order', { orderId: last.id }, seller)).allergyNote, 'example')
    await sweepPrivateData(db, Date.now(), 30)
    const cleared = await ok('get_kitchen_order', { orderId: last.id }, seller)
    assert.equal(cleared.allergyNote, null)
    assert.equal(cleared.totalPence, 100)
  } finally { await db.run("DELETE FROM orders WHERE id LIKE 'past-%'") }
})

test('authenticator enrolment requires password and a code, blocks code reuse and supports session revocation', async () => {
  const { TOTP } = await import('otpauth')
  const token = await account('secure')
  const credentials = { email: 'secure@example.com', password: 'long-enough-1' }
  const setup = await post('/auth/setup-mfa', credentials, token)
  assert.equal(setup.status, 200)
  const totp = new TOTP({ secret: setup.body.secret })
  const otp = totp.generate({ timestamp: Date.now() - 30000 })
  assert.equal((await post('/auth/enable-mfa', { otp }, token)).status, 200)
  assert.equal((await post('/auth/sign-in', credentials)).status, 401)
  assert.equal((await post('/auth/sign-in', { ...credentials, otp })).status, 401)
  const next = await post('/auth/sign-in', { ...credentials, otp: totp.generate() })
  assert.equal(next.status, 200)
  await ok('revoke_sessions', {}, next.body.token)
  for (const old of [token, next.body.token]) assert.equal((await post('/api/get_updates', {}, old)).status, 401)
})

test("a phone's rounded location finds the same kitchens as a postcode", async () => {
  const near = (await ok('search_kitchens', { lat: 51.58, lng: -0.02 })).kitchens
  assert.deepEqual([near.length, near[0].distanceKm], [1, 0])
  assert.equal((await ok('search_kitchens', { lat: 53.48, lng: -2.23 })).kitchens.length, 0)
  await fails('search_kitchens', { lat: 51.58 }, undefined, /postcode, or both/)
})

test('every allergen needs an answer', async () => {
  const { celery: _, ...missing } = answers() as Record<string, string>
  await fails('save_dish', { ...dish, allergens: missing }, seller, /celery/)
  await fails('save_dish', { ...dish, allergens: answers() }, seller, /none of the 14/)
  await fails('save_dish', { ...dish, allergens: answers({ gluten: 'may_contain' }) }, seller, /which cereals/)
  const avoid = async (a: string) => (await ok('search_kitchens', { postcode: 'E17 7JN', avoidAllergens: [a] })).kitchens.length
  assert.deepEqual([await avoid('fish'), await avoid('milk')], [0, 1])
})

test("the seller's home address stays private until the order is accepted", async () => {
  const shown = JSON.stringify([await ok('search_kitchens', { postcode: 'E17 7JN' }), await ok('get_kitchen', { kitchenId })])
  assert.doesNotMatch(shown, /Secret|51\.5843|7JN/)
  const placed = await ok('place_order', order(), buyer)
  await pay(placed)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).pickup, null)
  await ok('respond_to_order', { orderId: placed.id, accept: true }, seller)
  assert.match((await ok('get_order', { orderId: placed.id }, buyer)).pickup.address, /7 Secret Road/)
  await ok('update_order_status', { orderId: placed.id, status: 'cooking' }, seller)
  await fails('update_order_status', { orderId: placed.id, status: 'completed' }, seller, /Next step: ready/)
  await ok('update_order_status', { orderId: placed.id, status: 'ready' }, seller)
  await fails('update_order_status', { orderId: placed.id, status: 'out_for_delivery' }, seller, /Next step: completed/)
  await complete(placed.id)
  await ok('review_order', { orderId: placed.id, rating: 5 }, buyer)
  await fails('review_order', { orderId: placed.id, rating: 1 }, buyer, /already/)
})

test('a double tap or a retry returns the same unpaid order', async () => {
  const all = order({ items: [{ dishId, quantity: 4 }], note: 'Tap tap' })
  const taps = await Promise.all([ok('place_order', all, buyer), ok('place_order', all, buyer)])
  assert.equal(taps[0].id, taps[1].id)
  await fails('place_order', order({ items: [{ dishId, quantity: 1 }], note: 'Another' }), buyer, /Only 0/)
  await ok('save_dish', { ...dish, dishId, pricePence: 900, portionsPerDay: 10 }, seller)
  const dearer = await ok('place_order', all, buyer)
  assert.notEqual(dearer.id, taps[0].id, 'a new price makes a new order')
  await ok('save_dish', { ...dish, dishId }, seller)
  for (const { id } of [taps[0], dearer]) await ok('cancel_order', { orderId: id }, buyer)
})

test('notice, opening hours, distance and portions are enforced', async () => {
  await fails('place_order', order({ dueAt: '2027-01-05T09:00:00Z' }), buyer, /notice/)
  await fails('place_order', order({ dueAt: '2027-01-06T18:00:00Z' }), buyer, /not open/)
  await fails('place_order', order({ dueAt: '2027-01-08T20:01:00Z' }), buyer, /not open/)
  await fails('place_order', order({ fulfilment: 'delivery', deliveryAddress: '1 Far Street', deliveryPostcode: 'M1 1AE' }), buyer, /that far/)
  await fails('place_order', order({ items: [{ dishId, quantity: 3 }, { dishId, quantity: 3 }] }), buyer, /Only 4/)
  const held = await ok('place_order', order({ items: [{ dishId, quantity: 4 }] }), buyer)
  await fails('place_order', order(), buyer, /Only 0/)
  clock = new Date(clock.getTime() + 31 * 60_000)
  assert.equal((await pay(held)).status, 409)
  await ok('cancel_order', { orderId: (await ok('place_order', order(), buyer)).id }, buyer)
})

test('unpaid orders never reach the kitchen, and an allergy note must be confirmed', async () => {
  await fails('place_order', order({ allergyNote: 'Severe peanut allergy' }), buyer, /confirm we may store/)
  const placed = await ok('place_order', order({ allergyNote: 'Severe peanut allergy', allergyConsent: true }), buyer)
  const page = await (await fetch(placed.paymentUrl)).text()
  assert.match(page, /Contains fish\./)
  assert.doesNotMatch(page, /none of the 14/)
  assert.equal((await ok('list_kitchen_orders', {}, seller)).orders.length, 0)
  await fails('respond_to_order', { orderId: placed.id, accept: true }, seller, /not found/)
  assert.equal((await pay(placed)).status, 200)
  assert.equal((await pay(placed)).status, 200)
  assert.equal((await ok('get_kitchen_order', { orderId: placed.id }, seller)).id, placed.id)
  await fails('get_kitchen_order', { orderId: placed.id }, buyer, /not found/)
  const [seen] = (await ok('list_kitchen_orders', {}, seller)).orders
  assert.equal(seen.allergyNote, 'Severe peanut allergy')
  assert.equal(seen.paymentUrl, null)
  await fails('respond_to_order', { orderId: placed.id, accept: true }, seller, /peanut/)
  await ok('respond_to_order', { orderId: placed.id, accept: false }, seller)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).payment, 'refunded')
})

test('live location is only shared during delivery, and only with that buyer', async () => {
  const placed = await ok('place_order', order({ fulfilment: 'delivery', deliveryAddress: '1 Near Street', deliveryPostcode: 'E17 9QT' }), buyer)
  assert.equal(placed.totalPence, 1000)
  await pay(placed)
  const at = { orderId: placed.id, lat: 51.58, lng: -0.02 }
  await ok('respond_to_order', { orderId: placed.id, accept: true }, seller)
  await fails('share_delivery_location', at, seller, /only shared/)
  for (const status of ['cooking', 'ready', 'out_for_delivery']) await ok('update_order_status', { orderId: placed.id, status }, seller)
  await ok('share_delivery_location', at, seller)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).courier.lat, 51.58)
  await fails('get_order', { orderId: placed.id }, staff, /not found/)
  await complete(placed.id)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).courier, null)
})

test('cash orders need the buyer to confirm, a PIN to finish, and commission after the free orders', async () => {
  const cash = (extra = {}) => order({ dueAt: '2027-01-15T18:00:00Z', payWith: 'cash', ...extra })
  const settings = { ...kitchen, accepts: ['online', 'cash'], payInPersonUpToPence: 2000 }
  const mine = () => ok('get_my_kitchen', {}, seller)
  const status = (orderId: string, status: string, pin?: string) => ({ orderId, status, pin })
  const ready = async (extra = {}) => {
    const placed = await ok('place_order', cash(extra), buyer)
    await pay(placed)
    await ok('respond_to_order', { orderId: placed.id, accept: true }, seller)
    for (const s of ['cooking', 'ready']) await ok('update_order_status', status(placed.id, s), seller)
    return placed.id as string
  }
  await fails('place_order', cash(), buyer, /takes: online/)
  await ok('save_kitchen', settings, seller)
  await fails('place_order', cash({ payWith: 'card' }), buyer, /takes: online, cash/)
  await fails('place_order', cash({ items: [{ dishId, quantity: 3 }] }), buyer, /takes: online\./)

  const placed = await ok('place_order', cash(), buyer)
  assert.equal((await ok('list_kitchen_orders', {}, seller)).orders.some((o: any) => o.id === placed.id), false)
  assert.match(await (await pay(placed)).text(), /Pay Test Kitchen £8\.00 in cash/)
  await ok('respond_to_order', { orderId: placed.id, accept: false }, seller)
  assert.equal((await ok('get_order', { orderId: placed.id }, buyer)).payment, 'not_taken')

  const { freeOrdersLeft } = await mine()
  const free = await ready()
  const { pin } = await ok('get_order', { orderId: free }, buyer)
  const wrong = pin === '0000' ? '1111' : '0000'
  assert.equal((await ok('list_kitchen_orders', {}, seller)).orders.find((o: any) => o.id === free).pin, null)
  await fails('update_order_status', status(free, 'completed'), seller, /Ask the buyer/)
  for (let i = 0; i < 5; i++) await fails('update_order_status', status(free, 'completed', wrong), seller, /PIN is wrong/)
  await fails('update_order_status', status(free, 'completed', pin), seller, /Too many/)
  await fails('complete_order', { orderId: free }, seller, /does not allow/)
  await ok('complete_order', { orderId: free }, staff)
  assert.deepEqual([(await mine()).freeOrdersLeft, (await mine()).owedPence], [freeOrdersLeft - 1, 0])

  await db.run('UPDATE kitchens SET freeOrdersLeft = 0 WHERE id = ?', kitchenId)
  await complete(await ready())
  assert.equal((await mine()).owedPence, 80)
  const late = await ready()
  await db.run('UPDATE kitchens SET owedPence = 4930 WHERE id = ?', kitchenId)
  await complete(late)
  assert.equal((await mine()).owedPence, 5010)
  assert.deepEqual((await ok('get_kitchen', { kitchenId })).accepts, ['online'])
  await fails('place_order', cash(), buyer, /takes: online\./)
  assert.deepEqual((await db.all('SELECT pence FROM ledger WHERE kitchenId = ?', kitchenId)).map(r => r.pence), [80, 80])
  await db.run('UPDATE kitchens SET owedPence = 160, freeOrdersLeft = 50 WHERE id = ?', kitchenId)

  const online = await ok('place_order', cash({ payWith: 'online' }), buyer)
  await pay(online)
  await fails('cancel_accepted_order', { orderId: online.id, reason: 'Ill' }, seller, /is placed/)
  await ok('respond_to_order', { orderId: online.id, accept: true }, seller)
  await ok('cancel_accepted_order', { orderId: online.id, reason: 'Ill' }, seller)
  assert.equal((await ok('get_order', { orderId: online.id }, buyer)).payment, 'refunded')
  const [flag] = (await ok('list_kitchens_for_review', {}, staff)).unfinished
  assert.deepEqual([flag.id, flag.unfinished >= 3], [kitchenId, true])
})

test('last call reaches followers, once a day', async () => {
  const favourites = async () => (await ok('search_kitchens', { postcode: 'E17 7JN', favourites: true }, buyer)).kitchens.length
  assert.equal(await favourites(), 0)
  await ok('follow_kitchen', { kitchenId, follow: true }, buyer)
  assert.equal(await favourites(), 1)
  assert.equal((await post('/api/search_kitchens', { postcode: 'E17 7JN', favourites: true })).status, 401)
  assert.equal((await ok('send_last_call', { message: 'Orders close at 6pm' }, seller)).sentTo, 1)
  await fails('send_last_call', { message: 'Again' }, seller, /24 hours/)
  assert.equal((await ok('list_notifications', {}, buyer)).notifications[0].body, 'Orders close at 6pm')
})

test('an assistant connects with OAuth, orders over MCP, and cannot exceed what was allowed', async () => {
  const unauthorised = await fetch(`${base}/mcp`, { method: 'POST' })
  assert.equal(unauthorised.status, 401)
  assert.match(unauthorised.headers.get('www-authenticate')!, /oauth-protected-resource/)
  assert.equal((await post('/oauth/register', { redirect_uris: ['http://evil.example/cb'] })).status, 400)
  const redirect_uri = 'https://assistant.example/cb'
  const { client_id } = (await post('/oauth/register', { client_name: '<b>Bot</b>', redirect_uris: [redirect_uri] })).body
  const verifier = 'v'.repeat(50)
  const query = { client_id, redirect_uri, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), state: 's1', resource: `${base}/mcp` }
  const consent = await (await fetch(`${base}/oauth/authorize?${new URLSearchParams(query)}`)).text()
  assert.doesNotMatch(consent, /<b>Bot/)
  assert.equal((await fetch(`${base}/oauth/authorize?${new URLSearchParams({ ...query, redirect_uri: 'https://evil.example' })}`)).status, 400)
  const signIn = () => fetch(`${base}/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...query, email: 'buyer@example.com', password: 'long-enough-1', order: 'on', decision: 'allow' }) })
  const codeFrom = async () => new URL((await signIn()).headers.get('location')!).searchParams.get('code')!
  const exchange = (code: string, code_verifier = verifier) => post('/oauth/token', { grant_type: 'authorization_code', code, code_verifier, client_id, redirect_uri })
  assert.equal((await exchange(await codeFrom(), 'wrong')).status, 400)
  const code = await codeFrom()
  const tokens = (await exchange(code)).body
  assert.equal((await exchange(code)).status, 400, 'a code works once')
  const refresh = () => post('/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id })
  assert.equal((await refresh()).status, 200)
  assert.equal((await refresh()).status, 400, 'a refresh token works once')

  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } }))
  const names = (await client.listTools()).tools.map(t => t.name)
  assert.ok(names.includes('place_order') && !names.includes('save_dish') && !names.includes('review_kitchen'))
  const result = await client.callTool({ name: 'place_order', arguments: order({ dueAt: '2027-01-09T18:00:00Z' }) }) as any
  const placed = JSON.parse(result.content[0].text)
  assert.equal(placed.status, 'awaiting_payment')
  assert.match(placed.paymentUrl, /\/pay\//)
  await client.close()
  await fails('save_dish', dish, tokens.access_token, /does not allow/)
})

test('deleting an account removes personal details and sign-ins', async () => {
  const token = await account('leaver')
  await post('/auth/delete-account', { email: 'leaver@example.com', password: 'long-enough-1' })
  await fails('list_my_orders', {}, token, /expired/)
  assert.equal(await db.get("SELECT 1 FROM users WHERE email = 'leaver@example.com'"), undefined)
})

test('photos are cleaned, replaced and removed with the account', async () => {
  const owner = await account('photographer')
  const mine = await ok('save_kitchen', { ...kitchen, photo }, owner)
  const saved = await ok('save_dish', { ...dish, photo }, owner)
  const served = await fetch(saved.photoUrl)
  assert.equal(served.headers.get('content-type'), 'image/jpeg')
  assert.equal(served.headers.get('cache-control'), 'public, max-age=86400, immutable')
  await db.run("UPDATE kitchens SET status = 'live', documentsExpire = '2099-01-01' WHERE id = ?", mine.id)
  const html = await (await fetch(base + '/k/' + mine.id)).text()
  assert.match(html, /fetchpriority="high"[^>]*-small"/)
  assert.ok(html.includes('loading="lazy"') && html.includes(saved.smallPhotoUrl))
  assert.ok(!html.includes('src="' + saved.photoUrl + '"'))
  await db.run("UPDATE kitchens SET status = 'draft' WHERE id = ?", mine.id)
  const bytes = Buffer.from(await served.arrayBuffer())
  assert.ok(!bytes.includes('SECRET') && bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9])))
  const small = await sharp(Buffer.from(await (await fetch(saved.smallPhotoUrl)).arrayBuffer())).metadata()
  assert.deepEqual([small.width, small.height], [640, 480])
  assert.equal((await fetch(`${base}/photos/..%2Fbackups`)).status, 404)
  const kept = await ok('save_dish', { ...dish, dishId: saved.id, name: 'Red curry' }, owner)
  assert.equal(kept.photoUrl, saved.photoUrl)
  const replaced = await ok('save_dish', { ...dish, dishId: saved.id, photo }, owner)
  for (const url of [saved.photoUrl, saved.smallPhotoUrl]) assert.equal((await fetch(url)).status, 404)
  for (const bad of ['aGVsbG8=', jpeg.subarray(0, 30).toString('base64')]) await fails('save_dish', { ...dish, photo: bad }, owner, /could not be read/)
  const kitchenPhoto = (await ok('get_my_kitchen', {}, owner)).photoUrl
  assert.ok(mine.id && (await fetch(kitchenPhoto)).ok)
  await post('/auth/delete-account', { email: 'photographer@example.com', password: 'long-enough-1' })
  for (const url of [kitchenPhoto, replaced.photoUrl]) assert.equal((await fetch(url)).status, 404)
})

test('food types and diets are searchable, and a label cannot contradict the allergens', async () => {
  const names = async (input: object) => (await ok('search_kitchens', { postcode: 'E17 7JN', ...input })).kitchens.flatMap((k: any) => k.dishes.map((d: any) => d.name))
  await fails('save_dish', { ...dish, diets: ['vegetarian'] }, seller, /can't contain fish/)
  await fails('save_dish', { ...dish, allergens: answers({ milk: 'contains' }), diets: ['vegan'] }, seller, /can't contain milk/)
  await ok('save_dish', { ...dish, name: 'Party tray', allergens: answers({ soya: 'contains' }), diets: ['vegan', 'halal'], category: 'party' }, seller)
  assert.deepEqual(await names({ diets: ['vegetarian', 'halal'] }), ['Party tray'])
  assert.deepEqual(await names({ category: 'party' }), ['Party tray'])
  assert.deepEqual(await names({ query: 'halal tray' }), ['Party tray'])
  assert.deepEqual(await names({ category: 'cakes' }), [])
})

test('a draft listing never answers allergens, and is limited', async () => {
  const made = await ok('draft_dish', { photo, notes: 'pad thai' }, seller)
  assert.equal(made.name, 'Pad thai')
  assert.equal(made.pricePence, null) // 7p is not a price we allow
  assert.ok(!('allergens' in made) && !asked[0].photo!.includes('SECRET'))
  await fails('draft_dish', { notes: 'my cat' }, seller, /look like food/)
  await fails('draft_dish', {}, seller, /Add a photo/)
  await fails('draft_dish', { notes: 'x' }, buyer, /no kitchen yet/)
  for (let i = 2; i < 30; i++) await ok('draft_dish', { notes: 'x' }, seller)
  await fails('draft_dish', { notes: 'x' }, seller, /30 times/)
})

test('the draft request to Claude has the expected shape, and a refusal is explained', async () => {
  let sent: any, reply: object = {}
  const claude = createHttp(async (req, res) => {
    sent = JSON.parse(Buffer.concat(await req.toArray()).toString())
    res.setHeader('content-type', 'application/json').end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', usage: { input_tokens: 1, output_tokens: 1 }, ...reply }))
  }).listen(0, '127.0.0.1')
  await once(claude, 'listening')
  Object.assign(process.env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${(claude.address() as AddressInfo).port}`, ANTHROPIC_API_KEY: 'test' })
  try {
    reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(draft) }] }
    assert.deepEqual(await writeDraft({ photo: jpeg, notes: 'pad thai' }), draft)
    assert.equal(sent.messages[0].content[0].source.data, photo)
    assert.equal(sent.output_config.format.type, 'json_schema')
    reply = { stop_reason: 'refusal', content: [] }
    await assert.rejects(writeDraft({ notes: 'x' }), /not available/)
  } finally { claude.closeAllConnections(); claude.close() }
})

test('kitchens get 2 or 6 hours to answer, never at night, and never more than half the time left', () => {
  const by = (placed: string, dueAt: string, quantity = 1) => new Date(answerTime(new Date(placed), { items: JSON.stringify([{ quantity }]), dueAt, dueDay: dueAt.slice(0, 10) })).toISOString().slice(0, 16)
  assert.equal(by('2027-01-04T11:00Z', '2027-01-04T19:00Z'), '2027-01-04T13:00', 'same day')
  assert.equal(by('2027-01-04T11:00Z', '2027-01-06T19:00Z'), '2027-01-04T17:00', 'later day')
  assert.equal(by('2027-01-04T06:30Z', '2027-01-04T21:30Z', 20), '2027-01-04T12:30', 'party order')
  assert.equal(by('2027-01-04T23:00Z', '2027-01-06T19:00Z'), '2027-01-05T10:00', 'at night')
  assert.equal(by('2027-07-05T19:00Z', '2027-07-08T19:00Z'), '2027-07-06T09:00', 'summer time')
  assert.equal(by('2027-01-04T11:00Z', '2027-01-04T12:00Z'), '2027-01-04T11:30', 'due soon')
})

test('an unanswered order is cancelled and refunded once, and an answered one is left alone', async () => {
  const [missed, answered] = [await ok('place_order', order(), buyer), await ok('place_order', order({ note: 'Second' }), buyer)]
  await pay(missed); await pay(answered)
  await ok('respond_to_order', { orderId: answered.id, accept: true }, seller)
  const { answerBy } = await ok('get_order', { orderId: missed.id }, buyer)
  assert.ok((await ok('get_updates', {}, seller)).updates.some((u: any) => u.orderId === missed.id && /^Answer by/.test(u.label)))
  const before = clock
  try {
    clock = new Date(Date.parse(answerBy) - 1000); await cancelUnanswered(server.context())
    assert.equal((await ok('get_order', { orderId: missed.id }, buyer)).status, 'placed')
    clock = new Date(answerBy); await Promise.all([cancelUnanswered(server.context()), cancelUnanswered(second.context())])
    const ended = await ok('get_order', { orderId: missed.id }, buyer)
    assert.deepEqual([ended.status, ended.payment, ended.answerBy], ['rejected', 'refunded', null])
    assert.equal((await ok('get_order', { orderId: answered.id }, buyer)).status, 'accepted')
    assert.equal((await ok('list_notifications', {}, seller)).notifications.filter((n: any) => n.title === 'You missed an order').length, 1)
    await fails('respond_to_order', { orderId: missed.id, accept: true }, seller, /already answered/)
  } finally { clock = before }
  await ok('cancel_accepted_order', { orderId: answered.id, reason: 'test' }, seller)
})

test('a busy kitchen takes no new orders until midnight', async () => {
  await ok('pause_orders', { paused: true }, seller)
  assert.equal((await ok('get_kitchen', { kitchenId })).paused, true)
  await fails('price_order', order(), buyer, /busy/)
  await fails('place_order', order(), buyer, /busy/)
  const before = clock
  try { clock = new Date('2027-01-05T00:00:01Z'); assert.equal((await ok('get_kitchen', { kitchenId })).paused, false) } finally { clock = before }
  await ok('pause_orders', { paused: false }, seller)
  assert.equal((await ok('get_kitchen', { kitchenId })).paused, false)
})

test('a surprise bag shows every possible allergen, sells out, and is collected with the PIN', async () => {
  const before = clock
  const nutty = await ok('save_dish', { ...dish, name: 'Nut cake', diets: ['vegetarian'], allergens: answers({ nuts: 'contains', fish: 'may_contain' }), allergenDetail: 'almond' }, seller)
  const offer = { dishIds: [dishId, nutty.id], count: 2, pricePence: 400, usualPence: 1200, from: '12:00', until: '14:00', safeToEat: true }
  try {
    clock = new Date('2027-01-04T11:00:00Z') // a Monday, when this kitchen is closed for ordering ahead
    await fails('offer_bag', { ...offer, until: '11:10' }, seller, /30 minutes/)
    await fails('offer_bag', { ...offer, pricePence: 1200 }, seller, /lower/)
    await fails('offer_bag', { ...offer, dishIds: ['nope'] }, seller, /not found/)
    await ok('pause_orders', { paused: true }, seller)
    const bag = await ok('offer_bag', offer, seller)
    assert.deepEqual([bag.allergens.fish, bag.allergens.nuts, bag.allergens.milk, bag.allergenDetail, bag.diets], ['contains', 'contains', 'does_not_contain', 'almond', []])
    const ready = async (extra = {}) => (await ok('search_kitchens', { postcode: 'E17 7JN', readyNow: true, ...extra })).kitchens
    assert.deepEqual((await ready()).map((k: any) => k.dishes.map((d: any) => [d.name, d.bag.left])), [[['Surprise bag', 2]]])
    assert.equal((await ready({ avoidAllergens: ['nuts'] })).length, 0)
    const wants = (extra = {}) => order({ items: [{ dishId: bag.id, quantity: 1 }], ...extra })
    await fails('place_order', wants({ items: [{ dishId: bag.id, quantity: 1 }, { dishId, quantity: 1 }] }), buyer, /on its own/)
    await fails('place_order', wants({ allergyNote: 'nuts' }), buyer, /already made/)
    await fails('place_order', wants({ items: [{ dishId: bag.id, quantity: 3 }] }), buyer, /Only 2/)
    assert.equal((await ok('price_order', wants(), buyer)).totalPence, 400)
    await fails('price_order', wants({ fulfilment: 'delivery' }), buyer, /pickup only/)
    await fails('price_order', wants({ items: [{ dishId: bag.id, quantity: 1 }, { dishId, quantity: 1 }] }), buyer, /on its own/)
    const mine = await ok('place_order', wants(), buyer)
    assert.deepEqual([mine.dueAt, mine.collectFrom], ['2027-01-04T14:00:00.000Z', '2027-01-04T12:00:00.000Z'])
    await pay(mine)
    const paid = await ok('get_order', { orderId: mine.id }, buyer)
    assert.deepEqual([paid.status, paid.answerBy, !!paid.pickup, !!paid.pin], ['ready', null, true, true])
    await fails('cancel_order', { orderId: mine.id }, buyer, /./)
    await complete(mine.id)
    const last = await ok('place_order', wants(), buyer)
    assert.equal((await ready()).length, 0, 'sold out')
    await fails('price_order', wants(), buyer, /Only 0/)
    clock = new Date('2027-01-04T14:00:00Z')
    await fails('price_order', wants(), buyer, /no longer/)
    assert.equal((await pay(last)).status, 409, 'too late to collect')
    assert.ok((await ok('get_kitchen', { kitchenId })).dishes.every((d: any) => !d.bag))
    assert.ok((await ok('get_pantry', {}, seller)).recipes.every((r: any) => r.name !== 'Surprise bag'))
  } finally { clock = before }
  await ok('pause_orders', { paused: false }, seller)
  await ok('set_dish_active', { dishId: nutty.id, active: false }, seller)
})

test('a reset link changes the password once and signs out every device', async () => {
  const old = await account('forgetful')
  const replaced = await resetLink(db, base, 'forgetful@example.com'), link = await resetLink(db, base, ' Forgetful@example.com ')
  const choose = (link: string, password: string) => fetch(link, { method: 'POST', body: new URLSearchParams({ password }) })
  const signIn = async (password: string) => (await post('/auth/sign-in', { email: 'forgetful@example.com', password })).status
  assert.equal((await fetch(link)).status, 200) // Opening it does not use it up.
  assert.equal((await choose(link, 'short')).status, 400)
  assert.equal((await choose(replaced, 'brand-new-pass')).status, 410)
  assert.equal(await signIn('long-enough-1'), 200)
  const together = await Promise.all([choose(link, 'brand-new-pass'), choose(link, 'brand-new-pass')])
  assert.deepEqual(together.map(r => r.status).sort(), [200, 410])
  assert.equal(await signIn('long-enough-1'), 401)
  assert.equal(await signIn('brand-new-pass'), 200)
  await fails('get_updates', {}, old, /expired/)
  await fails('get_updates', {}, link.split('/').pop(), /expired/)
  await assert.rejects(resetLink(db, base, 'nobody@example.com'), /No account/)
})

test('repeated wrong passwords are slowed down', async () => {
  const wrong = () => post('/auth/sign-in', { email: 'seller@example.com', password: 'nope' })
  for (let i = 0; i < 8; i++) assert.equal((await wrong()).status, 401)
  assert.equal((await wrong()).status, 429)
})

test('requests on two servers at once cannot oversell, double-answer or skip limits', async () => {
  const urls = [base, `http://127.0.0.1:${(second.address() as AddressInfo).port}`]
  const together = (count: number, path: string, body: unknown, token?: string) => Promise.all(Array.from({ length: count }, async (_, i) => {
    const r = await fetch(urls[i % 2] + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(typeof body === 'function' ? body(i) : body) })
    return { status: r.status, body: await r.json() as any }
  }))
  const won = (results: { status: number }[]) => results.filter(r => r.status === 200).length
  const rare = await ok('save_dish', { ...dish, name: 'Rare dish', portionsPerDay: 3 }, seller)
  const orders = await together(20, '/api/place_order', (i: number) => order({ items: [{ dishId: rare.id, quantity: 1 }], note: `Order ${i}` }), buyer)
  assert.equal(won(orders), 3)
  assert.ok(orders.filter(r => r.status !== 200).every(r => /Only 0/.test(r.body.error)))

  const { id: orderId, paymentUrl } = orders.find(r => r.status === 200)!.body
  const path = new URL(paymentUrl).pathname
  await Promise.all(Array.from({ length: 10 }, (_, i) => fetch(urls[i % 2] + path, { method: 'POST' })))
  assert.equal((await db.all("SELECT 1 FROM notifications WHERE orderId = ? AND title = 'New order'", orderId)).length, 1)
  assert.equal(won(await together(10, '/api/respond_to_order', { orderId, accept: true }, seller)), 1)

  const other = await account('lastcaller')
  const theirs = await ok('save_kitchen', kitchen, other)
  for (const kind of ['hygiene', 'insurance']) await ok('save_kitchen_document', { kind, photo }, other)
  await ok('submit_kitchen_documents', { registrationRef: 'R', hygieneCertificateRef: 'H', insuranceRef: 'I', documentsExpire: '2027-12-01', sellerIsResponsible: true }, other)
  await ok('review_kitchen', { kitchenId: theirs.id, decision: 'approve', message: 'ok' }, staff)
  assert.equal(won(await together(10, '/api/send_last_call', { message: 'Hurry' }, other)), 1)
  assert.equal(won(await together(40, '/api/draft_dish', { notes: 'x' }, other)), 30)

  const guesses = await together(20, '/auth/sign-in', { email: 'lastcaller@example.com', password: 'nope' })
  assert.equal(guesses.filter(r => r.status === 401).length, 8)
  assert.equal(guesses.filter(r => r.status === 429).length, 12)
})

test('search returns the nearest kitchens first, a page at a time, without repeats', async () => {
  const [{ id: from }] = await db.all('SELECT id FROM kitchens WHERE id = ?', kitchenId)
  for (let i = 0; i < 45; i++) {
    await db.run("INSERT INTO users (id, email, password, name) VALUES (?, ?, 'x', 'x')", `far${i}`, `far${i}@example.com`)
    await db.run(`INSERT INTO kitchens SELECT (jsonb_populate_record(k, jsonb_build_object('id', ?::text, 'ownerId', ?::text, 'lat', 53.4 + ?::float8 / 1000, 'lng', -2.2))).* FROM kitchens k WHERE id = ?`, `far${i}`, `far${i}`, i, from)
    await db.run(`INSERT INTO dishes (id, kitchenId, name, description, pricePence, ingredients, allergens, allergenDetail, portionsPerDay)
      SELECT ?, ?, name, description, pricePence, ingredients, allergens, allergenDetail, portionsPerDay FROM dishes WHERE id = ?`, `far${i}`, `far${i}`, dishId)
  }
  const seen: any[] = []
  let offset: number | null = 0, pages = 0
  while (offset !== null) {
    const page = await ok('search_kitchens', { lat: 53.4, lng: -2.2, radiusKm: 20, offset })
    seen.push(...page.kitchens); offset = page.nextOffset; pages++
  }
  assert.deepEqual([pages, seen.length, new Set(seen.map(k => k.id)).size], [3, 45, 45])
  assert.deepEqual(seen.map(k => k.distanceKm), seen.map(k => k.distanceKm).sort((a, b) => a - b))
  assert.equal((await ok('search_kitchens', { lat: 53.4, lng: -2.2, radiusKm: 1 })).kitchens.every((k: any) => k.distanceKm <= 1), true)
})

test('staff recall pauses the listing and notifies affected buyers once', async () => {
  const input = { kitchenId, incident: 'test-recall', fromDay: '2027-01-01', throughDay: '2027-01-31', instructions: 'Contact the kitchen.', confirm: true }
  await fails('recall_food', input, seller, /does not allow/)
  const result = await ok('recall_food', input, staff)
  assert.ok(result.buyers > 0)
  await fails('recall_food', input, staff, /already/)
  await fails('get_kitchen', { kitchenId }, undefined, /not found/)
  const { notifications } = await ok('list_notifications', {}, buyer)
  assert.equal(notifications.filter((n: any) => n.title.startsWith('Food recall')).length, 1)
})

test('request limits expire and isolate accounts', async () => {
  const { requestBudget } = await import('../src/limits.ts')
  const budget = requestBudget()
  budget('one', 1, 0)
  assert.throws(() => budget('one', 1, 100), /Too many/)
  budget('two', 1, 100)
  budget('one', 1, 60000)
})

test('one discount per order: the best of offers, a voucher and a full stamp card, and commission on the reduced price', async () => {
  const shop = await account('offers-seller'), ann = await account('offers-ann'), ben = await account('offers-ben')
  const kitchenId = (await ok('save_kitchen', { ...kitchen, name: 'Offer Kitchen', minimumOrderPence: 0 }, shop)).id
  await db.run("UPDATE kitchens SET status = 'live', documentsExpire = '2099-01-01', freeOrdersLeft = 0 WHERE id = ?", kitchenId)
  const dishId = (await ok('save_dish', { ...dish, portionsPerDay: 100 }, shop)).id
  const want = (quantity = 1, extra = {}) => ({ kitchenId, items: [{ dishId, quantity }], fulfilment: 'pickup', ...extra })
  const buy = async (who: string, quantity = 1, extra = {}) => ok('place_order', { ...want(quantity, extra), dueAt: '2027-02-05T18:00:00Z' }, who)
  const finish = async (o: any, who: string) => {
    await pay(o); await ok('respond_to_order', { orderId: o.id, accept: true }, shop)
    for (const status of ['cooking', 'ready']) await ok('update_order_status', { orderId: o.id, status }, shop)
    return ok('update_order_status', { orderId: o.id, status: 'completed', pin: (await ok('get_order', { orderId: o.id }, who)).pin }, shop)
  }
  const offer = (extra = {}) => ok('create_offer', { kind: 'percent', percent: 20, lastDay: '2027-02-28', orderLimit: 10, ...extra }, shop)
  const seen = async (who?: string) => ok('get_kitchen', { kitchenId }, who)

  await fails('create_offer', { kind: 'percent', percent: 60, lastDay: '2027-02-28', orderLimit: 1 }, shop, /50/)
  await fails('create_offer', { kind: 'bogof', percent: 20, lastDay: '2027-02-28', orderLimit: 1 }, shop, /percent/)
  await fails('create_offer', { kind: 'bogof', lastDay: '2026-12-31', orderLimit: 1 }, shop, /last day/)

  // The limit counts unpaid orders, and a cancelled one gives its place back. A retry keeps its own.
  const shortOffer = await offer({ code: 'SHORT' })
  const quoted = await ok('price_order', want(1, { code: 'SHORT' }), ann)
  await ok('end_offer', { offerId: shortOffer.id }, shop)
  const expired = await post('/api/place_order', {
    ...want(1, { code: 'SHORT' }), dueAt: '2027-02-05T18:00:00Z', expectedTotalPence: quoted.totalPence,
  }, ann)
  assert.equal(expired.status, 409)
  assert.match(expired.body.error, /code/)
  const twenty = await offer({ orderLimit: 1 })
  const first = await buy(ann)
  assert.deepEqual([first.discountPence, first.discountLabel, first.totalPence], [160, '20% off', 640])
  assert.equal((await buy(ann)).id, first.id)
  assert.match(await (await fetch(first.paymentUrl)).text(), /20% off: −£1\.60.*Total £6\.40/s)
  assert.equal((await ok('price_order', want(), ben)).discountPence, 0)
  assert.deepEqual((await seen()).offers, [])
  await ok('cancel_order', { orderId: first.id }, ann)
  assert.deepEqual((await seen()).offers, [{ label: '20% off', lastDay: '2027-02-28' }])
  assert.match(await (await fetch(`${base}/k/${kitchenId}`)).text(), /20% off<\/strong> until 28\/02\/2027/)
  const done = await finish(await buy(ann), ann)
  assert.deepEqual([done.totalPence, done.commissionPence], [640, 64])
  await ok('end_offer', { offerId: twenty.id }, shop)
  await fails('end_offer', { offerId: twenty.id }, shop, /not found/)

  // Free delivery does not reduce the commission, because the fee was never part of it.
  await offer({ kind: 'free_delivery', percent: undefined })
  const sent = await buy(ann, 1, { fulfilment: 'delivery', deliveryAddress: '1 Road', deliveryPostcode: 'E17 9QT' })
  assert.deepEqual([sent.discountPence, sent.totalPence], [200, 800])
  assert.equal(await commissionFor({ db, now: () => clock } as any, { id: kitchenId, freeOrdersLeft: 0 }, (await db.get('SELECT * FROM orders WHERE id = ?', sent.id))!), 80)
  await ok('cancel_order', { orderId: sent.id }, ann)

  // Codes stay private, work once each, and lose to a better offer.
  await offer({ kind: 'bogof', percent: undefined })
  await offer({ percent: 30, code: 'eid30' })
  await fails('create_offer', { kind: 'percent', percent: 10, lastDay: '2027-02-28', orderLimit: 1, code: 'EID30' }, shop, /already/)
  assert.doesNotMatch(JSON.stringify(await seen(ann)), /EID30/)
  assert.ok((await ok('get_my_kitchen', {}, shop)).sellerOffers.some((o: any) => o.code === 'EID30' && o.ordersLeft === 10))
  await fails('place_order', { ...want(1, { code: 'NOPE' }), dueAt: '2027-02-05T18:00:00Z' }, ann, /does not work here/)
  const split = await ok('price_order', want(1, { items: [{ dishId, quantity: 1 }, { dishId, quantity: 1 }] }), ann)
  assert.equal(split.discountPence, 800)
  const two = await ok('price_order', want(2, { code: 'EID30' }), ann)
  assert.deepEqual([two.discountPence, two.discountLabel], [800, 'Buy one, get one free'])
  assert.match(two.codeNote, /Another offer/)
  const coded = await buy(ann, 1, { code: ' eid30 ' })
  assert.deepEqual([coded.discountPence, coded.discountLabel], [240, 'Code EID30: 30% off'])
  await finish(coded, ann)
  await fails('price_order', want(1, { code: 'EID30' }), ann, /already used/)
  assert.equal((await ok('price_order', want(1, { code: 'EID30' }), ben)).discountPence, 240)
  for (const o of (await ok('get_my_kitchen', {}, shop)).sellerOffers) await ok('end_offer', { offerId: o.id }, shop)

  // Stamps start when the card is turned on, and a full card is spent once, even by two orders at the same moment.
  clock = new Date(clock.getTime() + 60_000)
  await ok('set_stamp_card', { on: true, ordersNeeded: 2, percent: 10 }, shop)
  assert.deepEqual((await seen(ann)).stampCard, { needed: 2, percent: 10, stamps: 0 })
  assert.equal((await seen()).stampCard.stamps, null)
  await finish(await buy(ann), ann); await finish(await buy(ann, 2), ann)
  assert.equal((await seen(ann)).stampCard.stamps, 2)
  const both = await Promise.all([3, 4].map(n => buy(ann, n)))
  assert.equal(both.filter(o => o.discountLabel === 'Stamp card: 10% off').length, 1)
  assert.equal((await seen(ann)).stampCard.stamps, 0)
  await ok('cancel_order', { orderId: both.find(o => o.discountPence)!.id }, ann)
  assert.equal((await seen(ann)).stampCard.stamps, 2)
  await ok('set_stamp_card', { on: false }, shop)
  assert.equal((await seen(ann)).stampCard, null)

  const money = await ok('get_money', { month: '2027-02' }, shop)
  assert.equal(money.dishes[0].salesPence, money.salesPence) // pickups only, so dishes add up to what buyers paid
})

test('a seller who invites another gets 10 more free orders once, when the new kitchen completes its first order', async () => {
  await db.run("UPDATE kitchens SET status = 'live' WHERE id = ?", kitchenId)
  const code = (await ok('get_my_kitchen', {}, seller)).inviteCode
  const left = async () => (await ok('get_my_kitchen', {}, seller)).freeOrdersLeft as number
  const before = await left(), joiner = await account('invited')
  await fails('save_kitchen', { ...kitchen, inviteCode: 'NOTACODE' }, joiner, /not found/)
  const { id } = await ok('save_kitchen', { ...kitchen, name: 'Invited Kitchen', inviteCode: code.toLowerCase() }, joiner)
  await fails('save_kitchen', { ...kitchen, inviteCode: code }, joiner, /first create/)
  await db.run("UPDATE kitchens SET status = 'live', documentsExpire = '2099-01-01' WHERE id = ?", id)
  const cake = (await ok('save_dish', dish, joiner)).id
  const sell = async (who: string) => {
    const o = await ok('place_order', { kitchenId: id, items: [{ dishId: cake, quantity: 1 }], fulfilment: 'pickup', dueAt: '2027-02-05T18:00:00Z' }, who)
    await pay(o); await ok('respond_to_order', { orderId: o.id, accept: true }, joiner)
    for (const status of ['cooking', 'ready']) await ok('update_order_status', { orderId: o.id, status }, joiner)
    await ok('update_order_status', { orderId: o.id, status: 'completed', pin: (await ok('get_order', { orderId: o.id }, who)).pin }, joiner)
  }
  // Neither seller can earn it by ordering the food themselves.
  await sell(joiner); await sell(seller)
  assert.equal(await left(), before)
  await sell(buyer); await sell(buyer)
  assert.equal(await left(), before + 10)
})
