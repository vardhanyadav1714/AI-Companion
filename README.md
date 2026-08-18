# Meri GF Backend

Backend API foundation for Meri GF, an AI companion website.

## Current Phase

The backend now includes the foundation plus the first app-facing API surface:

- TypeScript/Fastify server with MongoDB health checks
- Email confirmation codes sent through Resend
- Google OAuth for the Android app deep link flow
- JWT-style access/refresh tokens signed with `JWT_SECRET`
- Authenticated profile, conversation, and message routes
- MongoDB-backed chat history with an OpenAI-compatible AI provider fallback
- Sarvam-backed voice chat that transcribes user audio and returns Eva's reply as speech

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

GET  /api/v1/conversations
POST /api/v1/conversations
GET  /api/v1/conversations/:conversationId/messages
POST /api/v1/conversations/:conversationId/messages

POST /api/v1/voice/chat
```

Voice flow:

```text
Android microphone -> POST /api/v1/voice/chat -> Sarvam STT -> AI chat provider
-> MongoDB conversation history -> Sarvam TTS -> Android audio playback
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
```

Do not use `localhost` for `MONGODB_URI` in Coolify unless MongoDB is running inside the same container.
