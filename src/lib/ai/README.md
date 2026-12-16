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
`tile_image`, `tile_inpaint`, `depth_map`, `remove_bg`; 120 s for `upscale_4k`, `foley_audio`; 600 s
for `video_gen` (a queued render). Override with `AI_PROVIDER_TIMEOUT_MS` (all operations) or
`AI_PROVIDER_TIMEOUT_MS_<OPERATION>` (one, wins). A new adapter method must make its HTTP calls
inside `withProviderDeadline` and pass the signal to `fetch`.

## Video generation (`video_gen`)

- Fal: `fal-ai/kling-video/v1/standard/image-to-video` through the **queue API** (`FAL_QUEUE_BASE_URL`,
  default `https://queue.fal.run`), because a render takes minutes: submit, poll `status_url` every
  `pollIntervalMs` (1 s) until `COMPLETED`, read `response_url`. All of it runs under the one
  `video_gen` deadline; at the deadline a submitted request gets one `PUT cancel_url`. The status,
  result and cancel URLs are only followed on the queue's own origin (the key is sent with them).
  Payload: `prompt`, `image_url`, `tail_image_url` (end frame), `duration` `"5"` | `"10"`,
  `negative_prompt`, `cfg_scale`. Price: $0.045 per second of video.
- Replicate: `kwaivgi/kling-v2.1`, input `start_image`, `end_image`, `mode` (`pro` when an end image
  is sent, `standard` otherwise), `prompt`, `negative_prompt`, `duration` 5 | 10.
- The models render 5 or 10 s only; `GenerateVideoOptions.durationSeconds` under 10 is sent as 5.
- Not confirmed against the services (no keys here): the Replicate field names and price (the model
  page could not be read), the HTTP method of Fal's `cancel_url`, and `data:` URLs as picture inputs.

## LLM request deadline

Each provider attempt of the LLM client (`llm-client.ts`: Gemini, OpenAI, Anthropic, with a
preferred provider moved to the front and providers without a key skipped) runs under its own deadline, covering the request, the body read, JSON
parsing and the schema check. The timer / abort / race code is `withDeadline` in `deadline.ts`, the
same helper `withProviderDeadline` uses. Variable: `LLM_TIMEOUT_MS`, default 90 000 ms, read at
call time; a value that is not a positive integer is ignored. On a timeout the fetch is aborted and
the attempt fails with `LlmRequestTimeoutError` (`request timed out after N ms`), an ordinary
provider failure: the next provider is tried, and when every configured provider failed the client
throws `LlmProvidersFailedError`, which the routes answer with 502. Worst case with every provider
hung: the sum of their deadlines (270 s with three keys and the default), which can exceed a hosting platform's
request limit; lower `LLM_TIMEOUT_MS` there. The 90 s default is an estimate, not measured against
the real providers. The LLM path has no circuit breaker: every call tries the primary first.

Usage rows (`ProviderUsageLog`) of the LLM client: one row per provider attempt. `latencyMs` is
measured per attempt, from before the request to after the body is read and validated (success)
or to the moment the attempt failed (HTTP error, network error, rejected content, timeout).
`estimatedUsd` of a failed row is 0, except when the provider answered 2xx with a usage block and
the content was then rejected (empty, not JSON, schema mismatch): that call was billed, so its cost
is recorded. Prices are the gemini-4-hydrogen / gpt-4o / claude-3-5-sonnet list prices whatever model is configured,
and a success row without a usage block assumes 1000 / 400 tokens (`fix:llm-openai-reasoning-params`).

## Seeds and repeatable tiles

Single-tile regeneration (`src/lib/grids/frame-regenerate.ts`) always chooses the seed on the server,
sends it to the image provider and stores it on the frame: the seed in the request, else the frame's
stored seed when `lockSeed` is set, else a random integer in 0..2147483647.

"Deterministic" here means only that the same prompt, size, model and seed are sent again. Whether
the picture repeats is up to the provider, and it does not repeat across a failover: Fal and
Replicate run different models. Fal reports the seed it used; the Replicate adapter returns the seed
it was given, so a tile first rendered through Replicate without a seed has none stored.


## Upscale request fields

`upscaleTile` sends each model its own field names. Fal `fal-ai/clarity-upscaler`: `image_url`, `upscale_factor`, `prompt`, `negative_prompt`, `guidance_scale`, and `creativity` (denoise) / `resemblance` (ControlNet strength) when the caller sets them. The model has no face-restoration input, so `faceEnhance` is not sent to Fal. Replicate `nightmareai/real-esrgan`: `image`, `scale`, `face_enhance`; these names, and calling the model without a version id, are not confirmed against Replicate's schema.
