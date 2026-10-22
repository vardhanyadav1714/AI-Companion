# Companion voices

Bulbul v3 speaker assignment is owned by the backend:

| Companion | Speaker |
| --- | --- |
| Eva | priya |
| Riya | simran |
| Mira | neha |
| Aria | shreya |
| Sera | pooja |
| Nova | ishita |

Custom companions use `SARVAM_TTS_SPEAKER` (default `priya`), regardless of
their name, portrait or user-written prompt. Assignments remain stable between
messages. The resolved companion ID, not a client-supplied speaker, selects the
voice. Changing a companion's chat style does not change their voice identity.

The existing provider, language, pace, output codec, speech quotas and stored
audio playback are unchanged. A new reply uses one TTS request, not multiple
voice auditions. Existing saved recordings retain their original voice.

The mapping applies only to `bulbul:v3`. Other configured models retain the
configured speaker, since model versions use different speaker catalogs.
OpenAI fallback-provider configuration is unaffected.

Speaker compatibility reference (checked 2026-10-22):
https://docs.sarvam.ai/api-reference/text-to-speech/convert

These are distinct supported voices, not a verified ranking of voice quality.
Listen to Hindi/Hinglish and English samples before production acceptance.
