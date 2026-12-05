/**
 * Colour the brush panel paints mask strokes in, as RGB. It is white because the inpaint API reads a
 * mask with transparency by alpha and a fully opaque mask by luminance (white = edit): when the user
 * paints over the whole tile the exported PNG has no transparent pixel left, and only a white stroke
 * selects the same pixels under both rules.
 */
export const MASK_STROKE_RGB: readonly [number, number, number] = [255, 255, 255];

/** The stroke colour as a canvas `fillStyle` / `strokeStyle`. */
export const MASK_STROKE_STYLE = `rgb(${MASK_STROKE_RGB.join(", ")})`;
