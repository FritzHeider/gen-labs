# GridForge Studio V2 AI Library

## Provider request deadline

Every Fal.ai and Replicate call runs under one deadline that covers the request, the body read and
(Replicate) polling: `withProviderDeadline` in `providers/request-timeout.ts`. When it passes, the
fetch is aborted and the adapter throws `AIProviderTimeoutError`, which the failover registry treats
like any other provider failure (circuit count, failed usage row, next provider). A Replicate
prediction that is still running at that point gets one cancel request. Defaults: 45 s for
`tile_image`, `tile_inpaint`, `depth_map`, `remove_bg`; 120 s for `upscale_4k`, `foley_audio`; 300 s
for `video_gen`. Override with `AI_PROVIDER_TIMEOUT_MS` (all operations) or
`AI_PROVIDER_TIMEOUT_MS_<OPERATION>` (one, wins). A new adapter method must make its HTTP calls
inside `withProviderDeadline` and pass the signal to `fetch`. The LLM client has no deadline yet.
