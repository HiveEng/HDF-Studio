// Pure layout helpers for the Organize pages grid (kept DOM-free so they can be unit tested).

export interface Box { left: number; top: number; right: number; bottom: number }

/**
 * Where a drop at (x, y) lands in a wrapped grid of page cards: the insertion index (0..n) and
 * which card edge to draw the caret on. Cards are in reading order; rows are found from their tops.
 * Points in the gaps between cards or rows go to the nearest card, so there is no dead space.
 */
export function gridDropTarget(cards: Box[], x: number, y: number): { at: number; card: number; side: "left" | "right" } | null {
  if (!cards.length) return null;
  // Group cards into rows by their top edge.
  const rows: number[][] = [];
  cards.forEach((c, i) => {
    const row = rows[rows.length - 1];
    if (row && Math.abs(cards[row[0]].top - c.top) < 4) row.push(i);
    else rows.push([i]);
  });
  // Below everything appends; above everything goes first.
  const last = cards.length - 1;
  if (y > Math.max(...cards.map((c) => c.bottom))) return { at: cards.length, card: last, side: "right" };
  if (y < Math.min(...cards.map((c) => c.top))) return { at: 0, card: 0, side: "left" };
  // Nearest row by vertical distance (0 when inside the row's band).
  let best = rows[0], bestD = Infinity;
  for (const row of rows) {
    const top = Math.min(...row.map((i) => cards[i].top)), bottom = Math.max(...row.map((i) => cards[i].bottom));
    const d = y < top ? top - y : y > bottom ? y - bottom : 0;
    if (d < bestD) (bestD = d), (best = row);
  }
  // Nearest card in that row by horizontal distance.
  let card = best[0], cd = Infinity;
  for (const i of best) {
    const c = cards[i];
    const d = x < c.left ? c.left - x : x > c.right ? x - c.right : 0;
    if (d < cd) (cd = d), (card = i);
  }
  const c = cards[card];
  const right = x > (c.left + c.right) / 2;
  return { at: right ? card + 1 : card, card, side: right ? "right" : "left" };
}

/** Size of a thumbnail box that fits a page of w x h points inside a size x size square. */
export function fitBox(w: number, h: number, size: number): [number, number] {
  return w >= h ? [size, (size * h) / w] : [(size * w) / h, size];
}

/** Indices the moved pages occupy after moving `pages` to insertion point `at`. */
export function movedRange(pages: number[], at: number): number[] {
  const start = at - pages.filter((p) => p < at).length;
  return pages.map((_, k) => start + k);
}

/** Page groups for a split: `cuts` are the page indexes a new file starts at. */
export function splitGroups(cuts: number[], pageCount: number): number[][] {
  const edges = [0, ...[...new Set(cuts)].filter((c) => c > 0 && c < pageCount).sort((a, b) => a - b), pageCount];
  return edges.slice(0, -1).map((a, k) => Array.from({ length: edges[k + 1] - a }, (_, j) => a + j));
}
