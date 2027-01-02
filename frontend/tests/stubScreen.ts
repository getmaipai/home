/** The test DOM has no layout, so nothing is ever "on screen" to it. The kit's approval cards hold Allow until the end of a cut request
 * was seen; with `visible` true every watched element is reported as seen at once (a screen that shows everything), with false never. */
export function stubScreen(visible = true): () => void {
  const previous = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) { if (visible) this.callback([{ target, isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  } as unknown as typeof IntersectionObserver;
  return () => { globalThis.IntersectionObserver = previous; };
}
