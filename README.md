# Nearmade

A UK marketplace for food cooked by registered home kitchens. Buyers order for pickup or delivery. Sellers set their menu, days and notice period.

| Folder | What it is |
|---|---|
| `server/` | Rules, app API, payment page, MCP server and `nearmade` command line. Node 26, Postgres |
| `ios/` | iPhone app: SwiftUI, Siri and Shortcuts actions |
| `android/` | Android app: Jetpack Compose, AppFunctions for Gemini |
| `scripts/` | Version numbers and Google Play uploads |

Marketplace features use one `action(...)` in `server/src`. The API, MCP tools, command line and `openapi.json` come from that list.

`CLAUDE.md` has the project rules, and `.claude/skills/nearmade` explains how the app works. Claude Code reads both when you open this folder on any device.

## What it does

- **Buyers:** search nearby by food, diet and allergen, order ahead or collect food that is ready now, pay online, by card or in cash, follow a delivery, save favourites, order again, review and report.
- **Sellers:** menu with photos and allergens, orders with an answer deadline, a Busy button, surprise bags, offers, voucher codes, a stamp card, messages to followers, stock, recipes, party estimates, bills and monthly profit.
- **Staff:** review every new kitchen and renewal, handle reports and issue food recall notices.

## Run it

```sh
cd server && docker compose up -d --wait # Postgres and a photo store, also used by npm test
npm ci && npm run dev                   # http://localhost:8420 with demo data
cd ios && xcodegen && open Nearmade.xcodeproj
cd android && ./gradlew installDebug && adb reverse tcp:8420 tcp:8420
```

Demo sign-ins use the password `demo-kitchen`: `buyer@example.com`, `amina@example.com` (seller), `grace@example.com` (seller), `priya@example.com` (seller). Search near `E17 7JN`.

### Pilot features

- Sellers can share a public menu at `/k/<kitchenId>`. Visitors can browse without an account. Ordering is in the app.
- Search supports a UK calendar day up to 90 days ahead. The kitchen must be open with enough notice. Checkout still verifies portions, menu changes and exact delivery distance. Ready-now bags are pickup only.
- Use the seller dashboard for urgent orders, seven-day preparation, past orders, allergen labels, dish duplication and scheduling. Pausing advance orders leaves existing orders and ready-now bags in place. Hide those bags separately before leaving.
- A buyer adding an optional allergy note must explicitly agree to storage and sharing. Older clients need updating to send `allergyConsent: true` with a note. Do not set this on behalf of a buyer.
- Account settings include authenticator setup and sign-out everywhere. See [pilot checks and configuration](PILOT.md) before deploying. Privacy, terms and deletion pages are available at `/privacy`, `/terms` and `/delete-account`.

### Basket totals

Use `price_order` with the selected `dueAt` to check the menu, opening hours, remaining portions and best discount. With no time, advance quotes cannot check that day's reservations. A quote reserves nothing. Pass the confirmed total to `place_order` as `expectedTotalPence`. On a 409, request a fresh quote and show it to the buyer before continuing. Only placement checks the exact delivery address and payment method. Deploy the API before these clients because earlier servers reject unknown fields.

### Seller checks

New submissions and renewals require staff approval. `server/src/checks.ts` highlights issues for reviewers. A match alone does not establish who controls a kitchen. In local development only, `NEARMADE_AUTO_APPROVE=1` allows automatic approval when Stripe is absent and these checks pass:

- One business in the public [Food Standards Agency list](https://ratings.food.gov.uk) has the same name and postcode, and no other kitchen uses it. Councils hide home addresses, so the first half of the postcode is enough when the list shows no more.
- Its rating is 3 or more, Pass, or awaiting inspection.
- The seller uploaded a hygiene certificate and insurance, and gave an expiry date that has not passed.
- Stripe has confirmed the seller, when Stripe is set up.

Listings are checked again every week, and a rating below 3 pauses the kitchen. Sellers are reminded 30 and 7 days before documents expire. A report of illness or an allergic reaction pauses the kitchen at once if that person had an order there in the last 30 days.

Make an account staff with `node src/grant-admin.ts you@example.com`, then use `nearmade list_kitchens_for_review`, `nearmade get_kitchen_document` and `nearmade review_kitchen`.

If someone forgets their password, first make sure the request is really from them. Then run `node src/reset-link.ts them@example.com` and send them the link. It works once, within 24 hours, and signs them out everywhere.

## Finding kitchens

Buyers use their phone's location or type a postcode, then choose from a list, nearest first. The phone rounds its location to about 1 km before sending it, and the server does not store it.

## Photos and writing help

- Kitchens and dishes have photos. Each phone improves light, colour and background itself. It never redraws the food. The server removes location and other hidden details.
- Cards request the 640-pixel preview first. Use a kitchen photo or a matching dish when one is available. Without either, show the category illustration. The public menu loads the first image eagerly and defers later photos. New uploads get a fresh URL and an optimised JPEG preview. Existing preview URLs still work.
- The photo endpoint shares simultaneous downloads of the same image and permits caching for one day. When checking performance, compare a fresh launch with a repeat visit on the same phone. The first visit still depends on location, search and network latency.
- "Write the listing for me" sends the photo and the seller's words to Claude (`server/src/ai.ts`) and fills in a draft. The seller confirms the ingredients and answers all 14 allergens. Drafts are limited to 30 a day for each account.
- The server needs Claude API access for this: `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`. Set a monthly spend limit in the Claude Console. Without access, sellers are told to fill in the form themselves.
- Vegan, vegetarian and halal labels are the seller's own claim. The server rejects a label that contradicts an allergen answer, but nobody checks halal certificates yet.

## Assistants

Assistants that support remote MCP servers connect to `https://<your server>/mcp`. The person signs in and chooses whether the assistant can order, manage their kitchen, or both. An assistant can prepare an order, but the buyer pays on the payment page. Staff actions are never available to assistants.

Gemini on Android uses AppFunctions, which needs acceptance into [Google's preview](https://developer.android.com/ai/appfunctions).

## Hosting

`server/Dockerfile` runs the app on any container host. Each release publishes it as `ghcr.io/mdbinyameen/nearmade-server`, tagged with the commit. It needs:

| Setting | Value |
|---|---|
| `DATABASE_URL` | Managed Postgres in the UK |
| `NEARMADE_BASE_URL` | Your own web address, so the host can change without an app update |
| `PHOTO_BUCKET_URL`, `PHOTO_REGION`, `PHOTO_KEY_ID`, `PHOTO_SECRET` | An S3-style bucket for photos. On Azure App Service, set only `PHOTO_BUCKET_URL` to a private Blob container, and give the app's own identity the role Storage Blob Data Contributor on it |
| `PHOTOS_URL` | Optional: the CDN address in front of that bucket. The bucket must then allow public reads |

### Order alerts

For iPhone, enable Push Notifications for `com.nearmade.app`, refresh the provisioning profile and set the server secrets `APNS_TEAM_ID`, `APNS_KEY_ID` and `APNS_PRIVATE_KEY` (the complete .p8 PEM). Use `APNS_SANDBOX=1` with development builds on a separate test server. TestFlight and App Store builds use production APNs. Regenerate the Xcode project with `xcodegen` and set the HTTPS API URL for release. Alerts contain a generic message. Open the inbox for details.

Alerts reach an Android phone through Firebase, even when the app is closed. Without these settings, they appear only inside the app.

1. Create a Firebase project and add an Android app with the package name `com.nearmade.app`. Leave Analytics off.
2. Save its `google-services.json` in `android/app/`. Git ignores it. For releases, run `gh variable set GOOGLE_SERVICES_JSON < android/app/google-services.json`.
3. In Project settings, under Service accounts, make a private key. Set the whole file as `FIREBASE_SERVICE_ACCOUNT` on the server. **This one is secret.**

### Email

With an email service, new accounts confirm their address before their first order or kitchen, and "Forgot password?" works in both apps. Without it, neither happens, and staff make password links with `reset-link.ts`. A private trial skips the confirmation.

1. Create a [Resend](https://resend.com) account, add your domain with its Ireland region, and add the DNS records it shows.
2. Set `EMAIL_API_KEY` and `EMAIL_FROM`, such as `Nearmade <hello@your-domain>`, on the server. **The key is secret.**

### Map on Android

The list and map switch appears when the app is built with a Google Maps key. iPhone uses Apple Maps and needs none.

1. In Google Cloud, turn on **Maps SDK for Android** and create an API key.
2. Limit the key to that one API, and to the app's ID with the SHA-1 of your upload key and of Google Play's signing key. It ships inside the app, so this is what protects it.
3. Build with `-PnearmadeMapsKey=<key>`. For releases, run `gh secret set NEARMADE_MAPS_KEY`.

### Private trial

Set `NEARMADE_TRIAL` to the invited email addresses, separated by commas, to test with pretend orders. Only those addresses can create an account. Kitchens open without documents, document uploads are refused, and the order page says that nothing is real. Leave out the Stripe settings and `NEARMADE_DEMO`: the server refuses to start with either.

Build an Android app for that server with `./gradlew assembleDebug -PnearmadeApiUrl=https://<your address>`. Delete the server, database and photos when the trial ends. Never turn a trial database into the real one, because its kitchens were not checked.

### Backups

`server/backup/Dockerfile` makes an encrypted copy of the database, copies the photos to a second provider, and exits. Run it once a day.

1. On your own computer, run `age-keygen -o backup-key.txt`. **Keep this file in two safe places away from the servers. Without it, the backups can't be read.** Give the job only the public key, as `BACKUP_PUBLIC_KEY`.
2. Create a private bucket with another provider, in London. Turn on versioning and Object Lock for 30 days, and delete old versions and `database/` files after 35 days.
3. Give the job the settings listed at the top of `backup.sh`. Its key for the backup bucket should not be able to delete versions or change the lock.
4. Set an alert for when the job fails or does not run.
5. Every month, run `restore.sh` into a new, empty database and check the newest order.

Deleted accounts leave the backups within 35 days. After a restore, delete again any account closed since that backup. `server/backup/test.sh` runs a full backup and restore locally, and CI runs it on every change.

## Payments

Each seller has their own Stripe account and is the merchant. Stripe takes its fee from the seller, sends us our commission, and pays the rest to the seller. Card numbers and bank details are only typed on Stripe's pages.

1. Create a Stripe account, stay in test mode, and turn on Connect with accounts that pay their own fees.
2. In Webhooks, add `https://<your address>/stripe/webhook` twice:
   - **Your account**: `checkout.session.completed` and `payment_intent.succeeded`
   - **Connected accounts**: `checkout.session.completed`
3. Set these on the server. Locally, put them in `server/.env`, which git ignores. Never commit them.
   - `STRIPE_SECRET_KEY`
   - `STRIPE_WEBHOOK_SECRET`, from the first webhook
   - `STRIPE_CONNECT_WEBHOOK_SECRET`, from the second

The server checks every minute for refunds, invoices and charges to send. A refund that fails is tried again each hour and shown to staff in `list_kitchens_for_review`.

## From issue to Google Play

1. Open an issue with the Feature or Bug form.
2. Add the `ready` label. A linked branch is created.
3. Open a pull request with `Closes #12`. CI tests the server and Android, and the iPhone app when its code changes. Squash-merge it so the title sets the version.
4. Merging an `android/` or `server/` change runs CI again, creates a version and GitHub release, and sends the app to Play internal testing.
5. Run **Promote on Play** to move it to closed testing, then production.

Until Play is connected, step 4 attaches a debug APK to the release and skips Play.

### Connect Google Play once

1. Create a Play Console app with the package name `com.nearmade.app`.
2. Make an upload key and keep a backup outside this repository:
   `keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000`
3. In Google Cloud, enable the Google Play Android Developer API and create a service account with a JSON key. In Play Console, invite that account and allow it to manage releases for this app.
4. Add the settings below. `gh secret set` asks for each value, so it stays out of your shell history.

```sh
base64 -i upload.jks | gh secret set NEARMADE_KEYSTORE_BASE64
gh secret set NEARMADE_KEYSTORE_PASSWORD
gh secret set NEARMADE_KEY_PASSWORD
gh secret set NEARMADE_KEY_ALIAS --body upload
gh secret set PLAY_SERVICE_ACCOUNT_JSON < service-account.json
gh variable set NEARMADE_API_URL --body https://your-server
```

5. Google needs the first bundle uploaded by hand. Download the `.aab` from the GitHub release and upload it to internal testing.
6. Releases arrive as drafts. After Google accepts the app, run `gh variable set PLAY_RELEASE_STATUS --body completed` to send them straight to testers.

## Before real customers

- Set up hosting and backups as described above.
- Commission is 10% of the food price, set in `server/src/actions.ts`. Each kitchen's first 50 completed orders are free. Commission on online orders is taken by Stripe at payment. Commission on cash and in-person card orders is invoiced on the 1st and charged to the seller's saved card 3 days later.
- Without Stripe keys, payments are a test page and take no money, and the server refuses to start with `NODE_ENV=production`. See [Payments](#payments). They have been tested against a stand-in, not a real Stripe account yet.
- Ask an accountant whether the monthly commission invoice needs VAT and your company details. The app only shows the amount.
- Android alerts need the Firebase settings in [Order alerts](#order-alerts). Test iPhone alerts on a signed device using the matching APNs environment.
- Verify ownership and both documents before granting approval. Review existing live kitchens manually before inviting buyers.
- Nobody checks food photos before they appear. Buyers can report a kitchen.
- Email checks and "Forgot password?" need the [Email](#email) settings. They have been tested against a stand-in, not a real email service yet.
- Have a UK adviser review HMRC reporting, liability, retention, terms and the draft privacy notice. Complete [the pilot checklist](PILOT.md).

## Copyright

Copyright (c) 2026 BM Tech Studios. All rights reserved. See [LICENSE](LICENSE).
