import { ActionError, pounds, runAction, type Context } from './actions.ts'
import type { Row } from './db.ts'

export const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

export function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title>
<style>body{font:17px/1.5 system-ui;max-width:36rem;margin:2rem auto;padding:0 1.25rem;color:#2b0f1c;background:#fff7f2}
h1,h2,h3{line-height:1.15}h1{font-size:2rem}h2{margin-top:1.6em}label{display:block;margin:1rem 0}input:not([type=checkbox]){display:block;width:100%;box-sizing:border-box;font:inherit;padding:.7rem;border:1px solid #6b7f92;border-radius:6px}
button{font:inherit;font-weight:600;background:#8a1446;color:#fff;border:0;border-radius:10px;padding:.8rem 1.4rem;margin:.5rem .5rem .5rem 0}button.plain{background:#e3edf3;color:#17324d}li{margin:.4rem 0}.warn{background:#fff0c2;padding:.8rem;border-radius:6px}
article{background:white;border-radius:18px;padding:1.2rem;margin:1rem 0;overflow-wrap:anywhere}article h3{margin:.5rem 0}img{width:100%;max-height:20rem;object-fit:cover;border-radius:12px}a,strong{color:#8a1446}footer{margin:2rem 0;font-size:.9rem}footer a{display:inline-block;margin:0 .8rem .6rem 0}body{overflow-wrap:anywhere}
@media print{footer,button{display:none}article{break-inside:avoid}}</style>
<strong>Nearmade</strong><h1>${escape(title)}</h1>${body}
<footer><a href="/privacy">Privacy</a><a href="/terms">Terms &amp; food safety</a><a href="/delete-account">Delete account</a></footer></html>`
}

export function allergenText(item: Row) {
  const listed = (answer: string) => Object.keys(item.allergens).filter(a => item.allergens[a] === answer).join(', ')
  return [listed('contains') && `Contains ${listed('contains')}.`, listed('may_contain') && `May contain ${listed('may_contain')}.`].filter(Boolean).join(' ')
    || 'Seller lists none of the 14 allergens.'
}

const trialNotice = '<p class="warn"><strong>This is a private trial.</strong> Use made-up details only. Kitchens and orders are pretend, and no food is sold.</p>'

export async function storefront(c: Context, kitchenId: string) {
  // Use only the same public fields buyers see. Never fetch the seller's private profile.
  const k = await runAction('get_kitchen', { kitchenId }, c) as Row
  let firstPhoto = true
  const photo = (row: Row) => {
    const url = row.smallPhotoUrl ?? row.photoUrl
    if (!url) return ''
    const priority = firstPhoto ? 'fetchpriority="high"' : 'loading="lazy"'
    firstPhoto = false
    return `<img alt="" ${priority} decoding="async" src="${escape(url)}">`
  }
  const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].filter((_, i) => k.openDays.includes(i)).join(', ')
  return page(k.name, `${c.trial ? trialNotice : ''}${photo(k)}<p>${escape(k.cuisine)} · ${escape(k.area)}</p><p>${escape(k.about)}</p>
    ${k.paused ? `<p class="warn">Advance orders paused until ${escape(k.pausedUntilDay)}.</p>` : ''}
    ${k.offers.map((o: Row) => `<p><strong>${escape(o.label)}</strong> until ${escape(o.lastDay.split('-').reverse().join('/'))}, while it lasts</p>`).join('')}
    <p>${days} · ${escape(k.openFrom)}–${escape(k.openTo)} UK time · ${k.noticeHours} hours’ notice</p>
    <p>Minimum ${pounds(k.minimumOrderPence)} · ${k.offersDelivery ? 'Delivery ' + pounds(k.deliveryFeePence) + ' within the delivery area' : 'Pickup only'}</p>
    ${k.reviewCount ? `<p><strong>★ ${Number(k.rating).toFixed(1)} / 5</strong> · ${k.reviewCount} ${k.reviewCount === 1 ? 'review' : 'reviews'}</p>` : ''}
    ${k.hygieneRating ? `<p>Food Standards Agency hygiene rating · ${escape(k.hygieneRating)}</p>` : ''}
    <h2>Menu</h2><p>Find this kitchen in the Nearmade app to check availability and order. The seller provides allergen information. Cross-contact is possible.</p>
    ${k.dishes.map((d: Row) => `<article>${photo(d)}<h3>${escape(d.name)} · ${pounds(d.pricePence)}</h3>
      ${d.bag ? `<strong>${d.bag.left > 0 ? `Pickup today only · ${d.bag.left} left` : 'Sold out today'}</strong>` : ''}
      <p>${escape(d.description)}</p><p>Ingredients · ${escape(d.ingredients)}</p>
      <strong>${escape(allergenText(d))}</strong> ${escape(d.allergenDetail)}</article>`).join('') || '<p>No dishes on sale right now.</p>'}`)
}

export function policies(path: string, trial = false) {
  const email = process.env.NEARMADE_SUPPORT_EMAIL
  const contact = email && /^[\w.+-]+@[\w.-]+$/.test(email) ? `<a href="mailto:${escape(email)}">${escape(email)}</a>` : 'the organiser of your trial'
  const owner = escape(process.env.NEARMADE_OPERATOR || 'Nearmade')
  const draft = (trial ? trialNotice : '') + (process.env.NEARMADE_POLICY_VERSION ? `<p>Version ${escape(process.env.NEARMADE_POLICY_VERSION)}</p>` : '<p class="warn">Draft for trial use. The operator must complete and review this information before public launch.</p>')
  const days = Number(process.env.PRIVATE_ORDER_DAYS)
  if (path === '/privacy') return page('Your privacy', `${draft}<p>${owner} operates Nearmade. Contact ${contact} about your information.</p>
    <h2>Finding and ordering food</h2><p>We use your account, order and payment details to provide the service and fulfil your contract. Nearby search uses a rounded location or a postcode. We look up postcodes with postcodes.io. Your order goes to your chosen kitchen, including your name and delivery address where needed. Accepted pickup orders show buyers the collection address. Delivery tracking shares the courier’s position during delivery.</p>
    <h2>Optional allergy notes</h2><p>With your explicit consent we store your note and share it with the kitchen so it can decide whether to accept your order. You can leave it blank. Never order if you are unsure. Contact ${contact} to withdraw consent. Withdrawal does not affect previous lawful use. An open order may need to be cancelled for safety.</p>
    <h2>Selling and support</h2><p>Public listings include menu, photos and approximate area. We use registration details, documents, Food Standards Agency records and staff review to assess sellers. We use reports and access logs for our legitimate interests in preventing fraud and managing safety. We keep records needed for tax and legal duties. Reviews are public.</p>
    <h2>Other services</h2><p>Depending on your choices we use hosting and storage providers, Stripe for payments, Resend for email, Apple or Firebase for alerts, Apple or Google for maps, and Anthropic for AI drafts from photos, bills and text you submit. Remove personal details before using AI. Assistants you connect can access information within your chosen permissions. Following a kitchen subscribes you to its offers. Unfollow to stop them or turn off alerts on your phone.</p>
    <h2>Retention and rights</h2><p>${days > 0 ? `We remove order notes and delivery addresses in a daily cleanup after ${days} days from the later of booking or scheduled fulfilment for closed or expired orders.` : 'Automatic expiry of order notes and addresses is not configured for this trial.'} Account deletion clears profile details, buyer notes and addresses. Financial history, reports and reviews may remain. Contact us to ask for access, correction, portability, restriction or erasure, object to processing, or ask about overseas safeguards. You can also complain to the <a href="https://ico.org.uk/make-a-complaint/">ICO</a>.</p>
    <p>These information pages do not set advertising cookies. Payment providers have their own notices.</p>`)
  if (path === '/terms') return page('Ordering and selling', `${draft}<p>${owner} operates the marketplace. Contact ${contact} for help or to raise a complaint.</p>
    <h2>Buying</h2><p>The named kitchen prepares and sells the food. Check the menu, total price, allergens, collection or delivery time and payment method before ordering. Keep your handover PIN private until you receive the food. A kitchen must accept your order. Declined and unanswered paid orders are submitted for refund.</p>
    <h2>Changes and refunds</h2><p>Cancel an advance order in the app before acceptance. Ready-now bags are pickup only and cannot be cancelled in the app. If food is missing, unsafe or different from what you ordered, report the kitchen and contact support with your order reference. Your statutory rights remain.</p>
    <h2>Food safety</h2><p>Allergen and dietary statements come from the seller. Filters cannot guarantee absence of an allergen. Check ingredients and cross-contact risks with the seller. Report incorrect allergens or illness immediately through the kitchen report option. In an emergency call 999.</p>
    <h2>Selling</h2><p>Register as required before trading. Maintain accurate identity, insurance, hygiene and registration records. Keep prices, hours and ingredients current. Provide accurate allergen information before ordering and again at handover. Pack food safely and keep it at safe temperatures. Stop selling affected dishes and cooperate with recalls. Use customer details only to fulfil the order and meet legal obligations.</p>
    <p>The first 50 completed orders per kitchen are commission-free. The fee after that is 10% of food sales, after any discount. You pay for the offers, voucher codes and stamp card you turn on. Payment processing fees may also apply. In-person commission is invoiced monthly and charged to your saved card. You are responsible for your records and taxes.</p>
    <h2>Fair use</h2><p>Only list lawful food you can supply. Do not impersonate another business, publish misleading reviews, share private details or harass others. We may pause listings while investigating reports. Contact support to challenge a decision.</p>`)
  if (path === '/delete-account') return page('Delete your Nearmade account', `<p>Finish or cancel open orders. In your account choose Delete account, or email ${contact} from your registered email with the subject “Delete my Nearmade account”. Never send passwords or codes by email. We will verify your request.</p><p>Deletion signs you out, removes documents and clears profile, address and order note details. Financial history, reviews, reports and limited audit records may remain. See our privacy notice.</p>`)
  throw new ActionError('Not found.', 404)
}
