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
GET  /api/v1/auth/me

GET  /api/v1/profile
PUT  /api/v1/profile

GET  /api/v1/conversations
POST /api/v1/conversations
GET  /api/v1/conversations/:conversationId/messages
POST /api/v1/conversations/:conversationId/messages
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
```

Do not use `localhost` for `MONGODB_URI` in Coolify unless MongoDB is running inside the same container.
