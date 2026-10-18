# Content Report Review

This is a private operator workflow, not a public admin API. Run only in a trusted
backend environment using restricted database credentials. Do not export reports
to shared build logs or paste customer messages into chat or public issue trackers.

## Queue

After building, `node dist/commands/review-reports.js list` prints the oldest 50
pending report IDs, categories and dates, plus the total backlog. Reports created
before review statuses existed are included. It does not print chat or profile data.

`node dist/commands/review-reports.js show REPORT_ID` deliberately reveals that
single report and its owned assistant reply for review. It does not fetch the rest
of the conversation. Run this only in a private operator terminal.

## Resolve

Investigate the specific content and fix or restrict the relevant behavior before
marking a valid report reviewed. Acknowledging a report alone is not moderation.

`node dist/commands/review-reports.js resolve REPORT_ID reviewed OPERATOR "Action taken"`

Use `dismissed` instead of `reviewed` for an investigated invalid report, with a
reason. Resolution records an operator, timestamp and note and will not overwrite
an already resolved report. Neither command changes user subscriptions or chats.

## Launch Gate

The owner must assign a named reviewer, an escalation contact and a review cadence
before launch. Prioritize child safety, immediate danger and self-harm reports.
Follow the applicable incident and legal reporting process; do not improvise it.
Monitor backlog growth and aging. This CLI is not an automated alerting or
round-the-clock response service. Do not promise users a response time until the
operating process is actually staffed. Account deletion removes associated reports
through the existing deletion workflow.
