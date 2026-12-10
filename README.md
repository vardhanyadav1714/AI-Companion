# Meri GF Backend

Backend API foundation for Meri GF, an AI companion website.

## Current Phase

The backend now includes the foundation plus the first app-facing API surface:

- TypeScript/Fastify server with MongoDB health checks
- Email confirmation codes sent through Brevo or Resend
- Google OAuth for the Android app deep link flow
- JWT-style access/refresh tokens signed with `JWT_SECRET`
- Authenticated profile, conversation, and message routes
- MongoDB-backed chat history with an OpenAI-compatible AI provider fallback
- Long-term companion memory through optional Mem0/Qdrant service with MongoDB fallback
- Sarvam-backed voice chat that transcribes user audio and returns Eva's reply as speech
- Razorpay subscription checkout for the monthly Eva Premium plan
- Backend safety guardrails for explicit/unsafe AI content and an authenticated report endpoint
- Proactive daily companion messages: users silent for `PROACTIVE_INACTIVITY_HOURS` get one AI-written check-in per day, stored in the chat and delivered as an FCM push
- Each account gets 10 free user messages across all companions (text and voice share the same allowance). `MESSAGE_LIMIT_ENABLED=true` enforces `FREE_MESSAGE_LIMIT=10` on the server; verified active Premium accounts bypass the quota. Failed AI replies restore their reserved slot. Setting the flag to `false` is an explicit development override, not a Premium entitlement.
- Dual payment providers: Razorpay checkout plus Google Play Billing purchases verified through the Play Developer API
- Age gate: users share their date of birth once; known minors are blocked from chatting (`AGE_RESTRICTED`, minimum age via `MINIMUM_USER_AGE`). Raw DOB is stored on the user record only, never sent to the AI prompt
- Editable profile: PUT /api/v1/profile updates display name, preferred name, occupation and date of birth

## Local Development

```bash
npm install
cp .env.example .env
docker compose up -d mongodb
npm run dev
```

The example env uses `PORT=3000` because that is the common Coolify/Railpack port. If your Next.js frontend is also running locally on `3000`, change the backend `PORT` in `.env` to `4000`.

## Useful Commands

```bash
npm run dev
npm run build
npm run typecheck
npm run lint
npm test
```

## Health Check

```text
GET /api/v1/health
```

The health response includes API uptime and MongoDB connectivity status.

## App Endpoints

```text
POST /api/v1/auth/email/start
POST /api/v1/auth/email/verify
GET  /api/v1/auth/google/start?redirectUri=ai-companion://auth/google
GET  /api/v1/auth/google/callback
POST /api/v1/auth/google/mobile/exchange
POST /api/v1/auth/google
POST /api/v1/auth/refresh
GET  /api/v1/auth/me

GET  /api/v1/profile
PUT  /api/v1/profile

GET  /api/v1/subscriptions/plan
GET  /api/v1/subscriptions/me
POST /api/v1/subscriptions/checkout
POST /api/v1/subscriptions/sync
POST /api/v1/subscriptions/google/verify

GET  /api/v1/conversations
POST /api/v1/conversations
GET  /api/v1/conversations/:conversationId/messages
POST /api/v1/conversations/:conversationId/messages

POST /api/v1/devices
DELETE /api/v1/devices/:token

POST /api/v1/voice/chat

POST /api/v1/reports

GET  /account/delete
POST /api/v1/account-deletion/email/start
POST /api/v1/account-deletion/email/verify
POST /api/v1/account-deletion/google/verify
POST /api/v1/account-deletion/confirm
```

Voice flow:

```text
Android microphone -> POST /api/v1/voice/chat -> Sarvam STT -> AI chat provider
-> MongoDB conversation history -> Sarvam TTS -> Android audio playback
```

Memory flow:

```text
User text or voice transcript -> candidate memory filter
-> Mem0/Qdrant memory service when MEMORY_SERVICE_ENABLED=true
-> MongoDB memory fallback if the memory service is unavailable
-> semantic retrieval before the next AI reply
-> Eva replies with relevant long-term context
```

Proactive message flow:

```text
Android registers its FCM token via POST /api/v1/devices after sign-in
-> in-process job scans every PROACTIVE_SCAN_INTERVAL_MINUTES
-> users whose latest conversation is silent for PROACTIVE_INACTIVITY_HOURS
   and who have not been pinged for PROACTIVE_DAILY_LIMIT_HOURS are eligible
-> AI writes a short personal check-in (persona + memories + recent chat, language-matched)
-> message is stored in the conversation and sent as a high-priority FCM data push
-> Android shows the notification; tapping it opens that conversation

Push delivery needs FCM_SERVICE_ACCOUNT_JSON (or FCM_SERVICE_ACCOUNT_B64) from
Firebase console > Project settings > Service accounts. Without it, check-ins are
still stored in the chat history but no push is sent.

Subscription confirmation delivery also requires the same server-only
`PAYMENT_CONFIRMATION_TOKEN` as the subscription worker. The worker calls
`POST /internal/payment-confirmation`; this is not a Google Play credential.
Google Play verification still uses the `GOOGLE_PLAY_*` variables below.
```

Free quota and payments flow:

```text
Every user message (text or voice) consumes one free slot atomically
-> premium users (Razorpay or Google Play entitlement active) bypass the quota
-> at FREE_MESSAGE_LIMIT the API replies 402 MESSAGE_LIMIT_REACHED
-> the app opens the paywall; /api/v1/subscriptions/me returns usage counts
   so the app can show "N free messages left" right after sign-in

Razorpay: POST /subscriptions/checkout -> Razorpay web checkout -> /sync verifies
Google Play: Play Billing purchase -> POST /subscriptions/google/verify verifies
the token through the Play Developer API (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) and
stores the entitlement; /sync re-verifies it so renewals and expiries stay fresh

Memories are shared across all companions: writes go to the shared
`eva_user_profile` agent and every companion searches that pool.
```

The free default is `EMBEDDING_PROVIDER=local-hash`. It runs in this backend and
does not need OpenAI, Voyage, Jina, or any other paid embedding API. It is lighter
than a real embedding model, but it is good enough to start storing and retrieving
personal companion memories without adding another bill.

For Coolify MongoDB, keep `MEMORY_SEARCH_MODE=local`. This stores embeddings in
MongoDB and computes cosine similarity inside the API, which works with a normal
MongoDB container.

If you deployed the separate AI Companion Memory Service, set
`MEMORY_SERVICE_ENABLED=true`, `MEMORY_SERVICE_URL`, and `MEMORY_SERVICE_API_KEY`
in this backend. The backend sends the same `X-Memory-Key` header that Swagger
uses for the memory service.

Use `MEMORY_SEARCH_MODE=mongodb-vector` only when your MongoDB deployment supports
MongoDB Vector Search through Atlas or a self-managed/local deployment with
`mongot`. You must create a vector search index named by
`MEMORY_VECTOR_INDEX_NAME` on the `memories.embedding` field before enabling it.

Subscription flow:

```text
Android Premium screen -> POST /api/v1/subscriptions/checkout
-> Backend creates Razorpay subscription for plan_TRv3HKpujDyFoS
-> Android opens Razorpay hosted short_url
-> User authorises recurring payment
-> Android resumes and calls POST /api/v1/subscriptions/sync
-> Backend fetches the latest Razorpay status and stores it in MongoDB
```

Safety/reporting flow:

```text
User prompt -> backend guardrail classifier blocks explicit/unsafe requests before LLM
-> AI provider receives safety/persona/language instructions
-> suspicious generated replies are replaced locally instead of making extra calls
-> Android "Report reply" menu -> POST /api/v1/reports -> MongoDB reports collection
```

Account deletion flow:

```text
Public web URL /account/delete
-> existing user verifies ownership with email OTP or Google Sign-In
-> backend issues a short-lived account deletion token
-> user types DELETE and confirms
-> backend deletes profile, chats, messages, local memories, reports, OTP records,
   mobile auth codes, subscription records, and Mem0/Qdrant memories when configured
```

Use this URL in Google Play Console Data safety account deletion:

```text
https://api.merigf.com/account/delete
```

For Android Google sign-in, add the backend callback URL to Google Cloud as an authorized redirect URI:

```text
https://your-backend-domain.com/api/v1/auth/google/callback
```

## Coolify

If you use Railpack, set the app port to the same value as `PORT`. The current example uses:

```env
PORT=3000
HOST=0.0.0.0
```

Minimum runtime variables for the container to start:

```env
NODE_ENV=production
PORT=3000
HOST=0.0.0.0
MONGODB_URI=your-coolify-or-atlas-mongodb-uri
MONGODB_DATABASE=meri_gf
JWT_SECRET=your-long-random-production-secret
ACCOUNT_DELETION_TOKEN_TTL=10m
CORS_ORIGIN=https://your-frontend-domain.com

# Sarvam voice
SARVAM_API_KEY=your-sarvam-api-key
SARVAM_API_BASE_URL=https://api.sarvam.ai
SARVAM_STT_MODEL=saaras:v3
SARVAM_STT_MODE=transcribe
SARVAM_STT_LANGUAGE_CODE=unknown
SARVAM_TTS_MODEL=bulbul:v3
SARVAM_TTS_LANGUAGE_CODE=hi-IN
SARVAM_TTS_SPEAKER=priya
SARVAM_TTS_SAMPLE_RATE=24000
SARVAM_TTS_CODEC=wav
SARVAM_TTS_PACE=1

# AI chat provider
AI_PROVIDER=openai-compatible
AI_API_BASE_URL=https://api.deepseek.com
AI_API_KEY=your-deepseek-api-key
AI_MODEL=deepseek-v4-flash
AI_HISTORY_MESSAGES=8
AI_MAX_OUTPUT_TOKENS=190
AI_REPLY_RETRY_ENABLED=false

# Free embeddings and long-term memory
# local-hash needs no API key. Keep local memory search for normal Coolify MongoDB.
EMBEDDING_PROVIDER=local-hash
EMBEDDING_API_BASE_URL=
EMBEDDING_API_KEY=
EMBEDDING_MODEL=local-hash-v1

# External Mem0 + Qdrant memory service
MEMORY_SERVICE_ENABLED=true
MEMORY_SERVICE_URL=https://your-memory-service-domain.com
MEMORY_SERVICE_API_KEY=your-memory-service-api-key
MEMORY_SERVICE_TIMEOUT_MS=4500

MEMORY_ENABLED=true
MEMORY_SEARCH_MODE=local
MEMORY_VECTOR_INDEX_NAME=eva_memory_vector_index
MEMORY_VECTOR_NUM_CANDIDATES=80
MEMORY_MAX_LOCAL_CANDIDATES=200
MEMORY_MIN_CONTENT_LENGTH=12
TOP_K_MEMORIES=5
MEMORY_SIMILARITY_THRESHOLD=0.72

# Razorpay subscriptions
RAZORPAY_KEY_ID=your-razorpay-key-id
RAZORPAY_KEY_SECRET=your-razorpay-key-secret
RAZORPAY_SUBSCRIPTION_PLAN_ID=plan_TRv3HKpujDyFoS
RAZORPAY_SUBSCRIPTION_PLAN_NAME=Eva Premium Monthly
RAZORPAY_SUBSCRIPTION_AMOUNT=49900
RAZORPAY_SUBSCRIPTION_CURRENCY=INR
RAZORPAY_SUBSCRIPTION_TOTAL_COUNT=120
```

Do not use `localhost` for `MONGODB_URI` in Coolify unless MongoDB is running inside the same container.

When `MEMORY_SERVICE_ENABLED=true`, the backend searches and writes the external Mem0/Qdrant service first. If that service times out or fails, the backend falls back to the built-in MongoDB memory flow so chat replies keep working.

### Email Provider

Set `EMAIL_PROVIDER=brevo`, `BREVO_API_KEY`, `BREVO_FROM_EMAIL`, and
`BREVO_FROM_NAME=Eva` on the core API only. Authenticate the sender domain and
activate the sender in Brevo before switching. These settings cover login codes,
account-deletion codes, and payment confirmations; no mobile rebuild is needed.
Keep `RESEND_API_KEY` and `RESEND_FROM_EMAIL` for rollback by setting
`EMAIL_PROVIDER=resend` and redeploying. Resend remains the default when the
provider setting is absent. Provider errors and timeouts do not automatically
retry through another provider, which could send duplicate or delayed codes.
Never store provider keys in the web frontend or Android app.

## Push Notification Configuration

Saving proactive messages and delivering notifications are separate operations.
Normal text and voice chat routes also send a `kind=reply` push after the assistant
message is persisted. Firebase failures do not fail the chat response; delivery
acceptance and error codes are recorded in the assistant message's metadata.
Configure `FCM_SERVICE_ACCOUNT_JSON` (or `FCM_SERVICE_ACCOUNT_B64`) on the core API
as a runtime-only secret. For the current Android app, use a Firebase Admin
service account from Firebase project `ai-companion-6ab69`, not the Google Play
API project `ai-companion-505816`. The Android `google-services.json` is client
configuration and is not an Admin credential. Never commit private-key JSON files.

FCM payloads include notification and data fields: Android displays background
notifications and preserves conversation navigation; the foreground app refreshes
a visible chat instead. Logs and proactive message metadata include push acceptance
counts and sanitized error codes, including `fcm/not-configured`. Acceptance by FCM
does not guarantee display when the user disables the notification channel or
force-stops the app. The Android foreground-suppression fix requires a new build.

Run `npm run check:push` inside the configured backend container to authenticate
with Google and validate notification payloads against up to 20 recently registered
Android device tokens. This is a Firebase dry run: no notification is delivered,
no tokens are modified, and output includes only counts and sanitized error codes.

## Private Media Storage

Voice recordings and generated voice replies are stored in SeaweedFS through
its S3 gateway when `MEDIA_STORAGE_ENABLED=true`. MongoDB contains owner records
and media references, not the binary files. Older audio was not persisted by the
backend and cannot be recovered from transcripts. Existing clients still receive
the voice reply's base64 data, so the server rollout does not require an app rebuild.

Configure the `MEDIA_S3_*` settings from `.env.example` as Coolify runtime-only
variables. Use the private Docker endpoint and keep the bucket non-public. The
backend verifies/creates the bucket during startup; invalid credentials or an
unreachable enabled store fail startup rather than silently losing media.

After building, run `npm run check:media-storage` inside the configured backend
container to verify private upload, read, and deletion with a temporary object.
This check does not read or modify any user's files.

`npm run check:media-references` performs a read-only MongoDB audit of the most
recent 100 message media references, checking their paths, ownership, MIME types,
and sizes, then reloads the newest attachment from S3. It prints only aggregate
counts and pass/fail status, never chat text, media contents, or user identifiers.
Add `-- --fixture` to also verify saving a temporary media/message pair in MongoDB
and reloading its bytes from SeaweedFS. It uses fresh IDs unrelated to real users
and removes its records and file afterward.
Both immediate voice responses and reloaded message history include canonical
`/api/v1/media/:id` references. Upload an image first, then send its `mediaId` with
a text message to attach it to the conversation; client-supplied external paths
are never accepted. This persists the attachment but does not add AI vision.

`POST /api/v1/media` accepts PNG/JPEG/WebP images as `{ base64, mimeType }` with a
10 MiB default decoded limit. `GET /api/v1/media/:id` streams media only to its
authenticated owner; `DELETE /api/v1/media/:id` removes it. Message history returns
media references for stored voice messages. Clients must send their authorization
header when loading those paths; never expose the S3 key or credentials to clients.
Account deletion removes stored media before removing account records.

Use npm 10.9.4 and `npm ci` for reproducible builds. Preserve the SeaweedFS data
volume and arrange encrypted off-server backups; a persistent Docker volume
protects against container replacement, not host disk failure. Image upload and
historical voice playback UI are separate client features; existing static
companion pictures and Google-hosted profile pictures are not migrated automatically.

## City Search And Onboarding

Authenticated `GET /api/v1/places?q=Meerut` returns at most eight canonical city
suggestions with stable GeoNames IDs, country codes and supported Indian billing
states. Search uses a bundled prefix index, not a paid API or a MongoDB collection.
Queries are limited to 2-80 characters and 60 requests per minute per client IP.
There is no external per-request charge, but hosting resources and abuse limits
still apply.

Onboarding submits `currentPlaceId` and the explicit `useLocationForBilling`
checkbox through `PUT /api/v1/profile`. The backend resolves the ID itself and
stores the current location in `user_profile_metadata`. Shared memory identifies
it as the current city, never the birthplace. Billing details remain separate:
only a supported Indian state and an enabled checkbox update the billing address.
Existing users and profile updates without a city remain compatible.

`GET /api/v1/profile/billing-address` and `PUT /api/v1/profile/billing-address`
read/write only the authenticated account. Android retains a device cache and
restores the confirmed account state at sign-in. The website and Android signup
forms debounce search by 300 ms and discard cancelled/stale requests.

The bundled snapshot contains 69,780 places, including 6,538 in India, derived
from GeoNames `cities5000` and `admin1CodesASCII`. It covers cities above 5,000
population and administrative capitals, not every village or street address.
Attribution and license are in `src/data/GEONAMES-LICENSE.txt`; both clients show
GeoNames attribution. No new API key, Redis service or MongoDB database is needed.

To refresh, download and extract the GeoNames `cities5000.zip` and
`admin1CodesASCII.txt` exports into a temporary directory, then run:

```powershell
node scripts/import-places.mjs C:\path\to\geonames-exports
npm.cmd run build
```

Update the snapshot date in the license notice, review state mappings and run the
city/profile tests before releasing. Backend and website deployment plus an
Android rebuild are required for the new onboarding field.

# Security Release Notes

Sessions are now stored server-side with hashed rotating refresh tokens. Legacy
stateless sessions require a one-time sign-in after this release. Logout revokes
the current session; `/auth/logout-all` revokes every session for the account.
Android stores credentials using an Android Keystore AES-GCM key.

Email verification is atomic and limited to five attempts, ten sends per recipient
per UTC day, and a 45-second recipient cooldown. `EMAIL_DAILY_SEND_LIMIT` applies
across the configured provider, including transactional payment emails. Set it to
280 for a 300-email Brevo plan or 90 for a 100-email Resend plan. No automatic
provider retry is made after an ambiguous send failure.

Voice notes are limited to 60 seconds by default, with 600 uploaded seconds per
UTC day for free accounts and 1800 for Premium. Actual duration is parsed on the
server. Failed or ambiguous paid requests still count against the voice budget.
Updated Android clients send stable request IDs; completed duplicate requests
replay the result without calling speech or AI again. Ambiguous paid failures stay
claimed: inspect chat history rather than automatically sending the recording again.

Deploy the memory-service update before this backend. Account deletion first blocks
sessions and waits for active authenticated writes, then blocks/drains memory writes
and repeatedly deletes batches until every scope is confirmed empty. Failed cleanup
does not report success and can be retried from `/account/delete`. The memory service
must remain a single process/replica until its per-user write barrier is distributed.
Deletion does not cancel Google Play or Razorpay renewals, erase payment-provider
records, or immediately remove existing backups. Publish accurate retention periods
and monitor successful deletion requests and backup expiry before broad rollout.

### Browser Google sign-in hardening (Android 32)

`/auth/google/start` requires the fixed mobile redirect and an S256 `codeChallenge`.
The browser callback requires a matching HttpOnly/SameSite cookie, signed bounded
state and Google's returned nonce. Google's code exchange also uses server-side
PKCE. The two-minute mobile code is bound to the app's challenge; redemption
requires `codeVerifier` and is atomic. Missing or incorrect verifiers do not consume
the code. Legacy unbound codes cannot be redeemed. Native ID-token sign-in and
email OTP are unchanged; older browser-fallback clients must update to Android 32.
The app no longer accepts raw access/refresh tokens from deep links. Request logs
omit query strings, including OAuth authorization codes and state.

Account deletion always sends a fresh email code, even for the Play review login.
Reviewers can verify the deletion page without deleting the shared review account.
The page uses per-response CSP nonces, disallows embedding, and links to privacy
and support@merigf.com. It retains typed DELETE confirmation.

Reference: https://www.rfc-editor.org/rfc/rfc7636 and
https://developers.google.com/identity/openid-connect/openid-connect

`GOOGLE_WEB_CLIENT_ID` optionally authorizes a separate, explicitly configured
web ID-token audience for the website/deletion page. Set the website's public
`GOOGLE_CLIENT_ID` to this same value. The deletion page prefers the web client;
native sign-in and the server OAuth redirect flow retain the existing
`GOOGLE_CLIENT_ID` and secret. Register merigf.com and api.merigf.com as JavaScript
origins on the web client. Unrelated OAuth audiences remain rejected.
# Meri GF Backend

Backend API foundation for Meri GF, an AI companion website.

## Current Phase

The backend now includes the foundation plus the first app-facing API surface:

- TypeScript/Fastify server with MongoDB health checks
- Email confirmation codes sent through Brevo or Resend
- Google OAuth for the Android app deep link flow
- JWT-style access/refresh tokens signed with `JWT_SECRET`
- Authenticated profile, conversation, and message routes
- MongoDB-backed chat history with an OpenAI-compatible AI provider fallback
- Long-term companion memory through optional Mem0/Qdrant service with MongoDB fallback
- Sarvam-backed voice chat that transcribes user audio and returns Eva's reply as speech
- Razorpay subscription checkout for the monthly Eva Premium plan
- Backend safety guardrails for explicit/unsafe AI content and an authenticated report endpoint
- Proactive daily companion messages: users silent for `PROACTIVE_INACTIVITY_HOURS` get one AI-written check-in per day, stored in the chat and delivered as an FCM push
- Each account gets 10 free user messages across all companions (text and voice share the same allowance). `MESSAGE_LIMIT_ENABLED=true` enforces `FREE_MESSAGE_LIMIT=10` on the server; verified active Premium accounts bypass the quota. Failed AI replies restore their reserved slot. Setting the flag to `false` is an explicit development override, not a Premium entitlement.
- Dual payment providers: Razorpay checkout plus Google Play Billing purchases verified through the Play Developer API
- Age gate: users share their date of birth once; known minors are blocked from chatting (`AGE_RESTRICTED`, minimum age via `MINIMUM_USER_AGE`). Raw DOB is stored on the user record only, never sent to the AI prompt
- Editable profile: PUT /api/v1/profile updates display name, preferred name, occupation and date of birth

## Local Development

```bash
npm install
cp .env.example .env
docker compose up -d mongodb
npm run dev
```

The example env uses `PORT=3000` because that is the common Coolify/Railpack port. If your Next.js frontend is also running locally on `3000`, change the backend `PORT` in `.env` to `4000`.

## Useful Commands

```bash
npm run dev
npm run build
npm run typecheck
npm run lint
npm test
```

## Health Check

```text
GET /api/v1/health
```

The health response includes API uptime and MongoDB connectivity status.

## App Endpoints

```text
POST /api/v1/auth/email/start
POST /api/v1/auth/email/verify
GET  /api/v1/auth/google/start?redirectUri=ai-companion://auth/google
GET  /api/v1/auth/google/callback
POST /api/v1/auth/google/mobile/exchange
POST /api/v1/auth/google
POST /api/v1/auth/refresh
GET  /api/v1/auth/me

GET  /api/v1/profile
PUT  /api/v1/profile

GET  /api/v1/subscriptions/plan
GET  /api/v1/subscriptions/me
POST /api/v1/subscriptions/checkout
POST /api/v1/subscriptions/sync
POST /api/v1/subscriptions/google/verify

GET  /api/v1/conversations
POST /api/v1/conversations
GET  /api/v1/conversations/:conversationId/messages
POST /api/v1/conversations/:conversationId/messages

POST /api/v1/devices
DELETE /api/v1/devices/:token

POST /api/v1/voice/chat

POST /api/v1/reports

GET  /account/delete
POST /api/v1/account-deletion/email/start
POST /api/v1/account-deletion/email/verify
POST /api/v1/account-deletion/google/verify
POST /api/v1/account-deletion/confirm
```

Voice flow:

```text
Android microphone -> POST /api/v1/voice/chat -> Sarvam STT -> AI chat provider
-> MongoDB conversation history -> Sarvam TTS -> Android audio playback
```

Memory flow:

```text
User text or voice transcript -> candidate memory filter
-> Mem0/Qdrant memory service when MEMORY_SERVICE_ENABLED=true
-> MongoDB memory fallback if the memory service is unavailable
-> semantic retrieval before the next AI reply
-> Eva replies with relevant long-term context
```

Proactive message flow:

```text
Android registers its FCM token via POST /api/v1/devices after sign-in
-> in-process job scans every PROACTIVE_SCAN_INTERVAL_MINUTES
-> users whose latest conversation is silent for PROACTIVE_INACTIVITY_HOURS
   and who have not been pinged for PROACTIVE_DAILY_LIMIT_HOURS are eligible
-> AI writes a short personal check-in (persona + memories + recent chat, language-matched)
-> message is stored in the conversation and sent as a high-priority FCM data push
-> Android shows the notification; tapping it opens that conversation

Push delivery needs FCM_SERVICE_ACCOUNT_JSON (or FCM_SERVICE_ACCOUNT_B64) from
Firebase console > Project settings > Service accounts. Without it, check-ins are
still stored in the chat history but no push is sent.

Subscription confirmation delivery also requires the same server-only
`PAYMENT_CONFIRMATION_TOKEN` as the subscription worker. The worker calls
`POST /internal/payment-confirmation`; this is not a Google Play credential.
Google Play verification still uses the `GOOGLE_PLAY_*` variables below.
```

Free quota and payments flow:

```text
Every user message (text or voice) consumes one free slot atomically
-> premium users (Razorpay or Google Play entitlement active) bypass the quota
-> at FREE_MESSAGE_LIMIT the API replies 402 MESSAGE_LIMIT_REACHED
-> the app opens the paywall; /api/v1/subscriptions/me returns usage counts
   so the app can show "N free messages left" right after sign-in

Razorpay: POST /subscriptions/checkout -> Razorpay web checkout -> /sync verifies
Google Play: Play Billing purchase -> POST /subscriptions/google/verify verifies
the token through the Play Developer API (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) and
stores the entitlement; /sync re-verifies it so renewals and expiries stay fresh

Memories are shared across all companions: writes go to the shared
`eva_user_profile` agent and every companion searches that pool.
```

The free default is `EMBEDDING_PROVIDER=local-hash`. It runs in this backend and
does not need OpenAI, Voyage, Jina, or any other paid embedding API. It is lighter
than a real embedding model, but it is good enough to start storing and retrieving
personal companion memories without adding another bill.

For Coolify MongoDB, keep `MEMORY_SEARCH_MODE=local`. This stores embeddings in
MongoDB and computes cosine similarity inside the API, which works with a normal
MongoDB container.

If you deployed the separate AI Companion Memory Service, set
`MEMORY_SERVICE_ENABLED=true`, `MEMORY_SERVICE_URL`, and `MEMORY_SERVICE_API_KEY`
in this backend. The backend sends the same `X-Memory-Key` header that Swagger
uses for the memory service.

Use `MEMORY_SEARCH_MODE=mongodb-vector` only when your MongoDB deployment supports
MongoDB Vector Search through Atlas or a self-managed/local deployment with
`mongot`. You must create a vector search index named by
`MEMORY_VECTOR_INDEX_NAME` on the `memories.embedding` field before enabling it.

Subscription flow:

```text
Android Premium screen -> POST /api/v1/subscriptions/checkout
-> Backend creates Razorpay subscription for plan_TRv3HKpujDyFoS
-> Android opens Razorpay hosted short_url
-> User authorises recurring payment
-> Android resumes and calls POST /api/v1/subscriptions/sync
-> Backend fetches the latest Razorpay status and stores it in MongoDB
```

Safety/reporting flow:

```text
User prompt -> backend guardrail classifier blocks explicit/unsafe requests before LLM
-> AI provider receives safety/persona/language instructions
-> suspicious generated replies are replaced locally instead of making extra calls
-> Android "Report reply" menu -> POST /api/v1/reports -> MongoDB reports collection
```

Account deletion flow:

```text
Public web URL /account/delete
-> existing user verifies ownership with email OTP or Google Sign-In
-> backend issues a short-lived account deletion token
-> user types DELETE and confirms
-> backend deletes profile, chats, messages, local memories, reports, OTP records,
   mobile auth codes, subscription records, and Mem0/Qdrant memories when configured
```

Use this URL in Google Play Console Data safety account deletion:

```text
https://api.merigf.com/account/delete
```

For Android Google sign-in, add the backend callback URL to Google Cloud as an authorized redirect URI:

```text
https://your-backend-domain.com/api/v1/auth/google/callback
```

## Coolify

If you use Railpack, set the app port to the same value as `PORT`. The current example uses:

```env
PORT=3000
HOST=0.0.0.0
```

Minimum runtime variables for the container to start:

```env
NODE_ENV=production
PORT=3000
HOST=0.0.0.0
MONGODB_URI=your-coolify-or-atlas-mongodb-uri
MONGODB_DATABASE=meri_gf
JWT_SECRET=your-long-random-production-secret
ACCOUNT_DELETION_TOKEN_TTL=10m
CORS_ORIGIN=https://your-frontend-domain.com

# Sarvam voice
SARVAM_API_KEY=your-sarvam-api-key
SARVAM_API_BASE_URL=https://api.sarvam.ai
SARVAM_STT_MODEL=saaras:v3
SARVAM_STT_MODE=transcribe
SARVAM_STT_LANGUAGE_CODE=unknown
SARVAM_TTS_MODEL=bulbul:v3
SARVAM_TTS_LANGUAGE_CODE=hi-IN
SARVAM_TTS_SPEAKER=priya
SARVAM_TTS_SAMPLE_RATE=24000
SARVAM_TTS_CODEC=wav
SARVAM_TTS_PACE=1

# AI chat provider
AI_PROVIDER=openai-compatible
AI_API_BASE_URL=https://api.deepseek.com
AI_API_KEY=your-deepseek-api-key
AI_MODEL=deepseek-v4-flash
AI_HISTORY_MESSAGES=8
AI_MAX_OUTPUT_TOKENS=190
AI_REPLY_RETRY_ENABLED=false

# Free embeddings and long-term memory
# local-hash needs no API key. Keep local memory search for normal Coolify MongoDB.
EMBEDDING_PROVIDER=local-hash
EMBEDDING_API_BASE_URL=
EMBEDDING_API_KEY=
EMBEDDING_MODEL=local-hash-v1

# External Mem0 + Qdrant memory service
MEMORY_SERVICE_ENABLED=true
MEMORY_SERVICE_URL=https://your-memory-service-domain.com
MEMORY_SERVICE_API_KEY=your-memory-service-api-key
MEMORY_SERVICE_TIMEOUT_MS=4500

MEMORY_ENABLED=true
MEMORY_SEARCH_MODE=local
MEMORY_VECTOR_INDEX_NAME=eva_memory_vector_index
MEMORY_VECTOR_NUM_CANDIDATES=80
MEMORY_MAX_LOCAL_CANDIDATES=200
MEMORY_MIN_CONTENT_LENGTH=12
TOP_K_MEMORIES=5
MEMORY_SIMILARITY_THRESHOLD=0.72

# Razorpay subscriptions
RAZORPAY_KEY_ID=your-razorpay-key-id
RAZORPAY_KEY_SECRET=your-razorpay-key-secret
RAZORPAY_SUBSCRIPTION_PLAN_ID=plan_TRv3HKpujDyFoS
RAZORPAY_SUBSCRIPTION_PLAN_NAME=Eva Premium Monthly
RAZORPAY_SUBSCRIPTION_AMOUNT=49900
RAZORPAY_SUBSCRIPTION_CURRENCY=INR
RAZORPAY_SUBSCRIPTION_TOTAL_COUNT=120
```

Do not use `localhost` for `MONGODB_URI` in Coolify unless MongoDB is running inside the same container.

When `MEMORY_SERVICE_ENABLED=true`, the backend searches and writes the external Mem0/Qdrant service first. If that service times out or fails, the backend falls back to the built-in MongoDB memory flow so chat replies keep working.

### Email Provider

Set `EMAIL_PROVIDER=brevo`, `BREVO_API_KEY`, `BREVO_FROM_EMAIL`, and
`BREVO_FROM_NAME=Eva` on the core API only. Authenticate the sender domain and
activate the sender in Brevo before switching. These settings cover login codes,
account-deletion codes, and payment confirmations; no mobile rebuild is needed.
Keep `RESEND_API_KEY` and `RESEND_FROM_EMAIL` for rollback by setting
`EMAIL_PROVIDER=resend` and redeploying. Resend remains the default when the
provider setting is absent. Provider errors and timeouts do not automatically
retry through another provider, which could send duplicate or delayed codes.
Never store provider keys in the web frontend or Android app.

## Push Notification Configuration

Saving proactive messages and delivering notifications are separate operations.
Normal text and voice chat routes also send a `kind=reply` push after the assistant
message is persisted. Firebase failures do not fail the chat response; delivery
acceptance and error codes are recorded in the assistant message's metadata.
Configure `FCM_SERVICE_ACCOUNT_JSON` (or `FCM_SERVICE_ACCOUNT_B64`) on the core API
as a runtime-only secret. For the current Android app, use a Firebase Admin
service account from Firebase project `ai-companion-6ab69`, not the Google Play
API project `ai-companion-505816`. The Android `google-services.json` is client
configuration and is not an Admin credential. Never commit private-key JSON files.

FCM payloads include notification and data fields: Android displays background
notifications and preserves conversation navigation; the foreground app refreshes
a visible chat instead. Logs and proactive message metadata include push acceptance
counts and sanitized error codes, including `fcm/not-configured`. Acceptance by FCM
does not guarantee display when the user disables the notification channel or
force-stops the app. The Android foreground-suppression fix requires a new build.

Run `npm run check:push` inside the configured backend container to authenticate
with Google and validate notification payloads against up to 20 recently registered
Android device tokens. This is a Firebase dry run: no notification is delivered,
no tokens are modified, and output includes only counts and sanitized error codes.

## Private Media Storage

Voice recordings and generated voice replies are stored in SeaweedFS through
its S3 gateway when `MEDIA_STORAGE_ENABLED=true`. MongoDB contains owner records
and media references, not the binary files. Older audio was not persisted by the
backend and cannot be recovered from transcripts. Existing clients still receive
the voice reply's base64 data, so the server rollout does not require an app rebuild.

Configure the `MEDIA_S3_*` settings from `.env.example` as Coolify runtime-only
variables. Use the private Docker endpoint and keep the bucket non-public. The
backend verifies/creates the bucket during startup; invalid credentials or an
unreachable enabled store fail startup rather than silently losing media.

After building, run `npm run check:media-storage` inside the configured backend
container to verify private upload, read, and deletion with a temporary object.
This check does not read or modify any user's files.

`npm run check:media-references` performs a read-only MongoDB audit of the most
recent 100 message media references, checking their paths, ownership, MIME types,
and sizes, then reloads the newest attachment from S3. It prints only aggregate
counts and pass/fail status, never chat text, media contents, or user identifiers.
Add `-- --fixture` to also verify saving a temporary media/message pair in MongoDB
and reloading its bytes from SeaweedFS. It uses fresh IDs unrelated to real users
and removes its records and file afterward.
Both immediate voice responses and reloaded message history include canonical
`/api/v1/media/:id` references. Upload an image first, then send its `mediaId` with
a text message to attach it to the conversation; client-supplied external paths
are never accepted. This persists the attachment but does not add AI vision.

`POST /api/v1/media` accepts PNG/JPEG/WebP images as `{ base64, mimeType }` with a
10 MiB default decoded limit. `GET /api/v1/media/:id` streams media only to its
authenticated owner; `DELETE /api/v1/media/:id` removes it. Message history returns
media references for stored voice messages. Clients must send their authorization
header when loading those paths; never expose the S3 key or credentials to clients.
Account deletion removes stored media before removing account records.

Use npm 10.9.4 and `npm ci` for reproducible builds. Preserve the SeaweedFS data
volume and arrange encrypted off-server backups; a persistent Docker volume
protects against container replacement, not host disk failure. Image upload and
historical voice playback UI are separate client features; existing static
companion pictures and Google-hosted profile pictures are not migrated automatically.

## City Search And Onboarding

Authenticated `GET /api/v1/places?q=Meerut` returns at most eight canonical city
suggestions with stable GeoNames IDs, country codes and supported Indian billing
states. Search uses a bundled prefix index, not a paid API or a MongoDB collection.
Queries are limited to 2-80 characters and 60 requests per minute per client IP.
There is no external per-request charge, but hosting resources and abuse limits
still apply.

Onboarding submits `currentPlaceId` and the explicit `useLocationForBilling`
checkbox through `PUT /api/v1/profile`. The backend resolves the ID itself and
stores the current location in `user_profile_metadata`. Shared memory identifies
it as the current city, never the birthplace. Billing details remain separate:
only a supported Indian state and an enabled checkbox update the billing address.
Existing users and profile updates without a city remain compatible.

`GET /api/v1/profile/billing-address` and `PUT /api/v1/profile/billing-address`
read/write only the authenticated account. Android retains a device cache and
restores the confirmed account state at sign-in. The website and Android signup
forms debounce search by 300 ms and discard cancelled/stale requests.

The bundled snapshot contains 69,780 places, including 6,538 in India, derived
from GeoNames `cities5000` and `admin1CodesASCII`. It covers cities above 5,000
population and administrative capitals, not every village or street address.
Attribution and license are in `src/data/GEONAMES-LICENSE.txt`; both clients show
GeoNames attribution. No new API key, Redis service or MongoDB database is needed.

To refresh, download and extract the GeoNames `cities5000.zip` and
`admin1CodesASCII.txt` exports into a temporary directory, then run:

```powershell
node scripts/import-places.mjs C:\path\to\geonames-exports
npm.cmd run build
```

Update the snapshot date in the license notice, review state mappings and run the
city/profile tests before releasing. Backend and website deployment plus an
Android rebuild are required for the new onboarding field.

# Security Release Notes

Sessions are now stored server-side with hashed rotating refresh tokens. Legacy
stateless sessions require a one-time sign-in after this release. Logout revokes
the current session; `/auth/logout-all` revokes every session for the account.
Android stores credentials using an Android Keystore AES-GCM key.

Email verification is atomic and limited to five attempts, ten sends per recipient
per UTC day, and a 45-second recipient cooldown. `EMAIL_DAILY_SEND_LIMIT` applies
across the configured provider, including transactional payment emails. Set it to
280 for a 300-email Brevo plan or 90 for a 100-email Resend plan. No automatic
provider retry is made after an ambiguous send failure.

Voice notes are limited to 60 seconds by default, with 600 uploaded seconds per
UTC day for free accounts and 1800 for Premium. Actual duration is parsed on the
server. Failed or ambiguous paid requests still count against the voice budget.
Updated Android clients send stable request IDs; completed duplicate requests
replay the result without calling speech or AI again. Ambiguous paid failures stay
claimed: inspect chat history rather than automatically sending the recording again.

Deploy the memory-service update before this backend. Account deletion first blocks
sessions and waits for active authenticated writes, then blocks/drains memory writes
and repeatedly deletes batches until every scope is confirmed empty. Failed cleanup
does not report success and can be retried from `/account/delete`. The memory service
must remain a single process/replica until its per-user write barrier is distributed.
Deletion does not cancel Google Play or Razorpay renewals, erase payment-provider
records, or immediately remove existing backups. Publish accurate retention periods
and monitor successful deletion requests and backup expiry before broad rollout.

### Browser Google sign-in hardening (Android 32)

`/auth/google/start` requires the fixed mobile redirect and an S256 `codeChallenge`.
The browser callback requires a matching HttpOnly/SameSite cookie, signed bounded
state and Google's returned nonce. Google's code exchange also uses server-side
PKCE. The two-minute mobile code is bound to the app's challenge; redemption
requires `codeVerifier` and is atomic. Missing or incorrect verifiers do not consume
the code. Legacy unbound codes cannot be redeemed. Native ID-token sign-in and
email OTP are unchanged; older browser-fallback clients must update to Android 32.
The app no longer accepts raw access/refresh tokens from deep links. Request logs
omit query strings, including OAuth authorization codes and state.

Account deletion always sends a fresh email code, even for the Play review login.
Reviewers can verify the deletion page without deleting the shared review account.
The page uses per-response CSP nonces, disallows embedding, and links to privacy
and support@merigf.com. It retains typed DELETE confirmation.

Reference: https://www.rfc-editor.org/rfc/rfc7636 and
https://developers.google.com/identity/openid-connect/openid-connect

`GOOGLE_WEB_CLIENT_ID` optionally authorizes a separate, explicitly configured
web ID-token audience for the website/deletion page. Set the website's public
`GOOGLE_CLIENT_ID` to this same value. The deletion page prefers the web client;
native sign-in and the server OAuth redirect flow retain the existing
`GOOGLE_CLIENT_ID` and secret. Register merigf.com and api.merigf.com as JavaScript
origins on the web client. Unrelated OAuth audiences remain rejected.
