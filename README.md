# Meri GF Backend

Backend API foundation for Meri GF, an AI companion website.

## Current Phase

Phase 2 is intentionally limited to the backend foundation:

- TypeScript project setup
- Fastify server
- Environment validation
- MongoDB connection
- Health endpoint
- Security plugins
- Centralized error handling
- Docker/Coolify-ready production image

Auth, conversations, AI providers, memory, streaming, and tests are planned for later phases.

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
