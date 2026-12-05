# Pinboard Components

## PinboardPanel

Lists the project's completed grids (`GET /api/projects/{projectId}/grids`) with their 9 tiles.

- A click on a tile pins or unpins it; pins carry their order number and may come from several
  grids, at most 9. The order of the pins is the slot order of the new grid.
- "Create Best-Of Grid" is disabled with no pin. It calls `onCreate` with `{ sourceFrameIds, title? }`;
  the page posts that to `POST /api/projects/{projectId}/pinboard-grid` and, on 201, shows the new grid
  and follows its stream. An API error is shown in the panel; pins and the current grid stay.
- "Open" puts a stored grid on the canvas (`openGrid` in `src/app/page.tsx`).
- The list reloads when `refreshKey` changes (the page raises it whenever a generation ends); pins
  whose frame is no longer in a completed grid are dropped.
