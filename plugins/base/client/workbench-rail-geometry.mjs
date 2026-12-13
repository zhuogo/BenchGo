export const railWidth = 46;
export const rootRadius = 14;
export const outerRadius = 10;
export const gripHeight = 10;
export const gripRadius = 6;
export const gripJoin = 4;
export const frameRadius = 8;

export function railOutline(top, height, grip, width, viewportHeight) {
  const root = railWidth - rootRadius;
  const bottom = top + height;
  const left = railWidth / 2 - 11, right = railWidth / 2 + 11;
  const gripTop = top - gripHeight;
  const crown = grip
    ? `H${right + gripJoin} A${gripJoin},${gripJoin} 0 0 1 ${right},${top - gripJoin}
       V${gripTop + gripRadius} A${gripRadius},${gripRadius} 0 0 0 ${right - gripRadius},${gripTop}
       H${left + gripRadius} A${gripRadius},${gripRadius} 0 0 0 ${left},${gripTop + gripRadius}
       V${top - gripJoin} A${gripJoin},${gripJoin} 0 0 1 ${left - gripJoin},${top}`
    : '';
  const r = frameRadius;
  return `M${railWidth + r},0 A${r},${r} 0 0 0 ${railWidth},${r}
    V${top - rootRadius} A${rootRadius},${rootRadius} 0 0 1 ${root},${top}
    ${crown} H${outerRadius} A${outerRadius},${outerRadius} 0 0 0 0,${top + outerRadius}
    V${bottom - outerRadius} A${outerRadius},${outerRadius} 0 0 0 ${outerRadius},${bottom}
    H${root} A${rootRadius},${rootRadius} 0 0 1 ${railWidth},${bottom + rootRadius}
    V${viewportHeight - r} A${r},${r} 0 0 0 ${railWidth + r},${viewportHeight}
    H${width - r} A${r},${r} 0 0 0 ${width},${viewportHeight - r}
    V${r} A${r},${r} 0 0 0 ${width - r},0 Z`;
}

const circle = (radius, distance) => Math.sqrt(Math.max(0, radius * radius - distance * distance));

// Rasterize the outline at the center of each physical pixel row for the HWND region.
export function railSpans(y, width, height, rail) {
  const strip = rail ? railWidth : 0;
  const edge = Math.min(y, height - y);
  const corner = edge < frameRadius ? frameRadius - circle(frameRadius, frameRadius - edge) : 0;
  let left = strip + corner;
  const right = width - corner;
  if (!rail) return [[left, right]];
  const local = y - rail.top;
  if (local >= 0 && local < rail.height) {
    const near = Math.min(local, rail.height - local);
    left = near < outerRadius ? outerRadius - circle(outerRadius, outerRadius - near) : 0;
  } else {
    const near = local < 0 ? -local : local - rail.height;
    if (near < rootRadius) left = Math.min(left, strip - rootRadius + circle(rootRadius, rootRadius - near));
    if (rail.grip && local < 0 && near < gripHeight) {
      const trim = near > gripHeight - gripRadius ? gripRadius - circle(gripRadius, near - gripHeight + gripRadius) : 0;
      const flare = near < gripJoin ? gripJoin - circle(gripJoin, gripJoin - near) : 0;
      const half = 11 - trim + flare;
      return [[strip / 2 - half, strip / 2 + half], [left, right]];
    }
  }
  return [[left, right]];
}
