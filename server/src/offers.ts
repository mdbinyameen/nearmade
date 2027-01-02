import { randomUUID } from 'node:crypto'
import * as z from 'zod/v4'
import { action, ActionError, atomically, basketFor, hold, id, insert, liveKitchen, londonTime, myKitchen, orderedItems, publicAction, update, voucherCode } from './actions.ts'
import { offerKinds, runningOffers } from './discounts.ts'

publicAction('price_order', 'Work out what an order would cost, with the best offer, stamp reward or voucher code applied. Nothing is ordered. Stamps and used codes are only known for a signed-in buyer.',
  { kitchenId: id, items: orderedItems, fulfilment: z.enum(['pickup', 'delivery']).default('pickup'), code: voucherCode.optional(),
    dueAt: z.iso.datetime({ offset: true }).optional().describe('Supply a time to check opening hours, notice and remaining portions.') }, async (input, c) => {
    const k = await liveKitchen(c, input.kitchenId)
    const basket = await basketFor(c, k, input)
    const { subtotalPence, deliveryFeePence, discount, codeNote, totalPence } = await basket.price()
    return { subtotalPence, deliveryFeePence, discountPence: discount.discountPence, discountLabel: discount.discountLabel, codeNote, totalPence }
  })

action('create_offer', 'kitchen', false, "Start an offer that the seller pays for. Without a code every buyer gets it. With a code it is a voucher, and each buyer can use it once. Each order gets one discount. Commission is taken on the reduced price. Offers do not apply to ready-now food.",
  {
    kind: z.enum(offerKinds).describe('percent = money off the food, bogof = buy one, get one free on the same dish, free_delivery = no delivery fee'),
    percent: z.int().min(10).max(50).optional().describe('Needed for percent'),
    lastDay: z.iso.date().describe('The last UK day it can be used'),
    orderLimit: z.int().min(1).max(1000).describe('It ends after this many orders'),
    code: voucherCode.optional(),
  }, (input, c) => atomically(c, async c => {
    const k = await myKitchen(c, hold)
    if ((input.kind === 'percent') !== (input.percent !== undefined)) throw new ActionError('Give a percent from 10 to 50 for money off, and only for that.')
    if (input.kind === 'free_delivery' && !k.offersDelivery) throw new ActionError('Turn on delivery in kitchen settings first.')
    const today = londonTime(c.now()).day
    if (input.lastDay < today || Date.parse(input.lastDay) > Date.parse(today) + 365 * 86400_000) throw new ActionError('Choose a last day from today to one year ahead.')
    const running = await runningOffers(c, [k.id])
    if (running.length >= 20) throw new ActionError('You can have 20 offers at once. End one first.')
    if (input.code && running.some(o => o.code === input.code)) throw new ActionError('You already have an offer with that code.')
    const offerId = randomUUID()
    await insert(c.db, 'offers', { id: offerId, kitchenId: k.id, ...input, createdAt: c.now().getTime() })
    return { id: offerId }
  }))

action('end_offer', 'kitchen', false, 'End an offer or voucher code now. Orders that already have it keep their price.', { offerId: id }, async (input, c) => {
  const ended = await c.db.run('UPDATE offers SET endedAt = ? WHERE id = ? AND kitchenId = ? AND endedAt IS NULL', c.now().getTime(), input.offerId, (await myKitchen(c)).id)
  if (!ended) throw new ActionError('Offer not found.', 404)
  return { ended: true }
})

action('set_stamp_card', 'kitchen', false, 'Turn the loyalty stamp card on, change it, or turn it off. Each completed order earns a stamp. A full card takes a percentage off the next order, which the seller pays for.',
  { on: z.boolean(), ordersNeeded: z.int().min(2).max(20).default(5), percent: z.int().min(5).max(50).default(10) }, async (input, c) => {
    const k = await myKitchen(c)
    // Only orders placed after it is first turned on earn stamps, so the seller never owes rewards for the past.
    await update(c.db, 'kitchens', k.id, input.on ? { stampsNeeded: input.ordersNeeded, stampsPercent: input.percent, stampsFrom: k.stampsFrom ?? c.now().getTime() } : { stampsNeeded: 0 })
    return { on: input.on }
  })
