# Video Transitions

Start → End keyframe transitions (task 6.1). Routes: `POST /api/videos/transition`,
`GET /api/videos/transition?frameId=|projectId=`, `GET` / `DELETE /api/videos/transition/{id}`.

## Flow (`transition-service.ts`)

1. `POST` body: `{ startFrameId, endFrameId, durationSeconds?: 3 | 5, pacingStyle?, motionCurve?, camera?, notes?, force? }`.
   The two frames may come from different grids of one project; they need a picture, a grid that is
   not generating, and the same aspect ratio.
2. The Video Director (Engine 3, verbatim prompt) plans trajectory, intensity, narrative, video
   prompt, foley prompt and negative prompt. A director failure answers 502 and writes nothing.
3. The motion preset bounds the plan (`motion-plan.ts`): intensity is clamped into the preset's
   range, the curve is the request's or the preset's, camera axes named in the request replace the
   director's. The camera move becomes one sentence appended to the video prompt.
4. A `VideoTransition` row is created with status `generating` and the route answers **202**. A job
   of this process sends both tiles (JPEG data URLs) to `aiRegistry.generateVideo`, re-encodes the
   answer with `normaliseClip`, stores `videos/{id}/transition.mp4` and `poster.jpg`, and sets the row
   to `completed`. Any failure removes the files and sets `failed` with `renderJson.error`.
5. The client polls `GET /api/videos/transition/{id}`.

## Rules

- `renderJson` holds what was rendered (request key, the two source picture URLs, motion, provider,
  model, price, clip size). `directorJson` is the director's raw answer. `foleyPrompt` is kept for
  the sequence stitcher (6.2); `includeFoley` is false, no audio is made here.
- Same request again (same pictures, duration, preset, overrides, notes): the transition that is
  generating or completed is returned with 200 and `reused: true`. `force: true` renders again. A
  failed transition, or a completed one whose file is gone, is not reused.
- `stale: true` when a tile no longer shows the picture the clip was made from. The clip is kept.
- 3 s transitions: the provider renders 5 s (and bills 5 s); the server retimes to 3 s.
- The motion curve reaches the video model as prompt text only; Kling has no curve input.
- Render jobs live in this process (a `Map` on `globalThis`, shared by the route bundles). After a
  restart a `generating` row has no job: once it is older than twice the `video_gen` deadline plus
  60 s it is reported, and stored, as `failed` ("interrupted"). Several server instances would need
  a shared queue.
- `DELETE` answers 409 while generating.
