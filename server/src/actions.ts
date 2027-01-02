import { randomUUID, randomBytes, randomInt } from 'node:crypto'
import * as z from 'zod/v4'
import type { Bill, Draft, RecipeDraft } from './ai.ts'
import type { FoodBusiness } from './checks.ts'
import type { Db, Row } from './db.ts'
import type { Push } from './push.ts'
import type { Payments } from './stripe.ts'
import { cleanJpeg, removePhoto, savePhoto } from './photo.ts'
import { isLow, stockRows, useStock } from './stock.ts'
import { bestDiscount, foodPence, inviteCode, inviterFor, offerLabel, publicOffers, rewardInviter, runningOffers, stampCard } from './discounts.ts'

// Every feature is one action here. The app API, the MCP tools, the CLI and openapi.json are all generated from this list.

export type Scope = 'order' | 'kitchen' | 'admin'
export type User = { id: string; name: string; scopes: Scope[] }
export type Context = {
  db: Db
  user?: User
  baseUrl: string
  now: () => Date
  findPostcode: (postcode: string) => Promise<{ lat: number; lng: number }>
  writeDraft: (from: { photo?: Buffer; notes?: string }) => Promise<Draft>
  writeRecipe: (from: { name: string; description: string; ingredients: string; portions: number; stock: string[] }) => Promise<RecipeDraft>
  readBill: (from: { photo: Buffer; stock: string[] }) => Promise<Bill>
  /** Food businesses with a similar name in one postcode area, from the public hygiene list. */
  findFoodBusinesses: (name: string, area: string) => Promise<FoodBusiness[]>
  /** Missing means test mode: orders are confirmed without taking money. */
  payments?: Payments
  /** Pretend orders only: kitchens open without documents. */
  trial?: boolean
  /** Missing means alerts appear only inside the app. */
  push?: Push
  /** Throws until the person has confirmed their email. Missing means no check. */
  requireEmail?: () => Promise<void>
}
export class ActionError extends Error {
  status: number
  constructor(message: string, status = 400) { super(message); this.status = status }
}

type Signed = Context & { user: User }
export type Action = {
  name: string
  description: string
  scope?: Scope
  readOnly: boolean
  input: z.ZodObject
  run: (input: any, context: Context) => unknown
}

export const actions: Action[] = []

export function action<S extends z.ZodRawShape>(
  name: string, scope: Scope, readOnly: boolean, description: string, shape: S,
  run: (input: z.output<z.ZodObject<S>>, context: Signed) => unknown,
) {
  actions.push({ name, scope, readOnly, description, input: z.strictObject(shape), run: run as Action['run'] })
}
export function publicAction<S extends z.ZodRawShape>(
  name: string, description: string, shape: S,
  run: (input: z.output<z.ZodObject<S>>, context: Context) => unknown,
) {
  actions.push({ name, readOnly: true, description, input: z.strictObject(shape), run: run as Action['run'] })
}

export const allergenNames = [
  'celery', 'gluten', 'crustaceans', 'eggs', 'fish', 'lupin', 'milk',
  'molluscs', 'mustard', 'nuts', 'peanuts', 'sesame', 'soya', 'sulphites',
] as const
const allergenAnswer = z.enum(['contains', 'may_contain', 'does_not_contain'])
const allergens = z.strictObject(
  Object.fromEntries(allergenNames.map(name => [name, allergenAnswer])) as Record<(typeof allergenNames)[number], typeof allergenAnswer>,
)

export const categories = {
  meals: 'Meals', bakery: 'Bakery', cakes: 'Cakes and pastries', chaat: 'Chaat and snacks', party: 'Party orders',
} as const
type Category = keyof typeof categories
const category = z.enum(Object.keys(categories) as Category[])
const paymentNames = { online: 'online', card: 'card in person', cash: 'cash' } as const
type PayWith = keyof typeof paymentNames
const payWith = z.enum(Object.keys(paymentNames) as PayWith[])
/** Our share of the food price after any discount. The delivery fee is the seller's. */
const commissionRate = 0.1
/** At this much owed commission, a kitchen can only take online payments. */
const owedLimitPence = 5000
/** What a buyer can use now. */
export const accepted = (c: Context, k: Row) => (JSON.parse(k.accepts) as PayWith[]).filter(way => way === 'online' ? !c.payments || k.stripeReady
  : k.owedPence < owedLimitPence && !k.overdue && (!c.payments || k.cardId))
export const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`

export const diets = ['vegetarian', 'vegan', 'halal'] as const
export const photo = z.string().max(2_000_000).describe('A JPEG photo as base64, up to 1.5 MB. Location and other hidden details are removed. Leave out to keep the current photo.')

export const id = z.string().min(1).max(64)
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour time, for example 17:30')
export const text = (max: number) => z.string().trim().min(1).max(max)
export const voucherCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/, 'Codes have 3 to 20 letters and numbers.')
export const orderedItems = z.array(z.strictObject({ dishId: id, quantity: z.int().min(1).max(100) })).min(1).max(30)

export async function runAction(name: string, input: unknown, context: Context) {
  const found = actions.find(a => a.name === name)
  if (!found) throw new ActionError(`Unknown action: ${name}`, 404)
  if (found.scope && !context.user) throw new ActionError('Sign in first.', 401)
  if (found.scope && !context.user!.scopes.includes(found.scope)) {
    throw new ActionError(`This sign-in does not allow "${found.scope}" actions.`, 403)
  }
  const parsed = found.input.safeParse(input ?? {})
  if (!parsed.success) throw new ActionError(z.prettifyError(parsed.error))
  // Before the first order or kitchen, so a made-up address cannot hold food or open a kitchen.
  if (name === 'place_order' || name === 'save_kitchen') await context.requireEmail?.()
  return found.run(parsed.data, context)
}

export async function insert(db: Db, table: string, row: Row) {
  const keys = Object.keys(row)
  await db.run(`INSERT INTO ${table} (${keys}) VALUES (${keys.map(() => '?')})`, ...Object.values(row))
}
export async function update(db: Db, table: string, rowId: string, row: Row) {
  await db.run(`UPDATE ${table} SET ${Object.keys(row).map(k => `${k} = ?`)} WHERE id = ?`, ...Object.values(row), rowId)
}
/** Name the inner context `c` too, so nothing inside can reach the database outside the transaction. */
export const atomically = <C extends Context, T>(c: C, work: (c: C) => Promise<T>) => c.db.atomically(db => work({ ...c, db }))
/** Holds a row until the transaction ends, so two requests or servers cannot act on it at once. */
export const hold = 'FOR NO KEY UPDATE'

export const notify = (c: Context, userId: string, title: string, body: string, link: { orderId?: string; kitchenId?: string }) =>
  insert(c.db, 'notifications', {
    id: randomUUID(), userId, title, body,
    orderId: link.orderId ?? null, kitchenId: link.kitchenId ?? null, createdAt: c.now().getTime(),
  })

export const ratingLabel = (rating: string) => ({
  Pass: 'Pass', PassandEatSafe: 'Pass and Eat Safe', AwaitingInspection: 'awaiting inspection', AwaitingPublication: 'awaiting publication', ImprovementRequired: 'Improvement Required', Exempt: 'exempt',
})[rating] ?? `${rating} out of 5`


export async function notifyStaff(c: Context, k: Row, notes: string[]) {
  for (const { id } of await c.db.all('SELECT id FROM users WHERE isAdmin = 1')) await notify(c, id, `Check ${k.name}`, notes.join(' '), { kitchenId: k.id })
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

// Sellers cook in private homes, so buyers get a point rounded to about 1 km. Distances use it too, or the home could be triangulated.
const approximate = (k: Row) => ({ lat: Math.round(k.lat * 100) / 100, lng: Math.round(k.lng * 100) / 100 })

export function londonTime(date: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(p => [p.type, p.value]))
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday),
    time: `${parts.hour}:${parts.minute}`,
  }
}

// PHOTOS_URL is the CDN in front of the photo store. Without it this server passes photos on.
const photoUrls = (c: Context, photoId: string | null) => {
  const url = photoId && `${process.env.PHOTOS_URL ?? `${c.baseUrl}/photos`}/${photoId}`
  return { photoUrl: url || null, smallPhotoUrl: url ? `${url}-small` : null }
}
/** Stores the new photo, saves the change, then removes whichever photo is no longer used. */
async function withPhoto<T>(photo: string | undefined, save: (photoId?: string) => Promise<{ result: T; replaced?: string | null }>) {
  const photoId = photo ? await savePhoto(photo) : undefined
  let unused: string | undefined = photoId
  try {
    const { result, replaced } = await save(photoId)
    unused = photoId ? replaced ?? undefined : undefined
    return result
  } finally { if (unused) await removePhoto(unused).catch(error => console.error(`Photo ${unused} was not removed:`, error)) }
}
const visibleDish = (c: Context) => `d.active = 1 AND (d.availableFromDay IS NULL OR d.availableFromDay <= '${londonTime(c.now()).day}')`
const dishView = (c: Context) => (d: Row) => ({
  id: d.id, name: d.name, ...photoUrls(c, d.photoId), category: d.category as Category, diets: JSON.parse(d.diets) as string[], description: d.description, pricePence: d.pricePence, ingredients: d.ingredients,
  allergens: JSON.parse(d.allergens), allergenDetail: d.allergenDetail, portionsPerDay: d.portionsPerDay, active: !!d.active && (!d.availableFromDay || d.availableFromDay <= londonTime(c.now()).day),
  availableFromDay: d.availableFromDay > londonTime(c.now()).day ? d.availableFromDay : null,
  soldOutToday: d.availableFromDay === new Date(Date.parse(londonTime(c.now()).day) + day).toISOString().slice(0, 10),
  // Set only on food that is ready to collect today.
  bag: d.bagUntil ? { from: new Date(d.bagFrom).toISOString(), until: new Date(d.bagUntil).toISOString(), usualPence: d.usualPence as number, left: Math.max(0, d.portionsPerDay - (d.sold ?? 0)) } : null,
})
/** SQL for a dish `d`: how many of a bag are taken, and whether the dish can be ordered. Regular dishes have no end time. */
const bagSql = (c: Context) => {
  const now = c.now().getTime()
  const sold = `(SELECT COALESCE(SUM((i->>'quantity')::int), 0)::int FROM orders o CROSS JOIN LATERAL jsonb_array_elements(o.items::jsonb) i
    WHERE d.bagUntil IS NOT NULL AND o.kitchenId = d.kitchenId AND o.dueDay = '${londonTime(c.now()).day}' AND i->>'dishId' = d.id
    AND o.status NOT IN ('rejected', 'cancelled') AND (o.status != 'awaiting_payment' OR o.payBy > ${now}))`
  return { sold, ready: `(d.bagUntil > ${now} AND d.portionsPerDay > ${sold})`, open: `(d.bagUntil IS NULL OR d.bagUntil > ${now})` }
}

// A kitchen with what its card shows. The first value is the viewer's id, or null.
const kitchenRows = `SELECT k.*, r.rating, r.reviewCount, EXISTS (SELECT 1 FROM follows WHERE userId = ? AND kitchenId = k.id) following
  FROM kitchens k CROSS JOIN LATERAL (SELECT AVG(rating)::float8 rating, COUNT(*) reviewCount FROM reviews WHERE kitchenId = k.id) r`

function kitchenView(c: Context, k: Row, from?: { lat: number; lng: number }) {
  const area = approximate(k)
  return {
    id: k.id, name: k.name, ...photoUrls(c, k.photoId), about: k.about, cuisine: k.cuisine,
    area: k.postcode.split(' ')[0], approximateLocation: area,
    distanceKm: from ? Math.round(distanceKm(from, area) * 10) / 10 : null,
    pausedUntilDay: k.pausedUntil > c.now().getTime() ? londonTime(new Date(k.pausedUntil)).day : null,
    openDays: JSON.parse(k.openDays), openFrom: k.openFrom, openTo: k.openTo, noticeHours: k.noticeHours,
    offersDelivery: !!k.offersDelivery, deliveryRadiusKm: k.deliveryRadiusKm,
    deliveryFeePence: k.deliveryFeePence, minimumOrderPence: k.minimumOrderPence,
    accepts: accepted(c, k), payInPersonUpToPence: k.payInPersonUpToPence, paused: k.pausedUntil > c.now().getTime(),
    documentsProvided: !!k.registrationRef, hygieneRating: k.foodRating ? ratingLabel(k.foodRating) : null, rating: k.rating as number | null, reviewCount: k.reviewCount as number, following: k.following as boolean,
  }
}

const orderRows = `SELECT o.*, k.name kitchenName, k.photoId kitchenPhotoId, k.address, k.postcode, k.lat, k.lng, u.name buyerName,
  EXISTS (SELECT 1 FROM reviews WHERE orderId = o.id) reviewed
  FROM orders o JOIN kitchens k ON k.id = o.kitchenId JOIN users u ON u.id = o.buyerId`

/** When ready-now food can first be collected. Null for food ordered ahead. */
const collectFrom = (o: Row): string | null => JSON.parse(o.items)[0].collectFrom ?? null

function orderView(c: Context, o: Row, viewer: 'buyer' | 'seller') {
  const underway = ['accepted', 'cooking', 'ready', 'out_for_delivery'].includes(o.status)
  return {
    id: o.id, kitchenId: o.kitchenId, kitchenName: o.kitchenName, kitchenPhotoUrl: photoUrls(c, o.kitchenPhotoId).smallPhotoUrl, status: o.status, payment: o.payment, payWith: o.payWith as PayWith,
    pin: viewer === 'buyer' && underway ? o.pin as string : null, commissionPence: viewer === 'seller' ? o.commissionPence as number | null : null,
    fulfilment: o.fulfilment, dueAt: o.dueAt, collectFrom: collectFrom(o), items: JSON.parse(o.items),
    subtotalPence: o.subtotalPence, deliveryFeePence: o.deliveryFeePence, discountPence: o.discountPence, discountLabel: o.discountLabel as string | null, totalPence: o.totalPence,
    note: o.note, allergyNote: o.allergyNote, reason: o.reason,
    paymentUrl: viewer === 'buyer' && o.status === 'awaiting_payment' ? `${c.baseUrl}/pay/${o.payToken}` : null,
    pickup: viewer === 'buyer' && underway && o.fulfilment === 'pickup'
      ? { address: `${o.address}, ${o.postcode}`, lat: o.lat, lng: o.lng } : null,
    courier: o.status === 'out_for_delivery' && o.courierAt
      ? { lat: o.courierLat, lng: o.courierLng, updatedAt: o.courierAt } : null,
    buyerName: viewer === 'seller' ? o.buyerName : null,
    deliveryAddress: o.deliveryAddress,
    reviewed: o.reviewed as boolean, answerBy: o.status === 'placed' && o.answerBy ? new Date(o.answerBy).toISOString() : null,
  }
}

// Pass `hold` when the caller goes on to change what it read.
async function buyerOrder(c: Signed, orderId: string, lock?: typeof hold) {
  const order = await c.db.get(`${orderRows} WHERE o.id = ? AND o.buyerId = ? ${lock ? `${lock} OF o` : ''}`, orderId, c.user.id)
  if (!order) throw new ActionError('Order not found.', 404)
  return order
}
export async function myKitchen(c: Signed, lock?: typeof hold) {
  const kitchen = await c.db.get(`SELECT * FROM kitchens WHERE ownerId = ? ${lock ?? ''}`, c.user.id)
  if (!kitchen) throw new ActionError('You have no kitchen yet. Create one with save_kitchen.', 404)
  return kitchen
}
async function kitchenOrder(c: Signed, orderId: string, lock?: typeof hold) {
  const order = await c.db.get(`${orderRows} WHERE o.id = ? AND k.ownerId = ? AND o.status != 'awaiting_payment' ${lock ? `${lock} OF o` : ''}`, orderId, c.user.id)
  if (!order) throw new ActionError('Order not found.', 404)
  return order
}
export async function liveKitchen(c: Context, kitchenId: string, lock?: typeof hold) {
  const kitchen = await c.db.get(`${kitchenRows} WHERE k.id = ? AND k.status = 'live' AND k.documentsExpire >= ? ${lock ? `${lock} OF k` : ''}`,
    c.user?.id ?? null, kitchenId, londonTime(c.now()).day)
  if (!kitchen) throw new ActionError('Kitchen not found or not taking orders.', 404)
  return kitchen
}

const pageSize = 20

publicAction('search_kitchens',
  'Find home kitchens near a UK postcode or a latitude/longitude, nearest first: meals, bakery, cakes, chaat and party orders, with vegan, vegetarian and halal filters. Returns matching dishes with allergens and prices in pence. Locations are approximate because sellers cook at home.',
  {
    postcode: z.string().max(10).optional(), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(),
    query: z.string().max(100).optional().describe('Words to find in the dish, cuisine or kitchen, for example "halal biryani"'),
    category: category.optional().describe(Object.entries(categories).map(([key, label]) => `${key} = ${label}`).join(', ')),
    diets: z.array(z.enum(diets)).default([]).describe('Only dishes the seller labels with all of these'),
    radiusKm: z.number().positive().max(50).default(8),
    day: z.iso.date().optional().describe('UK date, today to 90 days ahead. Check final availability at checkout.'),
    deliveryOnly: z.boolean().default(false),
    favourites: z.boolean().default(false).describe('Only kitchens the signed-in user follows. Use a larger radiusKm to find them all.'),
    readyNow: z.boolean().default(false).describe('Only food that can be collected today without ordering ahead, such as surprise bags'),
    avoidAllergens: z.array(z.enum(allergenNames)).default([]).describe('Hide dishes the seller marked as containing or possibly containing these'),
    offset: z.int().min(0).max(1000).default(0).describe(`Results come ${pageSize} at a time. Send nextOffset from the last answer to get more.`),
  },
  async (input, c) => {
    const today = londonTime(c.now()).day
    if (input.readyNow && input.deliveryOnly) throw new ActionError('Ready now is for pickup only. Turn off delivery to see it.')
    if (input.day && (input.day < today || input.day > londonTime(new Date(c.now().getTime() + 90 * day)).day)) {
      throw new ActionError('Choose today or a date within 90 days.')
    }
    if (input.readyNow && input.day && input.day !== today) return { kitchens: [], nextOffset: null, allergenWarning: 'Ready now is for pickup today.' }
    const from = input.postcode ? await c.findPostcode(input.postcode)
      : input.lat !== undefined && input.lng !== undefined ? { lat: input.lat, lng: input.lng } : undefined
    if (!from) throw new ActionError('Give a postcode, or both lat and lng.')
    const viewer = c.user?.id ?? null
    if (input.favourites && !viewer) throw new ActionError('Sign in to see your favourites.', 401)
    // Every distance comes from the rounded point, never the real address. The box finds candidates quickly and allows for the rounding.
    // floor(x + 0.5) matches Math.round in approximate(); Postgres round() treats halves differently.
    const north = input.radiusKm / 110 + 0.01, east = north / Math.cos(Math.min(85, Math.abs(from.lat)) * Math.PI / 180)
    const near = `SELECT q.*, 12742 * asin(sqrt(least(1, sin(radians(q.aLat - q.fromLat) / 2) ^ 2
      + cos(radians(q.fromLat)) * cos(radians(q.aLat)) * sin(radians(q.aLng - q.fromLng) / 2) ^ 2))) distance
      FROM (SELECT id, name, cuisine, offersDelivery, deliveryRadiusKm, openDays, openTo, openFrom, noticeHours, pausedUntil, floor(lat * 100 + 0.5) / 100 aLat, floor(lng * 100 + 0.5) / 100 aLng, ?::float8 fromLat, ?::float8 fromLng
        FROM kitchens WHERE status = 'live' AND documentsExpire >= ? AND point(lng, lat) <@ box(point(?, ?), point(?, ?))) q`
    const nearValues = [from.lat, from.lng, londonTime(c.now()).day, from.lng - east, from.lat - north, from.lng + east, from.lat + north]
    const bags = bagSql(c)
    // For a chosen day, only include ordinary dishes if an opening slot remains after notice.
    const regular = input.day ? `(d.bagUntil IS NULL AND n.pausedUntil <= ? AND n.openDays::jsonb @> ?::jsonb
      AND ((?::date + n.openTo::time) AT TIME ZONE 'Europe/London') >= to_timestamp(?::float8 / 1000) + n.noticeHours * interval '1 hour'
      AND ((?::date + n.openFrom::time) AT TIME ZONE 'Europe/London') <= to_timestamp(?::float8 / 1000) + interval '2160 hours')` : 'd.bagUntil IS NULL'
    const includeBags = !input.deliveryOnly && (!input.day || input.day === today)
    const availability = input.readyNow ? bags.ready : includeBags ? `(${regular} OR ${bags.ready})` : regular
    const matches = `${visibleDish(c)} AND ${availability} AND (?::text IS NULL OR d.category = ?) AND d.diets::jsonb @> ?::jsonb AND d.allergens::jsonb @> ?::jsonb
      AND NOT EXISTS (SELECT 1 FROM unnest(?::text[]) word
        WHERE strpos(lower(concat_ws(' ', n.name, n.cuisine, d.name, d.description, ?::jsonb ->> d.category, d.diets)), word) = 0)`
    const matchValues = [
      ...(input.day && !input.readyNow ? [c.now().getTime(), JSON.stringify([new Date(input.day).getUTCDay()]), input.day, c.now().getTime(), input.day, c.now().getTime()] : []),
      input.category ?? null, input.category ?? null, JSON.stringify(input.diets),
      JSON.stringify(Object.fromEntries(input.avoidAllergens.map(a => [a, 'does_not_contain']))),
      input.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [], JSON.stringify(categories),
    ]
    const found = await c.db.all(`WITH n AS (${near}) SELECT n.id FROM n
      WHERE n.distance <= ? AND (NOT ? OR (n.offersDelivery = 1 AND n.distance <= n.deliveryRadiusKm))
        AND (NOT ? OR EXISTS (SELECT 1 FROM follows f WHERE f.kitchenId = n.id AND f.userId = ?))
        AND EXISTS (SELECT 1 FROM dishes d WHERE d.kitchenId = n.id AND ${matches})
      ORDER BY n.distance, n.id LIMIT ? OFFSET ?`,
      ...nearValues, input.radiusKm, input.deliveryOnly, input.favourites, viewer, ...matchValues, pageSize + 1, input.offset)
    const ids = found.slice(0, pageSize).map(k => k.id as string)
    const [kitchens, dishes, offers] = await Promise.all([
      c.db.all(`${kitchenRows} WHERE k.id = ANY(?)`, viewer, ids),
      c.db.all(`SELECT d.*, ${bags.sold} sold FROM dishes d JOIN kitchens n ON n.id = d.kitchenId WHERE n.id = ANY(?) AND ${matches} ORDER BY d.seq`, ids, ...matchValues),
      publicOffers(c, ids),
    ])
    return {
      kitchens: ids.flatMap(id => {
        const k = kitchens.find(k => k.id === id)
        return k ? { ...kitchenView(c, k, from), offers: offers(id), dishes: dishes.filter(d => d.kitchenId === id).map(dishView(c)) } : []
      }),
      nextOffset: found.length > pageSize ? input.offset + pageSize : null,
      allergenWarning: 'Allergen answers come from the seller. Home kitchens carry a cross-contamination risk.',
    }
  })

publicAction('get_kitchen', 'Get one kitchen with its full menu, allergens, opening days (0 = Sunday), notice period and recent reviews.',
  { kitchenId: id },
  async (input, c) => {
    const k = await liveKitchen(c, input.kitchenId)
    return {
      ...kitchenView(c, k), offers: (await publicOffers(c, [k.id]))(k.id), stampCard: await stampCard(c, k, c.user?.id),
      dishes: (await c.db.all(`SELECT d.*, ${bagSql(c).sold} sold FROM dishes d WHERE d.kitchenId = ? AND ${visibleDish(c)} AND ${bagSql(c).open} ORDER BY d.bagUntil IS NULL, d.seq`, k.id)).map(dishView(c)),
      reviews: await c.db.all('SELECT rating, comment FROM reviews WHERE kitchenId = ? ORDER BY seq DESC LIMIT 20', k.id),
    }
  })

type BasketRequest = {
  items: z.infer<typeof orderedItems>
  fulfilment: 'pickup' | 'delivery'
  dueAt?: string
  code?: string
  allergyNote?: string
  allergyConsent?: boolean
}

/** Both a quote and an order use the current menu. An order calls this after locking the kitchen. */
export async function basketFor(c: Context, k: Row, input: BasketRequest) {
  const wanted = new Map<string, number>()
  for (const item of input.items) wanted.set(item.dishId, (wanted.get(item.dishId) ?? 0) + item.quantity)
  const menu = await c.db.all(`SELECT d.* FROM dishes d WHERE d.id = ANY(?) AND d.kitchenId = ? AND ${visibleDish(c)}`, [...wanted.keys()], k.id)
  if (menu.length !== wanted.size) throw new ActionError('A dish is no longer on the menu.')
  const bags = menu.filter(d => d.bagUntil != null)
  if (bags.length) {
    if (bags.length !== menu.length) throw new ActionError('Order food that is ready now on its own. Other dishes need a separate order.')
    if (input.fulfilment !== 'pickup') throw new ActionError('Food that is ready now is for pickup only.')
    if (input.allergyNote) throw new ActionError("This food is already made, so the cook can't change it for an allergy. Check its allergens, and don't order it if you are unsure.")
  } else if (k.pausedUntil > c.now().getTime()) {
    throw new ActionError(`${k.name} is busy. Try again on ${londonTime(new Date(k.pausedUntil)).day}.`)
  }
  if (input.allergyNote && !input.allergyConsent) throw new ActionError('Please confirm we may store your allergy note and share it with this kitchen.')
  if (input.fulfilment === 'delivery' && !k.offersDelivery) throw new ActionError(`${k.name} is pickup only.`)
  const collect = bags.length ? { from: Math.max(...bags.map(b => b.bagFrom)), until: Math.min(...bags.map(b => b.bagUntil)) } : null
  const now = c.now().getTime()
  if (collect && collect.until <= Math.max(now, collect.from)) throw new ActionError('That food can no longer be collected.')
  const due = collect ? new Date(collect.until) : input.dueAt ? new Date(input.dueAt) : null
  const local = due && londonTime(due)
  if (due && local && !collect) {
    if (due.getTime() < now + k.noticeHours * 3600_000) throw new ActionError(`${k.name} needs ${k.noticeHours} hours' notice.`)
    if (due.getTime() > now + 90 * 86400_000) throw new ActionError('Orders open 90 days ahead.')
    if (!JSON.parse(k.openDays).includes(local.weekday) || local.time < k.openFrom || local.time > k.openTo) {
      throw new ActionError(`${k.name} is not open then. Choose another day or a time between ${k.openFrom} and ${k.openTo} (UK time).`)
    }
  }
  // Combine repeated dish lines before checking portions or calculating multi-buy offers.
  const items = [...wanted].map(([dishId, quantity]) => {
    const d = menu.find(d => d.id === dishId)!
    return { dishId, name: d.name, quantity, pricePence: d.pricePence, ingredients: d.ingredients, allergens: JSON.parse(d.allergens), allergenDetail: d.allergenDetail, diets: JSON.parse(d.diets), ...(collect && { collectFrom: new Date(collect.from).toISOString() }) }
  })
  // Check reservations only after identifying retries. An existing unpaid order holds its own portions.
  async function price() {
    const reserved = local ? (await c.db.all(
      `SELECT items FROM orders WHERE kitchenId = ? AND dueDay = ? AND status NOT IN ('rejected', 'cancelled')
       AND (status != 'awaiting_payment' OR payBy > ?)`, k.id, local.day, now,
    )).flatMap(o => JSON.parse(o.items) as Row[]) : []
    for (const { dishId, name, quantity } of items) {
      const left = menu.find(d => d.id === dishId)!.portionsPerDay - reserved.filter(r => r.dishId === dishId).reduce((sum, r) => sum + r.quantity, 0)
      if (quantity > left) throw new ActionError(collect ? `Only ${Math.max(0, left)} × ${name} left.` : `Only ${Math.max(0, left)} portions of ${name} left for that day.`)
    }
    const subtotalPence = items.reduce((sum, i) => sum + i.pricePence * i.quantity, 0)
    if (!collect && subtotalPence < k.minimumOrderPence) throw new ActionError(`Minimum order is ${pounds(k.minimumOrderPence)}.`)
    const deliveryFeePence = input.fulfilment === 'delivery' ? k.deliveryFeePence : 0
    const { codeNote, ...discount } = await bestDiscount(c, k, { items, subtotalPence, deliveryFeePence, readyNow: !!collect, code: input.code })
    return { subtotalPence, deliveryFeePence, discount, codeNote, totalPence: subtotalPence + deliveryFeePence - discount.discountPence }
  }
  return { items, collect, due, local, price }
}

function checkTotal(expected: number | undefined, total: number) {
  if (expected !== undefined && expected !== total) throw new ActionError('The price has changed. Check the new total before continuing.', 409)
}

action('place_order', 'order', false,
  'Reserve dishes for a date and time. Returns the order with a paymentUrl. The order only reaches the kitchen after the buyer opens paymentUrl and pays or confirms, so always give them that link. Confirm items, allergens, time and total with the buyer first. Orders not paid or confirmed lapse after 30 minutes. A dish with a "bag" is ready today: order bags on their own, for pickup, without an allergyNote. They are collected between bag.from and bag.until, whatever dueAt says, and cannot be cancelled.',
  {
    kitchenId: id,
    items: orderedItems,
    fulfilment: z.enum(['pickup', 'delivery']),
    expectedTotalPence: z.int().nonnegative().optional().describe('Total the buyer saw. If it changes, get a new quote and confirm again.'),
    payWith: payWith.default('online').describe('One of the kitchen\'s "accepts". Card and cash are paid to the seller at handover.'),
    dueAt: z.iso.datetime({ offset: true }).describe('Pickup or delivery time, ISO 8601 with offset'),
    deliveryAddress: text(300).optional(), deliveryPostcode: z.string().max(10).optional(),
    allergyConsent: z.boolean().optional().describe('Only true with explicit buyer consent to store and share this allergy note with the kitchen.'),
    allergyNote: text(500).optional().describe("The buyer's own allergies. The seller must confirm these to accept."),
    note: text(500).optional(),
    code: voucherCode.optional().describe('A voucher code from this kitchen. Check the price first with price_order. Other offers apply by themselves.'),
  },
  async (input, c) => {
    if (input.fulfilment === 'delivery' && (!input.deliveryAddress || !input.deliveryPostcode)) {
      throw new ActionError('Delivery needs deliveryAddress and deliveryPostcode.')
    }
    // Keep the external postcode lookup outside the kitchen lock.
    const to = input.fulfilment === 'delivery' ? await c.findPostcode(input.deliveryPostcode!) : null
    const address = to ? `${input.deliveryAddress}, ${input.deliveryPostcode!.toUpperCase()}` : null
    return atomically(c, async c => {
      const k = await liveKitchen(c, input.kitchenId, hold)
      const { items, collect, due, local, price } = await basketFor(c, k, input)
      if (!due || !local) throw new ActionError('Choose a pickup or delivery time.')
      if (to && distanceKm(approximate(k), to) > k.deliveryRadiusKm) throw new ActionError(`${k.name} does not deliver that far.`)
      // A double tap, or a retry after a lost connection, gets the order it already made. A changed price or allergen makes a new one.
      const again = await c.db.get(`SELECT id, totalPence FROM orders WHERE buyerId = ? AND kitchenId = ? AND status = 'awaiting_payment' AND payBy > ? AND items = ? AND dueAt = ? AND fulfilment = ? AND payWith = ?
        AND deliveryAddress IS NOT DISTINCT FROM ? AND note IS NOT DISTINCT FROM ? AND allergyNote IS NOT DISTINCT FROM ? AND voucherCode IS NOT DISTINCT FROM ?`,
      c.user.id, k.id, c.now().getTime(), JSON.stringify(items), due.toISOString(), input.fulfilment, input.payWith, address, input.note ?? null, input.allergyNote ?? null, input.code ?? null)
      if (again) {
        checkTotal(input.expectedTotalPence, again.totalPence)
        return orderView(c, await buyerOrder(c, again.id), 'buyer')
      }
      // A voucher can expire or the last portion can sell between the quote and the tap.
      // Ask clients with a displayed quote to refresh it before the buyer tries again.
      const { subtotalPence, deliveryFeePence, discount, totalPence } = await price().catch(error => {
        if (input.expectedTotalPence !== undefined && error instanceof ActionError && error.status === 400) {
          throw new ActionError(error.message, 409)
        }
        throw error
      })
      checkTotal(input.expectedTotalPence, totalPence)
      const ways = accepted(c, k).filter(way => way === 'online' || totalPence <= k.payInPersonUpToPence)
      if (!ways.includes(input.payWith)) {
        throw new ActionError(ways.length ? `For this order, ${k.name} takes: ${ways.map(way => paymentNames[way]).join(', ')}.` : `${k.name} can't take this order right now.`)
      }
      const order = {
        id: randomUUID(), buyerId: c.user.id, kitchenId: k.id, status: 'awaiting_payment', payment: 'unpaid',
        payToken: randomBytes(32).toString('base64url'), fulfilment: input.fulfilment, dueAt: due.toISOString(), dueDay: local.day,
        allergyConsentAt: input.allergyNote ? c.now().getTime() : null, deliveryAddress: address, note: input.note ?? null, allergyNote: input.allergyNote ?? null, items: JSON.stringify(items),
        subtotalPence, deliveryFeePence, ...discount, voucherCode: input.code ?? null, totalPence, payWith: input.payWith, pin: String(randomInt(10000)).padStart(4, '0'), createdAt: c.now().getTime(), payBy: Math.min(c.now().getTime() + 30 * 60_000, collect?.until ?? Infinity),
      }
      await insert(c.db, 'orders', order)
      return orderView(c, await buyerOrder(c, order.id), 'buyer')
    })
  })

/** Not an action: only the payment page may call this, so an assistant cannot mark its own order as paid. */
export const payOrder = (c: Context, payToken: string) => atomically(c, async c => {
  const order = await c.db.get(`SELECT * FROM orders WHERE payToken = ? ${hold}`, payToken)
  if (!order) throw new ActionError('Payment link not found.', 404)
  if (order.payment !== 'unpaid') return
  if (order.status !== 'awaiting_payment' || order.payBy <= c.now().getTime()) {
    throw new ActionError('This payment link has expired. Place the order again.', 410)
  }
  if (order.payWith === 'online' && c.payments) throw new ActionError('Pay for this order first.')
  await orderPlaced(c, order, (await liveKitchen(c, order.kitchenId)).ownerId)
})
const hour = 3600_000
export const day = 24 * hour
/** Same-day orders get 2 hours, later days and big orders 6. Nothing runs out between 22:00 and 10:00, and the buyer always keeps half the time to eat elsewhere. */
export function answerTime(placed: Date, order: Row) {
  const portions = (JSON.parse(order.items) as Row[]).reduce((sum, i) => sum + i.quantity, 0)
  let by = placed.getTime() + (order.dueDay !== londonTime(placed).day || portions >= 20 ? 6 : 2) * hour
  const [h, m] = londonTime(new Date(by)).time.split(':').map(Number)
  if (h < 10 || h >= 22) by += ((h >= 22 ? 34 : 10) - h) * hour - m * 60_000
  return Math.min(by, (placed.getTime() + new Date(order.dueAt).getTime()) / 2)
}
const shortTime = (at: number) => new Date(at).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit' })

export async function orderPlaced(c: Context, order: Row, ownerId: string) {
  const payment = order.payWith === 'online' ? 'paid' : 'due'
  if (collectFrom(order)) {
    // The seller already said this food is ready, so there is nothing to accept.
    await update(c.db, 'orders', order.id, { status: 'ready', payment })
    await notify(c, ownerId, 'Ready-now food sold', `${pounds(order.totalPence)}${payment === 'paid' ? '' : `, ${paymentNames[order.payWith as PayWith]}`}. The buyer collects by ${shortTime(new Date(order.dueAt).getTime())}.`, { orderId: order.id })
    return
  }
  const answerBy = Math.floor(answerTime(c.now(), order))
  await update(c.db, 'orders', order.id, { answerBy, status: 'placed', payment })
  await notify(c, ownerId, 'New order', `${pounds(order.totalPence)}${order.payWith === 'online' ? '' : `, ${paymentNames[order.payWith as PayWith]},`} for ${shortDay(order)}. Accept or decline it by ${shortTime(answerBy)}, or it is cancelled.`, { orderId: order.id })
}
export async function orderForPayment(c: Context, payToken: string) {
  const order = await c.db.get(`${orderRows} WHERE o.payToken = ?`, payToken)
  if (!order) throw new ActionError('Payment link not found.', 404)
  return orderView(c, order, 'buyer')
}

const shortDay = (order: Row) => new Date(order.dueAt).toLocaleDateString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short' })

/** What happens to the money when an order ends without the food. */
const undone = (c: Context, order: Row) => ({
  payment: { paid: 'refunded', due: 'not_taken' }[order.payment as string] ?? order.payment,
  ...(order.paymentId && { refundAt: c.now().getTime() }),
})

/** Runs every minute on every server. */
export async function cancelUnanswered(c: Context) {
  for (const { id } of await c.db.all("SELECT id FROM orders WHERE status = 'placed' AND answerBy <= ? LIMIT 100", c.now().getTime())) await atomically(c, async c => {
    const order = await c.db.get(`${orderRows} WHERE o.id = ? AND o.status = 'placed' ${hold} OF o`, id)
    if (!order) return // The kitchen answered, or another server got here first.
    await update(c.db, 'orders', id, { status: 'rejected', ...undone(c, order), reason: 'The kitchen did not answer in time.' })
    await notify(c, order.buyerId, 'Order cancelled', `${order.kitchenName} did not answer in time.${order.payment === 'paid' ? ' You will be refunded.' : ''}`, { orderId: id })
    const { ownerId } = (await c.db.get('SELECT ownerId FROM kitchens WHERE id = ?', order.kitchenId))!
    await notify(c, ownerId, 'You missed an order', `The order for ${shortDay(order)} was cancelled because it was not answered in time.`, { orderId: id })
  }).catch(error => console.error(`Unanswered order ${id} was not cancelled:`, error))
}

action('list_my_orders', 'order', true, "List the signed-in buyer's orders, newest first, with live status.", {},
  async (_, c) => ({ orders: (await c.db.all(`${orderRows} WHERE o.buyerId = ? ORDER BY o.createdAt DESC LIMIT 100`, c.user.id)).map(o => orderView(c, o, 'buyer')) }))

action('get_order', 'order', true, 'Track one order: status, pickup address once accepted, and live delivery position while it is on the way.',
  { orderId: id }, async (input, c) => orderView(c, await buyerOrder(c, input.orderId), 'buyer'))

action('cancel_order', 'order', false, 'Cancel an order before the kitchen accepts it. A paid order is refunded.',
  { orderId: id }, (input, c) => atomically(c, async c => {
    const order = await buyerOrder(c, input.orderId, hold)
    if (!['awaiting_payment', 'placed'].includes(order.status)) throw new ActionError('The kitchen has already accepted this order, so it cannot be cancelled here.')
    await update(c.db, 'orders', order.id, { status: 'cancelled', ...undone(c, order) })
    if (order.status === 'placed') {
      await notify(c, (await c.db.get('SELECT ownerId FROM kitchens WHERE id = ?', order.kitchenId))!.ownerId, 'Order cancelled', `The order for ${shortDay(order)} was cancelled.`, { orderId: order.id })
    }
    return orderView(c, await buyerOrder(c, order.id), 'buyer')
  }))

action('follow_kitchen', 'order', false, 'Follow or unfollow a kitchen. Followers get its last-call alerts.',
  { kitchenId: id, follow: z.boolean() }, async (input, c) => {
    if (input.follow) await c.db.run('INSERT INTO follows VALUES (?, ?) ON CONFLICT DO NOTHING', c.user.id, (await liveKitchen(c, input.kitchenId)).id)
    else await c.db.run('DELETE FROM follows WHERE userId = ? AND kitchenId = ?', c.user.id, input.kitchenId)
    return { following: input.follow }
  })

action('list_notifications', 'order', true, 'List order updates and last-call alerts, newest first.', {},
  async (_, c) => ({ notifications: await c.db.all('SELECT id, title, body, orderId, kitchenId, createdAt FROM notifications WHERE userId = ? ORDER BY createdAt DESC, seq DESC LIMIT 50', c.user.id) }))

type Update = {
  id: string; state: 'todo' | 'doing' | 'done' | 'stopped' | 'news'; title: string; label: string
  /** Where a tap leads. */
  opens: 'order' | 'kitchenOrder' | 'kitchen' | null
  orderId: string | null; dueAt: string | null; amountPence: number | null; payWith: PayWith | null; at: number
}
const orderStates: Record<string, [Update['state'], string]> = {
  accepted: ['doing', 'Accepted'], cooking: ['doing', 'Cooking'], ready: ['doing', 'Ready'], out_for_delivery: ['doing', 'On its way'],
  completed: ['done', 'Completed'], rejected: ['stopped', 'Declined'], cancelled: ['stopped', 'Cancelled'],
}

action('get_updates', 'order', true, "What needs the signed-in person's attention (todo), what is under way (doing), and what is finished, using each order's current status.", {},
  async (_, c) => {
    const now = c.now().getTime(), sells = c.user.scopes.includes('kitchen')
    const k = sells ? await c.db.get('SELECT * FROM kitchens WHERE ownerId = ?', c.user.id) : undefined
    const updates: Update[] = []
    const task = (key: string, title: string, label: string, state: Update['state'] = 'todo') =>
      updates.push({ id: key, state, title, label, opens: 'kitchen', orderId: null, dueAt: null, amountPence: null, payWith: null, at: now })
    if (k) {
      const ways = JSON.parse(k.accepts) as PayWith[]
      const { dishes, noPhoto } = (await c.db.get('SELECT COUNT(*) dishes, COUNT(*) FILTER (WHERE photoId IS NULL) noPhoto FROM dishes WHERE kitchenId = ? AND active = 1 AND bagUntil IS NULL', k.id))!
      if (k.status === 'suspended') task('status', 'Kitchen suspended', 'Paused', 'stopped')
      if (k.status === 'pending') task('status', k.reportHold ? 'Kitchen paused' : 'Documents', 'Being checked', 'doing')
      if (k.status === 'draft') task('status', 'Documents', 'Send')
      if (k.status === 'live' && k.documentsExpire <= londonTime(new Date(now + 30 * day)).day) task('status', 'Documents', k.documentsExpire < londonTime(c.now()).day ? 'Expired' : 'Renew')
      if (k.overdue) task('overdue', `${pounds(k.owedPence)} commission`, 'Pay')
      if (c.payments && ways.includes('online') && !k.stripeReady) task('bank', 'Bank account', 'Connect')
      if (c.payments && ways.some(way => way !== 'online') && !k.cardId) task('card', 'Card for commission', 'Save')
      if (!dishes) task('dishes', 'Your first dish', 'Add')
      if (noPhoto) task('photos', `${noPhoto} ${noPhoto === 1 ? 'dish' : 'dishes'} without a photo`, 'Add')
    }
    for (const o of await c.db.all(`${orderRows} WHERE (o.buyerId = ? OR o.kitchenId = ?) AND (o.status != 'awaiting_payment' OR (o.buyerId = ? AND o.payBy > ?))
      AND NOT (o.status = 'cancelled' AND o.payment = 'unpaid') ORDER BY o.createdAt DESC LIMIT 100`, c.user.id, k?.id ?? null, c.user.id, now)) {
      const buying = o.buyerId === c.user.id
      const items = JSON.parse(o.items) as Row[]
      let [state, label] = orderStates[o.status] ?? ['doing', 'Waiting for the kitchen']
      if (o.status === 'awaiting_payment') [state, label] = ['todo', o.payWith === 'online' ? 'Pay' : 'Confirm']
      if (o.status === 'placed' && !buying) [state, label] = ['todo', o.answerBy ? `Answer by ${shortTime(o.answerBy)}` : 'Accept or decline']
      if (o.status === 'ready' && buying && o.fulfilment === 'pickup') [state, label] = ['todo', 'Collect']
      if (o.payment === 'refunded') label += ', refunded'
      updates.push({
        id: o.id, state, label, title: `${items[0].quantity} × ${items[0].name}${items.length > 1 ? ` + ${items.length - 1} more` : ''}`,
        opens: buying ? 'order' : 'kitchenOrder', orderId: o.id, dueAt: o.dueAt, amountPence: o.totalPence, payWith: o.payWith, at: o.createdAt,
      })
    }
    // Order messages are left out: the order's own line already says where it stands.
    for (const n of await c.db.all('SELECT id, title, body, createdAt FROM notifications WHERE userId = ? AND orderId IS NULL ORDER BY createdAt DESC, seq DESC LIMIT 20', c.user.id)) {
      updates.push({ id: n.id, state: 'news', title: n.title, label: n.body, opens: null, orderId: null, dueAt: null, amountPence: null, payWith: null, at: n.createdAt })
    }
    // Next due first for work, newest first for history.
    const open = updates.filter(u => u.state === 'todo' || u.state === 'doing').sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? ''))
    return { updates: [...open, ...updates.filter(u => !open.includes(u)).sort((a, b) => b.at - a.at)] }
  })

action('review_order', 'order', false, 'Rate a completed order from 1 to 5.',
  { orderId: id, rating: z.int().min(1).max(5), comment: z.string().trim().max(1000).default('') }, async (input, c) => {
    const order = await buyerOrder(c, input.orderId)
    if (order.status !== 'completed') throw new ActionError('You can review an order once it is completed.')
    const added = await c.db.run('INSERT INTO reviews (orderId, kitchenId, rating, comment) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', order.id, order.kitchenId, input.rating, input.comment)
    if (!added) throw new ActionError('You already reviewed this order.')
    return { reviewed: true }
  })

action('report_kitchen', 'order', false, 'Report a food safety, allergen or conduct problem to Nearmade staff.',
  { kitchenId: id, kind: z.enum(['illness', 'allergy', 'other']).default('other').describe('illness = someone became ill, allergy = a reaction or wrong allergen answer'), reason: text(1000) }, (input, c) => atomically(c, async c => {
    const now = c.now().getTime()
    const k = await c.db.get(`SELECT * FROM kitchens WHERE id = ? ${hold}`, input.kitchenId)
    if (!k) throw new ActionError('Kitchen not found.', 404)
    await insert(c.db, 'reports', { id: randomUUID(), userId: c.user.id, ...input, createdAt: now })
    if (input.kind === 'other') return { reported: true }
    // Only someone who had food from this kitchen can pause it, so a rival cannot close it for free.
    const ate = await c.db.get("SELECT 1 FROM orders WHERE buyerId = ? AND kitchenId = ? AND status IN ('ready', 'out_for_delivery', 'completed') AND createdAt > ?", c.user.id, k.id, now - 30 * day)
    const note = 'A buyer reported a serious problem. Our staff are looking into it.'
    if (ate && ['live', 'pending'].includes(k.status)) {
      await update(c.db, 'kitchens', k.id, { status: 'pending', reportHold: 1, checkNotes: JSON.stringify([note]) })
      if (!k.reportHold) await notify(c, k.ownerId, 'Your kitchen is paused', note, { kitchenId: k.id })
    }
    await notifyStaff(c, k, [`Report of ${input.kind === 'illness' ? 'illness' : 'an allergy problem'}: ${input.reason}`])
    return { reported: true }
  }))

action('get_my_kitchen', 'kitchen', true, "Get the seller's own kitchen: status, settings, full menu, order counts and sales.", {},
  async (_, c) => {
    const k = await c.db.get(`${kitchenRows} WHERE k.ownerId = ?`, c.user.id, c.user.id) ?? await myKitchen(c)
    const totals = (await c.db.get("SELECT COUNT(*) orderCount, COALESCE(SUM(totalPence), 0) salesPence FROM orders WHERE kitchenId = ? AND status = 'completed'", k.id))!
    return {
      ...kitchenView(c, k), stampCard: await stampCard(c, k), inviteCode: k.status === 'live' ? inviteCode(k.id) : null,
      sellerOffers: (await runningOffers(c, [k.id])).map(o => ({ id: o.id as string, label: offerLabel(o as any), code: o.code as string | null, lastDay: o.lastDay as string, orderLimit: o.orderLimit as number, ordersLeft: o.ordersLeft as number })),
      status: k.status, address: k.address, postcode: k.postcode,
      accepts: JSON.parse(k.accepts) as PayWith[], owedPence: k.owedPence, owedLimitPence, freeOrdersLeft: k.freeOrdersLeft,
      testMode: !c.payments, onlinePaymentsReady: !!k.stripeReady, commissionCardSaved: !!k.cardId, commissionOverdue: !!k.overdue,
      invoices: await c.db.all("SELECT month, pence, status, chargeAt FROM invoices WHERE kitchenId = ? AND status != 'replaced' ORDER BY month DESC LIMIT 12", k.id),
      documentsExpire: k.documentsExpire, registeredName: k.registeredName, waitingFor: k.status === 'pending' ? JSON.parse(k.checkNotes) as string[] : [], documents: (await c.db.all('SELECT kind FROM documents WHERE kitchenId = ? ORDER BY kind', k.id)).map(d => d.kind as string), orderCount: totals.orderCount, salesPence: totals.salesPence,
      followerCount: (await c.db.get('SELECT COUNT(*) count FROM follows WHERE kitchenId = ?', k.id))!.count,
      dishes: (await c.db.all(`SELECT d.*, ${bagSql(c).sold} sold FROM dishes d WHERE d.kitchenId = ? AND ${bagSql(c).open} ORDER BY d.bagUntil IS NULL, d.seq`, k.id)).map(dishView(c)),
    }
  })

action('save_kitchen', 'kitchen', false,
  'Create or replace the seller\'s kitchen settings. For weekend-only sellers use openDays [0,6]; for party orders set a long noticeHours and a minimum order. Changing the address needs a new document check.',
  {
    photo: photo.optional(), name: text(80), about: text(1000), cuisine: text(60), address: text(200), postcode: z.string().max(10),
    openDays: z.array(z.int().min(0).max(6)).min(1).max(7).describe('0 = Sunday to 6 = Saturday'),
    openFrom: time, openTo: time, noticeHours: z.int().min(0).max(720),
    offersDelivery: z.boolean(), deliveryRadiusKm: z.number().min(0).max(30).default(0),
    deliveryFeePence: z.int().min(0).max(5000).default(0), minimumOrderPence: z.int().min(0).max(100000).default(0),
    accepts: z.array(payWith).min(1).default(['online']).describe('How buyers can pay. Commission on card and cash orders is owed to Nearmade.'),
    payInPersonUpToPence: z.int().min(0).max(100000).default(5000).describe('Larger orders must be paid online, so a no-show costs less'),
    inviteCode: z.string().trim().toUpperCase().max(20).optional().describe('Only when creating a kitchen: the code of the seller who invited them. That seller gets 10 more orders without commission when this kitchen completes its first order.'),
  },
  async ({ photo, inviteCode: invite, ...input }, c) => {
    if (input.openFrom >= input.openTo) throw new ActionError('openTo must be later than openFrom.')
    if (input.offersDelivery && input.deliveryRadiusKm <= 0) throw new ActionError('Set a delivery radius.')
    const place = await c.findPostcode(input.postcode)
    const row = {
      ...input, ...place, postcode: input.postcode.toUpperCase().replace(/\s/g, '').replace(/(...)$/, ' $1'),
      openDays: JSON.stringify([...new Set(input.openDays)]), accepts: JSON.stringify([...new Set(input.accepts)]), offersDelivery: Number(input.offersDelivery),
    }
    return withPhoto(photo, photoId => atomically(c, async c => {
      const existing = await c.db.get(`SELECT * FROM kitchens WHERE ownerId = ? ${hold}`, c.user.id)
      const all = { ...row, ...(photoId && { photoId }) }
      const moved = existing && (existing.address !== row.address || existing.postcode !== row.postcode)
      if (existing && invite) throw new ActionError('An invite code only works when you first create your kitchen.')
      if (!existing) await insert(c.db, 'kitchens', { id: randomUUID(), ownerId: c.user.id, ...all, invitedBy: invite ? await inviterFor(c, invite) : null })
      else await update(c.db, 'kitchens', existing.id, moved
        ? { ...all, foodId: null, foodRating: null, ...(existing.status !== 'suspended' && { status: 'draft', registrationRef: null, checkNotes: '[]' }) }
        // The rating belongs to the listed name, so it is hidden until the new name is checked.
        : existing.name !== row.name && !existing.registeredName ? { ...all, foodRating: null, checkAt: c.now().getTime() } : all)
      if (c.trial && existing?.status !== 'suspended') await c.db.run("UPDATE kitchens SET status = 'live', documentsExpire = '2099-01-01', checkAt = NULL WHERE ownerId = ?", c.user.id)
      const saved = await myKitchen(c)
      return { result: { id: saved.id as string, status: saved.status as string }, replaced: existing?.photoId }
    }))
  })

action('pause_orders', 'kitchen', false, 'Pause new advance orders until UK midnight or the first day back. Existing orders and ready-now bags are unchanged.',
  { paused: z.boolean(), untilDay: z.iso.date().optional() }, async (input, c) => {
    const today = Date.parse(londonTime(c.now()).day)
    const back = input.untilDay ? Date.parse(input.untilDay) : today + day
    if (input.paused && (back <= today || back > today + 365 * day)) throw new ActionError('Choose a return date in the next 365 days.')
    // At 00:00 UTC London is either at midnight or one hour ahead, including on clock-change days.
    const midnight = back - Number(londonTime(new Date(back)).time.slice(0, 2)) * hour
    await update(c.db, 'kitchens', (await myKitchen(c)).id, { pausedUntil: input.paused ? midnight : 0 })
    return { paused: input.paused }
  })

/** Each use of AI help costs money, so one account cannot run up the bill. */
export const countHelp = (c: Signed) => atomically(c, async c => {
  await c.db.get(`SELECT 1 FROM users WHERE id = ? ${hold}`, c.user.id)
  const used = await c.db.get('SELECT COUNT(*) count FROM drafts WHERE userId = ? AND createdAt > ?', c.user.id, c.now().getTime() - 86400_000)
  if (used!.count >= 30) throw new ActionError('You have used writing help 30 times today. You can fill in the form yourself.', 429)
  await insert(c.db, 'drafts', { userId: c.user.id, createdAt: c.now().getTime() })
})

action('draft_dish', 'kitchen', true,
  "Write a draft listing from the seller's photo, their own words, or both. Nothing is saved. Ingredients may be incomplete and allergensToCheck are only reminders: the seller must check the draft and answer every allergen before save_dish.",
  { photo: photo.optional(), notes: text(1000).optional().describe('What the seller says about the dish, including price and portions if they want those filled in') },
  async (input, c) => {
    if (!input.photo && !input.notes) throw new ActionError('Add a photo or a few words about the dish.')
    await myKitchen(c)
    const picture = input.photo && cleanJpeg(Buffer.from(input.photo, 'base64'))
    await countHelp(c)
    const { isFood, ...draft } = await c.writeDraft({ photo: picture || undefined, notes: input.notes })
    if (!isFood) throw new ActionError("That doesn't look like food. Try another photo.")
    const within = (value: number | null, min: number, max: number) => value !== null && value >= min && value <= max ? value : null
    return {
      ...draft, name: draft.name.slice(0, 80), description: draft.description.slice(0, 500), ingredients: draft.ingredients.slice(0, 2000),
      pricePence: within(draft.pricePence, 50, 100000), portionsPerDay: within(draft.portionsPerDay, 1, 1000),
    }
  })

const animalAllergens = { vegetarian: ['fish', 'crustaceans', 'molluscs'], vegan: ['fish', 'crustaceans', 'molluscs', 'milk', 'eggs'], halal: [] } as const

action('save_dish', 'kitchen', false,
  'Add a dish, or replace one by passing dishId. All 14 allergens must be answered by the seller every time. Never guess or infer an allergen answer: ask the seller.',
  {
    dishId: id.optional(), name: text(80), description: text(500), pricePence: z.int().min(50).max(100000),
    ingredients: text(2000), allergens, photo: photo.optional(), category: category.default('meals'),
    diets: z.array(z.enum(diets)).default([]).describe('Only labels the seller confirms. Never infer halal, vegan or vegetarian.'),
    allergenDetail: z.string().trim().max(300).default('').describe('Which cereals or nuts, for example "wheat; almond". Required when gluten or nuts is not does_not_contain.'),
    noAllergensConfirmed: z.boolean().default(false).describe('Must be true when every answer is does_not_contain'),
    portionsPerDay: z.int().min(1).max(1000),
  },
  async ({ dishId, noAllergensConfirmed, photo, ...input }, c) => {
    const k = await myKitchen(c)
    for (const diet of input.diets) {
      const clash = animalAllergens[diet].find(a => input.allergens[a] === 'contains')
      if (clash) throw new ActionError(`A ${diet} dish can't contain ${clash}. Change the label or the allergen answer.`)
    }
    const labels = new Set<string>(input.diets)
    if (labels.has('vegan')) labels.add('vegetarian')
    if ((input.allergens.gluten !== 'does_not_contain' || input.allergens.nuts !== 'does_not_contain') && !input.allergenDetail) {
      throw new ActionError('Say which cereals or nuts in allergenDetail, for example "wheat; almond".')
    }
    if (Object.values(input.allergens).every(a => a === 'does_not_contain') && !noAllergensConfirmed) {
      throw new ActionError('Confirm that this dish contains none of the 14 allergens (noAllergensConfirmed).')
    }
    const savedId = dishId ?? randomUUID()
    return withPhoto(photo, photoId => atomically(c, async c => {
      const existing = dishId && await c.db.get(`SELECT photoId FROM dishes WHERE id = ? AND kitchenId = ? AND bagUntil IS NULL ${hold}`, dishId, k.id)
      if (dishId && !existing) throw new ActionError('Dish not found.', 404)
      const row = {
        ...input, allergens: JSON.stringify(input.allergens), diets: JSON.stringify([...labels]),
        ...(photoId && { photoId }),
      }
      if (existing) await update(c.db, 'dishes', savedId, row)
      else await insert(c.db, 'dishes', { id: savedId, kitchenId: k.id, ...row })
      return { result: dishView(c)((await c.db.get('SELECT * FROM dishes WHERE id = ?', savedId))!), replaced: existing ? existing.photoId : null }
    }))
  })

action('offer_bag', 'kitchen', false,
  'Offer food that is ready today, such as a surprise bag of extra or uncollected food. Buyers see every allergen from every dish that might be inside. Followers are told. Hide it with set_dish_active.',
  {
    name: text(80).default('Surprise bag'), dishIds: z.array(id).min(1).max(20).describe('Every dish that might be inside. Leaving one out hides its allergens from buyers.'),
    count: z.int().min(1).max(100), pricePence: z.int().min(50).max(100000), usualPence: z.int().min(50).max(100000).describe('What this food normally costs on the menu'),
    from: time.describe('UK time today'), until: time.describe('UK time today'),
    safeToEat: z.literal(true).describe('The seller confirms the food was kept safely and is safe to eat until the end of collection'),
  }, (input, c) => atomically(c, async c => {
    const k = await liveKitchen(c, (await myKitchen(c)).id, hold)
    const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
    const now = Math.floor(c.now().getTime() / 60_000) * 60_000
    const [from, until] = [input.from, input.until].map(t => now + (minutes(t) - minutes(londonTime(c.now()).time)) * 60_000)
    if (until <= from || until < now + 30 * 60_000) throw new ActionError('Collection must end at least 30 minutes from now, today.')
    if (input.pricePence >= input.usualPence) throw new ActionError('The price must be lower than what this food usually costs.')
    const ids = [...new Set(input.dishIds)]
    const inside = await c.db.all('SELECT * FROM dishes WHERE id = ANY(?) AND kitchenId = ? AND bagUntil IS NULL ORDER BY seq', ids, k.id)
    if (inside.length < ids.length) throw new ActionError('Dish not found.', 404)
    // The worst answer wins, so a bag never looks safer than anything that might be in it.
    const answers = inside.map(d => JSON.parse(d.allergens) as Record<string, string>)
    const worst = (a: string) => ['contains', 'may_contain'].find(answer => answers.some(x => x[a] === answer)) ?? 'does_not_contain'
    const first = !await c.db.get(`SELECT 1 FROM dishes d WHERE d.kitchenId = ? AND d.active = 1 AND d.bagUntil > ?`, k.id, now)
    const bagId = randomUUID()
    await insert(c.db, 'dishes', {
      id: bagId, kitchenId: k.id, name: input.name, description: `Could include: ${inside.map(d => d.name).join(', ')}.`, pricePence: input.pricePence, usualPence: input.usualPence,
      category: inside[0].category, diets: JSON.stringify(diets.filter(diet => inside.every(d => JSON.parse(d.diets).includes(diet)))),
      ingredients: inside.map(d => `${d.name}: ${d.ingredients}`).join('. '), allergens: JSON.stringify(Object.fromEntries(allergenNames.map(a => [a, worst(a)]))),
      allergenDetail: [...new Set(inside.map(d => d.allergenDetail).filter(Boolean))].join('; '), portionsPerDay: input.count, bagFrom: from, bagUntil: until,
    })
    // One alert for each batch, so followers are not flooded.
    if (first) await c.db.run(`INSERT INTO notifications (id, userId, title, body, kitchenId, createdAt)
      SELECT gen_random_uuid()::text, userId, ?, ?, kitchenId, ? FROM follows WHERE kitchenId = ?`,
      `Ready now at ${k.name}`, `${input.name} for ${pounds(input.pricePence)}. Collect today, ${input.from} to ${input.until}.`, c.now().getTime(), k.id)
    return dishView(c)((await c.db.get('SELECT * FROM dishes WHERE id = ?', bagId))!)
  }))

action('set_dish_active', 'kitchen', false, 'Show or hide a dish. Hide until tomorrow with todayOnly or schedule a day to show it again.',
  { dishId: id, active: z.boolean(), todayOnly: z.boolean().optional(), availableFromDay: z.iso.date().optional() }, async (input, c) => {
    const today = Date.parse(londonTime(c.now()).day)
    const resume = input.todayOnly ? new Date(today + day).toISOString().slice(0, 10) : input.availableFromDay
    if (resume && (input.active || Date.parse(resume) <= today || Date.parse(resume) > today + 365 * day)) {
      throw new ActionError('Choose a day in the next 365 days to show this dish again.')
    }
    const changed = await c.db.run('UPDATE dishes SET active = ?, availableFromDay = ? WHERE id = ? AND kitchenId = ?',
      Number(input.active || !!resume), resume ?? null, input.dishId, (await myKitchen(c)).id)
    if (!changed) throw new ActionError('Dish not found.', 404)
    return { active: input.active }
  })

action('get_kitchen_order', 'kitchen', true, 'Open one confirmed kitchen order, including past orders.',
  { orderId: id }, async (input, c) => {
    const order = await kitchenOrder(c, input.orderId)
    if (order.status === 'cancelled' && order.payment === 'unpaid') throw new ActionError('Order not found.', 404)
    return orderView(c, order, 'seller')
  })

action('list_kitchen_orders', 'kitchen', true, "List paid orders for the seller's kitchen, soonest first or latest due first with history. Pages of 200.",
  { includeFinished: z.boolean().default(false), offset: z.int().min(0).default(0) }, async (input, c) => ({
    orders: (await c.db.all(`${orderRows} WHERE o.kitchenId = ? AND o.status != 'awaiting_payment' AND NOT (o.status = 'cancelled' AND o.payment = 'unpaid')
      ${input.includeFinished ? '' : "AND o.status NOT IN ('completed', 'rejected', 'cancelled')"} ORDER BY o.dueAt ${input.includeFinished ? 'DESC' : 'ASC'}, o.id LIMIT 200 OFFSET ?`, (await myKitchen(c)).id, input.offset))
      .map(o => orderView(c, o, 'seller')),
  }))

action('respond_to_order', 'kitchen', false,
  'Accept or decline a new order. Declining refunds a buyer who has paid. If the order has an allergyNote, the seller must read it and confirm they can meet it (allergyConfirmed).',
  { orderId: id, accept: z.boolean(), allergyConfirmed: z.boolean().default(false), reason: text(300).optional() }, (input, c) => atomically(c, async c => {
    const order = await kitchenOrder(c, input.orderId, hold)
    if (order.status !== 'placed') throw new ActionError('This order was already answered.')
    if (input.accept && order.allergyNote && !input.allergyConfirmed) {
      throw new ActionError(`The buyer has an allergy: "${order.allergyNote}". Confirm you can meet it, or decline.`)
    }
    const lowBefore = new Set((await stockRows(c.db, order.kitchenId)).filter(isLow).map(s => s.id))
    await update(c.db, 'orders', order.id, input.accept ? { status: 'accepted' }
      : { status: 'rejected', ...undone(c, order), reason: input.reason ?? null })
    await notify(c, order.buyerId, input.accept ? 'Order accepted' : 'Order declined',
      input.accept ? `Your order for ${shortDay(order)} is confirmed.` : `The kitchen could not take this order.${order.payment === 'paid' ? ' You will be refunded.' : ''}`, { orderId: order.id })
    const nowLow = (await stockRows(c.db, order.kitchenId)).filter(s => isLow(s) && !lowBefore.has(s.id))
    if (nowLow.length) await notify(c, c.user.id, 'Stock is running low', `After this order you are low on: ${nowLow.map(s => s.name).join(', ')}.`, { kitchenId: order.kitchenId })
    return orderView(c, await kitchenOrder(c, order.id), 'seller')
  }))

const nextStatus: Record<string, string[]> = {
  accepted: ['cooking'], cooking: ['ready'], ready: ['out_for_delivery', 'completed'], out_for_delivery: ['completed'],
}
const finished = { courierLat: null, courierLng: null, courierAt: null }

/** Free orders already promised to buyers who are paying or have paid online are set aside. The caller holds the kitchen. */
export async function commissionFor(c: Context, k: Row, order: Row) {
  const { promised } = (await c.db.get(`SELECT COUNT(*) promised FROM orders WHERE kitchenId = ? AND commissionPence = 0 AND id != ?
    AND (status IN ('placed', 'accepted', 'cooking', 'ready', 'out_for_delivery') OR (status = 'awaiting_payment' AND payBy > ?))`, k.id, order.id, c.now().getTime()))!
  return k.freeOrdersLeft > promised ? 0 : Math.round(foodPence(order) * commissionRate)
}

/** Every completed order ends here once. The caller holds the kitchen, then the order. */
async function complete(c: Context, k: Row, order: Row) {
  // Online commission was fixed when the buyer paid.
  const commissionPence = order.commissionPence ?? await commissionFor(c, k, order)
  await update(c.db, 'orders', order.id, { status: 'completed', payment: 'paid', commissionPence, ...finished })
  await useStock(c.db, order.id)
  if (!commissionPence) await update(c.db, 'kitchens', k.id, { freeOrdersLeft: Math.max(0, k.freeOrdersLeft - 1) })
  // Stripe already sent us online commission, so only money the seller took in person is owed.
  else if (order.payWith !== 'online') await owe(c, k, order.id, 'commission', commissionPence)
  await rewardInviter(c, k.id, order.buyerId)
  await notify(c, order.buyerId, 'Order update', 'Enjoy your meal. You can leave a review.', { orderId: order.id })
}
/** The ledger is the record. kitchens.owedPence is its running total. The caller holds the kitchen. */
async function owe(c: Context, k: Row, orderId: string | null, kind: 'commission', pence: number) {
  await insert(c.db, 'ledger', { kitchenId: k.id, orderId, kind, pence, createdAt: c.now().getTime() })
  await update(c.db, 'kitchens', k.id, { owedPence: k.owedPence + pence })
  if (k.owedPence < owedLimitPence && k.owedPence + pence >= owedLimitPence) {
    await notify(c, k.ownerId, 'Cash and card orders are paused', `You owe ${pounds(k.owedPence + pence)} in commission. Buyers can only pay online until it is paid.`, { kitchenId: k.id })
  }
}

action('update_order_status', 'kitchen', false, 'Move an accepted order forward: cooking, ready, out_for_delivery (delivery orders only), completed. Completing needs the 4-digit PIN the buyer gives at handover. Never guess it.',
  { orderId: id, status: z.enum(['cooking', 'ready', 'out_for_delivery', 'completed']), pin: z.string().regex(/^\d{4}$/, 'The PIN has 4 digits.').optional() }, async (input, c) => {
    // A wrong PIN must be counted, so it is reported after the transaction is saved.
    const result = await atomically(c, async c => {
      const k = await myKitchen(c, hold)
      const order = await kitchenOrder(c, input.orderId, hold)
      const allowed = (nextStatus[order.status] ?? []).filter(s => s !== (order.fulfilment === 'pickup' ? 'out_for_delivery' : order.status === 'ready' ? 'completed' : ''))
      if (!allowed.includes(input.status)) throw new ActionError(`This order is ${order.status}. Next step: ${allowed.join(' or ') || 'none'}.`)
      if (input.status === 'completed') {
        if (!input.pin) throw new ActionError("Ask the buyer for the 4-digit PIN on their order.")
        if (order.wrongPins >= 5) throw new ActionError('Too many wrong PINs. Contact support to complete this order.', 429)
        if (input.pin !== order.pin) {
          await update(c.db, 'orders', order.id, { wrongPins: order.wrongPins + 1 })
          return new ActionError('That PIN is wrong. Check it with the buyer.')
        }
        await complete(c, k, order)
      } else {
        await update(c.db, 'orders', order.id, { status: input.status })
        const messages = {
          cooking: 'Your food is being cooked.', ready: order.fulfilment === 'pickup' ? 'Your order is ready to collect.' : 'Your order is packed.',
          out_for_delivery: 'Your order is on its way.',
        }
        await notify(c, order.buyerId, 'Order update', messages[input.status], { orderId: order.id })
      }
      return orderView(c, await kitchenOrder(c, order.id), 'seller')
    })
    if (result instanceof ActionError) throw result
    return result
  })

action('cancel_accepted_order', 'kitchen', false, 'Cancel an order the kitchen accepted but cannot fulfil. A buyer who has paid is refunded. Staff see kitchens that cancel often.',
  { orderId: id, reason: text(300).describe('Shown to the buyer') }, (input, c) => atomically(c, async c => {
    const order = await kitchenOrder(c, input.orderId, hold)
    if (!nextStatus[order.status]) throw new ActionError(`This order is ${order.status}, so it cannot be cancelled.`)
    await update(c.db, 'orders', order.id, { status: 'cancelled', ...undone(c, order), reason: input.reason, ...finished })
    await notify(c, order.buyerId, 'Order cancelled', `${order.kitchenName} cancelled your order for ${shortDay(order)}: ${input.reason}${order.payment === 'paid' ? ' You will be refunded.' : ''}`, { orderId: order.id })
    return orderView(c, await kitchenOrder(c, order.id), 'seller')
  }))

action('share_delivery_location', 'kitchen', false, "Send the seller's current position to the buyer while an order is out for delivery.",
  { orderId: id, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }, (input, c) => atomically(c, async c => {
    const order = await kitchenOrder(c, input.orderId, hold)
    if (order.status !== 'out_for_delivery') throw new ActionError('Location is only shared while an order is out for delivery.')
    await update(c.db, 'orders', order.id, { courierLat: input.lat, courierLng: input.lng, courierAt: c.now().toISOString() })
    return { shared: true }
  }))

action('send_last_call', 'kitchen', false, 'Alert followers that ordering closes soon. Limited to one every 24 hours.',
  { message: text(200) }, (input, c) => atomically(c, async c => {
    const k = await liveKitchen(c, (await myKitchen(c)).id, hold)
    if (await c.db.get('SELECT 1 FROM lastCalls WHERE kitchenId = ? AND sentAt > ?', k.id, c.now().getTime() - 86400_000)) {
      throw new ActionError('You can send one last call every 24 hours.', 429)
    }
    await insert(c.db, 'lastCalls', { kitchenId: k.id, sentAt: c.now().getTime() })
    const sentTo = await c.db.run(`INSERT INTO notifications (id, userId, title, body, kitchenId, createdAt)
      SELECT gen_random_uuid()::text, userId, ?, ?, kitchenId, ? FROM follows WHERE kitchenId = ?`, `Last call from ${k.name}`, input.message, c.now().getTime(), k.id)
    return { sentTo }
  }))

action('list_kitchens_for_review', 'admin', true, 'Staff: list pending kitchens and their review notes, live kitchens whose public listing changed, buyer reports, and kitchens where many recent orders were never completed, which can mean sales are being hidden.', {}, async (_, c) => ({
  kitchens: await c.db.all("SELECT id, name, address, postcode, registeredName, registrationRef, hygieneCertificateRef, insuranceRef, documentsExpire, foodId, foodRating, checkNotes FROM kitchens WHERE status = 'pending' ORDER BY name"),
  // Still open, but the public list no longer matches.
  changed: await c.db.all("SELECT id, name, postcode, registeredName, checkNotes FROM kitchens WHERE status = 'live' AND checkNotes != '[]' ORDER BY name"),
  reports: await c.db.all('SELECT * FROM reports ORDER BY createdAt DESC LIMIT 200'),
  // Orders that reached the kitchen in the last 30 days and were declined, cancelled, or left open a day after they were due.
  unfinished: await c.db.all(`SELECT k.id, k.name, o.unfinished, o.total FROM kitchens k JOIN (
      SELECT kitchenId, COUNT(*) total, COUNT(*) FILTER (WHERE status IN ('rejected', 'cancelled') OR (status != 'completed' AND dueAt < ?)) unfinished
      FROM orders WHERE createdAt > ? AND payment != 'unpaid' GROUP BY kitchenId
    ) o ON o.kitchenId = k.id WHERE o.unfinished >= 3 AND o.unfinished * 10 >= o.total * 3 ORDER BY o.unfinished DESC LIMIT 200`,
    new Date(c.now().getTime() - 86400_000).toISOString(), c.now().getTime() - 30 * 86400_000),
  failedRefunds: await c.db.all('SELECT o.id orderId, k.name, o.totalPence, o.refundProblem FROM orders o JOIN kitchens k ON k.id = o.kitchenId WHERE o.refundProblem IS NOT NULL LIMIT 200'),
}))

action('complete_order', 'admin', false, 'Staff: complete an order without its PIN, after checking with the buyer and the seller that the food was handed over.',
  { orderId: id }, (input, c) => atomically(c, async c => {
    const found = await c.db.get('SELECT kitchenId FROM orders WHERE id = ?', input.orderId)
    if (!found) throw new ActionError('Order not found.', 404)
    const k = (await c.db.get(`SELECT * FROM kitchens WHERE id = ? ${hold}`, found.kitchenId))!
    const order = (await c.db.get(`SELECT * FROM orders WHERE id = ? ${hold}`, input.orderId))!
    if (!nextStatus[order.status]) throw new ActionError(`This order is ${order.status}.`)
    await complete(c, k, order)
    return { status: 'completed' }
  }))

action('review_kitchen', 'admin', false, 'Staff: approve a pending kitchen, send it back, or suspend one.',
  { kitchenId: id, decision: z.enum(['approve', 'return', 'suspend']), message: text(500) }, (input, c) => atomically(c, async c => {
    const k = await c.db.get(`SELECT * FROM kitchens WHERE id = ? ${hold}`, input.kitchenId)
    if (!k) throw new ActionError('Kitchen not found.', 404)
    if (input.decision === 'approve' && (k.status === 'draft' || (k.status === 'live' && k.checkNotes === '[]') || !k.registrationRef)) {
      throw new ActionError('Only a kitchen with submitted documents can be approved.')
    }
    if (input.decision === 'approve' && k.documentsExpire < londonTime(c.now()).day) throw new ActionError('Ask the seller to renew expired documents first.')
    await insert(c.db, 'staffAudit', { staffId: c.user.id, kitchenId: k.id, event: input.decision, createdAt: c.now().getTime() })
    const status = { approve: 'live', return: 'draft', suspend: 'suspended' }[input.decision]
    await update(c.db, 'kitchens', k.id, { status, checkNotes: '[]', ...(status === 'live' && { reportHold: 0, acceptedRating: k.foodRating, foodId: k.foodRating && k.foodId, checkAt: c.now().getTime() + 7 * day }) })
    await notify(c, k.ownerId, { live: 'Your kitchen is live', draft: 'Documents need changes', suspended: 'Kitchen suspended' }[status]!, input.message, { kitchenId: k.id })
    return { status }
  }))

// Use a kitchen-wide window so surprise bags and substitutions are covered too.
action('recall_food', 'admin', false, 'Staff only. Pause sales and warn buyers with orders due in an inclusive UK date range. Use one unique incident reference per notice.',
  { kitchenId: id, incident: text(80), fromDay: z.iso.date(), throughDay: z.iso.date(), instructions: text(500), confirm: z.literal(true) },
  (input, c) => atomically(c, async c => {
    if (input.fromDay > input.throughDay) throw new ActionError('Check the date range.')
    const k = await c.db.get(`SELECT * FROM kitchens WHERE id = ? ${hold}`, input.kitchenId)
    if (!k) throw new ActionError('Kitchen not found.', 404)
    const now = c.now().getTime()
    const inserted = await c.db.run(`INSERT INTO recalls (kitchenId, incident, fromDay, throughDay, instructions, createdAt)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`, k.id, input.incident, input.fromDay, input.throughDay, input.instructions, now)
    if (!inserted) throw new ActionError('This recall reference has already been used.', 409)
    const title = `Food recall · ${k.name}`
    const message = `Do not eat food from ${input.fromDay} to ${input.throughDay}. ${input.instructions}`
    await update(c.db, 'kitchens', k.id, { status: 'suspended', reportHold: 1, checkNotes: JSON.stringify([message]) })
    await insert(c.db, 'staffAudit', { staffId: c.user.id, kitchenId: k.id, event: 'recall ' + input.incident, createdAt: now })
    await notify(c, k.ownerId, title, 'Stop fulfilment and contact support. ' + message, { kitchenId: k.id })
    const buyers = await c.db.run(`INSERT INTO notifications (id, userId, title, body, kitchenId, createdAt)
      SELECT gen_random_uuid()::text, affected.buyerId, ?, ?, ?, ? FROM
      (SELECT DISTINCT buyerId FROM orders WHERE kitchenId = ? AND dueDay BETWEEN ? AND ? AND payment <> 'unpaid') affected`,
      title, message, k.id, now, k.id, input.fromDay, input.throughDay)
    return { buyers, status: 'suspended' }
  }))
