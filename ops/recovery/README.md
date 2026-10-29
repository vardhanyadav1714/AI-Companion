# Eva private recovery worker

Runs on the existing application server with no public domain, published host port,
or additional paid server. Private S3 and Qdrant data is backed up to the private,
encrypted B2 backup bucket under `eva-recovery/v1/`.

The worker keeps two committed media/vector generations. MongoDB's separate
Coolify schedules keep two local and two current B2 archives per database.
Noncurrent B2 versions remain billable until the bucket's one-day lifecycle runs.

## Budget and schedules

The operator's monthly budget is INR 60–70. The saved B2 caps are USD 0.02/day for
storage and USD 0.00/day for downloads, with email alerts. These are daily caps,
not a fixed monthly plan or a guarantee covering taxes, FX or card fees.

`B2_MAX_RETAINED_BYTES=90000000000` bounds the worker's projected bucket usage,
including all versions and the next generation. Existing MongoDB uploads are
also covered by B2's account-level cap. A new generation is refused if its
temporary space would exceed this budget; previous backups are preserved.
This is a total retained-backup budget, not 90 GB for each source or copy.

Large restore checks require a download-budget review. The automatic check
refuses to download more than 650 MB plus the backup snapshot readback, to leave
headroom within the console's 1 GB daily download allowance. No cap is raised
automatically.

Use a daily Coolify task in the recovery container:

```
node /app/recovery.mjs --backup
```

Use a separate restore-check task after the backup finishes:

```
node /app/recovery.mjs --restore-check
```

Both commands wait for the same server process's completion record and exit
nonzero on errors or overlap. A successful schedule execution means the job
completed, rather than merely that a request was queued.

## Deletions and recovery

Enable `RECOVERY_DELETION_JOURNAL_REQUIRED=true` on the core only after the worker
is healthy and its protected API works. Set `RECOVERY_SERVICE_URL` to its private
Docker address and `RECOVERY_SERVICE_KEY` to the worker's runtime auth token.
The core blocks new sessions, revokes existing sessions and durably journals the
user ID before external or database cleanup. The journal is acknowledged only
after B2 write and readback succeed. No email, message or audio is stored in it.

Before attaching any application or worker to restored data:

1. Restore MongoDB, media and Qdrant into private isolated targets. Use the same
   Qdrant minor version as the recorded snapshot, or a compatible next minor.
2. Retrieve the latest independent deletion journal from the worker's protected
   `/deletions` endpoint. Do not rely on a journal embedded in an older dump.
3. Remove journaled users and all owned records from restored core MongoDB.
   Remove their media prefixes and filter their `user_id` from restored Qdrant.
   Revoke all restored login sessions and push registrations before promotion.
4. Verify zero remaining owned records, media and vector points. Reconcile any
   deletions received during the restore before allowing new traffic.
5. Reconcile billing with payment providers and verify service configuration,
   credentials, health and application compatibility before promotion.

`replay-mongo.js` is an isolated QA verifier: it intentionally requires the
recorded QA deletion to have existed in the old dump. Do not run it against
production. Financial provider records and historical backups have separate
retention; this process does not promise immediate erasure of those records.

The restore check creates only `recovery-qa/` S3 objects and a randomly named
`eva_recovery_qa_` Qdrant collection. It compares file hashes and point counts,
adds one synthetic deleted-user marker to that isolated collection, verifies its
removal through deletion replay, and deletes all temporary restored data.

## Validation

```
npm test
npm --prefix ops/recovery test
npm run build
npm run lint
```

The recovery worker has its own Node test runner. Core Vitest tests are scoped
to `src/` and use bounded workers because database suites each start MongoDB.
