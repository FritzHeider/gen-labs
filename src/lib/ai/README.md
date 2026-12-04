# GridForge Studio V2 AI Library

## Provider request deadline

Every Fal.ai and Replicate call runs under one deadline that covers the request, the body read and
(Replicate) polling: `withProviderDeadline` in `providers/request-timeout.ts`. When it passes, the
fetch is aborted and the adapter throws `AIProviderTimeoutError`, which the failover registry treats
like any other provider failure (circuit count, failed usage row, next provider). A Replicate
prediction that is still running at that point gets one cancel request. For that the prediction id
must be known before the deadline, so the create request's `Prefer: wait` ends 5 s before it (half
the deadline when that is shorter, never less than the API minimum of 1 s). Not covered, because no
id is known: a create request not answered at all by the deadline (network stall), and a deadline
under 2 s, where the 1 s minimum wait leaves no margin. Those are aborted without a cancel request. Defaults: 45 s for
`tile_image`, `tile_inpaint`, `depth_map`, `remove_bg`; 120 s for `upscale_4k`, `foley_audio`; 300 s
for `video_gen`. Override with `AI_PROVIDER_TIMEOUT_MS` (all operations) or
`AI_PROVIDER_TIMEOUT_MS_<OPERATION>` (one, wins). A new adapter method must make its HTTP calls
inside `withProviderDeadline` and pass the signal to `fetch`. The LLM client has no deadline yet.
