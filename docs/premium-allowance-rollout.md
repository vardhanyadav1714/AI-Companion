# Premium allowance rollout

Target allowance across all companions:

- 100 user messages per UTC day, including voice turns.
- 3600 seconds of recorded voice per paid billing cycle.
- 10000 Unicode characters of generated speech per paid billing cycle.
- Text replies continue after generated-speech exhaustion, subject to message limits.
- The existing one lifetime free voice note is unchanged.

## Deployment gates

This changes paid allowances. Do not deploy the backend ahead of the client
disclosures or silently change existing subscribers' promised allowances.
Approve the existing-subscriber transition/notice and effective date first.
This change does not implement per-subscriber grandfathering.

1. Release the compatible website and Android membership displays first.
2. Update subscription descriptions and notify affected subscribers.
3. Coordinate the backend rollout with these production environment settings:

   ```env
   PREMIUM_DAILY_MESSAGE_LIMIT=100
   VOICE_BILLING_PERIOD_SECONDS_PREMIUM=3600
   TTS_BILLING_PERIOD_CHARACTERS_PREMIUM=10000
   ```

   Remove the obsolete `TTS_DAILY_CHARACTERS_PREMIUM` setting. Existing explicit
   Coolify settings override code defaults: pushing code alone does not change
   the existing 200-message or 1800-second settings.
4. Confirm `/subscriptions/me` plan disclosures, boundary rejection, text-only
   fallback, and renewal behavior on a dedicated test account.

Cycle counters use the authoritative billing cycle ID and survive grace-period
extensions. They do not reset at midnight or cancellation. The new speech counter
starts on rollout; prior daily speech usage is not retroactively reconstructed.
Do not roll back to daily speech accounting as a way to reset exhausted usage.

## Cost caveat

INR 200 per user per month is a planning target, not an enforced currency budget.
These limits bound requests, input-audio seconds, and generated characters, not
LLM tokens or provider prices. Existing generation usage logs are not a complete
per-user financial ledger. Reconcile provider invoices and measured per-user costs
before claiming a guaranteed margin; do not silently cut promised access to hit
a spend target. Stored audio playback must remain a media fetch, not regeneration.
