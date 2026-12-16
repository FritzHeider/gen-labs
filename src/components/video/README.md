# Video Components

## TransitionPanel

"Animate to Frame" for one tile. Opened with the tile's film button (`grid-transition-{n}`) or `V`
on a focused tile; the tile is Start Frame [A]. Only one of the five tile panels is open at a time.

- Controls: end frame picker with thumbnails of the grid's other tiles (`transition-end-{n}`),
  motion preset (`transition-preset`), motion curve (`transition-curve`, default "From preset") with
  a graph of the curve (`transition-curve-graph`, `data-curve`), duration (`transition-duration-3` /
  `-5`), director notes (`transition-notes`), `transition-generate`.
- The panel talks to `/api/videos/transition` itself. After a 202 it polls the transition every 2 s
  until it is completed or failed (`transition-status`, `data-status`); polling stops on unmount, and
  a render still running when the panel is reopened is followed again.
- Result: `<video data-testid="transition-player">` (controls, loop, muted, poster), the camera
  sentence, narrative and foley prompt (`transition-camera`, `transition-narrative`,
  `transition-foley`), a download link (`transition-download`), "Render again" (`transition-regenerate`,
  sends `force`), and a note when a tile changed since the render (`transition-stale`).
- Errors of the API and failed renders show in `transition-error`.
- The tile's stored transitions are listed (`transition-item-{id}`, `data-status`); a completed entry
  can be shown in the player, any finished entry deleted (`transition-delete-{id}`).
- A transition changes no tile, so the grid is not locked and undo / redo are not involved.

## SequencePanel (Tasks 6.2 & 9.7)

Multi-Clip Video Sequence Timeline & AI Ambient Foley sequencer (`src/components/video/SequencePanel.tsx`,
backed by `src/lib/videos/sequence-timeline.ts`).

- **Frame Picker & Presets:** Click completed tiles (`sequence-add-frame-{n}`) or use presets
  (`sequence-preset-key-beats` for `1 → 4 → 5 → 9`, `sequence-preset-all`, `sequence-clear`) to
  populate the sequence queue (2–16 keyframes; consecutive duplicates are collapsed automatically).
- **Multi-Track Visual Timeline (`sequence-timeline`):**
  - Reorderable queue pills (`sequence-queue-item-{idx}`) with drag-and-drop plus `sequence-queue-left-{idx}`,
    `sequence-queue-right-{idx}`, and `sequence-queue-remove-{idx}`.
  - 24fps timecode ruler (`sequence-timeline-ruler`), Track V1 proportional clip transition blocks
    (`sequence-clip-{idx}` inside `sequence-timeline-track`), and Track A1 AI Foley lane
    (`sequence-foley-track`) with a 1-click toggle (`sequence-track-foley-toggle`) synchronized with
    `sequence-foley-checkbox` and `sequence-foley-prompt`.
- **Render Progress & Inline MP4 Player:** Submits to `POST /api/videos/sequence`, renders live
  `sequence-progress-bar`, displays `sequence-player` (`<video>`), `sequence-audio-badge`, optional
  `sequence-foley-meta` cost/latency pill, `sequence-stale-badge`, `sequence-rerender`, `sequence-download`,
  and clickable project history (`sequence-history-item-{id}`, `sequence-delete-{id}`).
