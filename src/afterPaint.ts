/** Resolves once pending screen changes are painted: for a status shown before a call that blocks the thread. */
export function afterPaint(): Promise<void> {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(resolve, 0));
    else setTimeout(resolve, 0);
  });
}
