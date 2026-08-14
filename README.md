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

The API defaults to `http://localhost:4000`.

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
