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
