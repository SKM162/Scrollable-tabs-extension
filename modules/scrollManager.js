/** @fileoverview Scroll management utilities */

import { SCROLL_CONFIG, SCROLL_SPEED, CLASSES } from './constants.js';

const clampSpeed = (speed) => {
  const n = Number(speed);
  if (!Number.isFinite(n)) return 1;
  return Math.min(SCROLL_SPEED.MAX, Math.max(SCROLL_SPEED.MIN, n));
};

/**
 * Scroll manager class
 */
export class ScrollManager {
  constructor(tabContainer, options = {}) {
    this.tabContainer = tabContainer;
    this.scrollSpeed = clampSpeed(options.scrollSpeed);
    this.onScrollStart = options.onScrollStart || (() => {});
    this.onScrollEnd = options.onScrollEnd || (() => {});

    this.scrollPriorityTimeout = null;
    this.lastScrollLeft = 0;
    this._boundHandleScroll = this._handleScroll.bind(this);
    this._boundHandleWheel = this._handleWheel.bind(this);

    // Wheel scroll batching
    this._pendingDelta = 0;
    this._scrollPending = false;
  }

  /**
   * Initialize scroll listeners
   */
  setup() {
    this.tabContainer.addEventListener('scroll', this._boundHandleScroll);
    this.tabContainer.addEventListener('wheel', this._boundHandleWheel, { passive: false });
    this.lastScrollLeft = this.tabContainer.scrollLeft;
  }

  /**
   * Cleanup scroll listeners
   */
  cleanup() {
    this.tabContainer.removeEventListener('scroll', this._boundHandleScroll);
    this.tabContainer.removeEventListener('wheel', this._boundHandleWheel);
    if (this.scrollPriorityTimeout) {
      clearTimeout(this.scrollPriorityTimeout);
      this.scrollPriorityTimeout = null;
    }
  }

  /**
   * Scroll to first item
   */
  scrollToFirst() {
    this.tabContainer.scrollTo({ left: 0, top: 0, behavior: SCROLL_CONFIG.BEHAVIOR });
  }

  /**
   * Scroll to last item
   */
  scrollToLast() {
    const left = this.tabContainer.scrollWidth - this.tabContainer.clientWidth;
    const top = this.tabContainer.scrollHeight - this.tabContainer.clientHeight;
    this.tabContainer.scrollTo({ 
      left: Math.max(0, left), 
      top: Math.max(0, top), 
      behavior: SCROLL_CONFIG.BEHAVIOR 
    });
  }

  /**
   * Scroll one page back
   */
  scrollPageBack() {
    const w = this.tabContainer.clientWidth;
    const h = this.tabContainer.clientHeight;
    const left = Math.max(0, this.tabContainer.scrollLeft - w);
    const top = Math.max(0, this.tabContainer.scrollTop - h);
    this.tabContainer.scrollTo({ left, top, behavior: SCROLL_CONFIG.BEHAVIOR });
  }

  /**
   * Scroll one page forward
   */
  scrollPageForward() {
    const w = this.tabContainer.clientWidth;
    const h = this.tabContainer.clientHeight;
    const maxLeft = Math.max(0, this.tabContainer.scrollWidth - w);
    const maxTop = Math.max(0, this.tabContainer.scrollHeight - h);
    const left = Math.min(maxLeft, this.tabContainer.scrollLeft + w);
    const top = Math.min(maxTop, this.tabContainer.scrollTop + h);
    this.tabContainer.scrollTo({ left, top, behavior: SCROLL_CONFIG.BEHAVIOR });
  }

  /**
   * Center a tab element in the viewport
   * @param {HTMLElement} tabElement - Tab element to center
   * @param {Function} onComplete - Callback after scroll completes
   */
  centerTab(tabElement, onComplete) {
    const containerWidth = this.tabContainer.offsetWidth;
    const containerHeight = this.tabContainer.offsetHeight;
    const containerScrollWidth = this.tabContainer.scrollWidth;
    const containerScrollHeight = this.tabContainer.scrollHeight;

    const tabRect = tabElement.getBoundingClientRect();
    const containerRect = this.tabContainer.getBoundingClientRect();

    const tabOffsetLeft = tabRect.left - containerRect.left + this.tabContainer.scrollLeft;
    const tabOffsetTop = tabRect.top - containerRect.top + this.tabContainer.scrollTop;
    const tabWidth = tabRect.width;
    const tabHeight = tabRect.height;

    let scrollLeft = tabOffsetLeft - (containerWidth / 2) + (tabWidth / 2);
    const maxScrollLeft = containerScrollWidth - containerWidth;
    scrollLeft = Math.max(0, Math.min(scrollLeft, maxScrollLeft));

    let scrollTop = this.tabContainer.scrollTop;
    const tabTop = tabOffsetTop;
    const tabBottom = tabTop + tabHeight;
    const visibleTop = scrollTop;
    const visibleBottom = scrollTop + containerHeight;

    if (tabTop < visibleTop) {
      scrollTop = tabTop - 10;
    } else if (tabBottom > visibleBottom) {
      scrollTop = tabBottom - containerHeight + 10;
    }

    const maxScrollTop = containerScrollHeight - containerHeight;
    scrollTop = Math.max(0, Math.min(scrollTop, maxScrollTop));

    const currentScrollLeft = this.tabContainer.scrollLeft;
    const currentScrollTop = this.tabContainer.scrollTop;

    if (Math.abs(currentScrollLeft - scrollLeft) > 5 || Math.abs(currentScrollTop - scrollTop) > 5) {
      this.tabContainer.scrollTo({
        left: scrollLeft,
        top: scrollTop,
        behavior: SCROLL_CONFIG.BEHAVIOR
      });

      setTimeout(() => {
        onComplete?.();
      }, 350);
    } else {
      onComplete?.();
    }
  }

  /**
   * Scroll just enough to bring a tab fully into view (used for keyboard
   * navigation, where re-centering on every key press would feel jumpy).
   * @param {HTMLElement} tabElement
   */
  ensureVisible(tabElement) {
    if (!tabElement) return;
    const margin = 24;
    const c = this.tabContainer.getBoundingClientRect();
    const r = tabElement.getBoundingClientRect();
    if (r.width === 0) return; // hidden (collapsed section)
    let dx = 0;
    if (r.left < c.left + margin) dx = r.left - c.left - margin;
    else if (r.right > c.right - margin) dx = r.right - c.right + margin;
    if (dx) this.tabContainer.scrollBy({ left: dx, behavior: SCROLL_CONFIG.BEHAVIOR });
  }

  /**
   * Set scrolling priority (suppress hover updates during scroll)
   */
  setScrollingPriority() {
    this.tabContainer.classList.add(CLASSES.IS_SCROLLING);
    this.onScrollStart();
    
    if (this.scrollPriorityTimeout) {
      clearTimeout(this.scrollPriorityTimeout);
    }
    
    this.scrollPriorityTimeout = setTimeout(() => {
      this.tabContainer.classList.remove(CLASSES.IS_SCROLLING);
      this.onScrollEnd();
      this.scrollPriorityTimeout = null;
    }, SCROLL_CONFIG.PRIORITY_MS);
  }

  /**
   * Check if currently scrolling
   * @returns {boolean}
   */
  isScrolling() {
    return this.tabContainer.classList.contains(CLASSES.IS_SCROLLING);
  }

  /**
   * Update scroll speed setting
   * @param {number} speed - New scroll speed
   */
  updateScrollSpeed(speed) {
    this.scrollSpeed = clampSpeed(speed);
  }

  _handleScroll() {
    // NOTE: do not call setScrollingPriority() here. 'scroll' also fires for
    // programmatic scrolls (centering, anchor restore, scrollLeft being clamped
    // after a tab is removed), and the is-scrolling class disables pointer
    // events on every tab - which silently swallowed clicks on the dropdown /
    // "Close" button right after those scrolls. Only real wheel input sets it.
    const currentScrollLeft = this.tabContainer.scrollLeft;
    const maxScroll = this.tabContainer.scrollWidth - this.tabContainer.offsetWidth;
    
    if ((currentScrollLeft <= 0 && this.lastScrollLeft <= 0) ||
        (currentScrollLeft >= maxScroll && this.lastScrollLeft >= maxScroll)) {
      this.lastScrollLeft = currentScrollLeft;
      return;
    }
    this.lastScrollLeft = currentScrollLeft;
  }

  _handleWheel(e) {
    e.preventDefault();
    this.setScrollingPriority();
    
    // Horizontal trackpad gestures are already pixel-precise; a vertical wheel
    // is turned into horizontal movement and amplified so a notch moves a few
    // tabs. (Previously both were multiplied by speed * 5, and with the old 5.0
    // default speed one wheel notch flew ~2500px across the strip.)
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    let delta = horizontal ? e.deltaX : e.deltaY * SCROLL_CONFIG.WHEEL_MULTIPLIER;
    if (e.deltaMode === 1) delta *= SCROLL_CONFIG.LINE_HEIGHT_PX;           // lines
    else if (e.deltaMode === 2) delta *= this.tabContainer.clientWidth;     // pages

    // Accumulate delta for smooth batching
    this._pendingDelta = (this._pendingDelta || 0) + delta * this.scrollSpeed;
    
    // Schedule scroll update
    if (!this._scrollPending) {
      this._scrollPending = true;
      requestAnimationFrame(() => {
        this._scrollPending = false;
        if (this._pendingDelta) {
          this.tabContainer.scrollLeft += this._pendingDelta;
          this._pendingDelta = 0;
        }
      });
    }
  }
}

/**
 * Layout position of a tab inside the strip's scrollable content. Uses offsets
 * rather than getBoundingClientRect(), which would include the fade-in scale and
 * hover transforms and nudge the strip by a pixel or two.
 * @returns {{left: number, width: number}} width is 0 inside a collapsed section
 */
function contentPosition(el, container) {
  let left = 0;
  for (let node = el; node && node !== container; node = node.offsetParent) {
    left += node.offsetLeft;
    if (node !== el) left += node.clientLeft; // offsetLeft excludes the parent's border
  }
  return { left, width: el.offsetWidth };
}

/**
 * Tabs that kept their place relative to each other: the longest run of ids in
 * the same order before and after. Whatever is left out was moved.
 * @param {string[]} ids - ids in their new order
 * @param {Map<string, number>} oldIndex - id -> index before
 * @returns {Set<string>}
 */
function findUnmoved(ids, oldIndex) {
  const known = ids.filter(id => oldIndex.has(id));
  const tails = []; // tails[n]: position in `known` ending the best run of length n + 1
  const previous = new Array(known.length).fill(-1);
  known.forEach((id, i) => {
    const value = oldIndex.get(id);
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (oldIndex.get(known[tails[mid]]) < value) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) previous[i] = tails[lo - 1];
    tails[lo] = i;
  });
  const unmoved = new Set();
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) unmoved.add(known[i]);
  return unmoved;
}

/**
 * Remember where every tab sits, so the view can be kept still across a re-render
 * @param {HTMLElement} container - Scrollable container
 * @returns {{tabs: {id: string, left: number, width: number}[], scrollLeft: number, scrollTop: number, viewWidth: number}}
 */
export function saveScrollAnchor(container) {
  return {
    tabs: Array.from(container.querySelectorAll('[data-tab-id]'), el => ({
      id: el.dataset.tabId,
      ...contentPosition(el, container)
    })),
    scrollLeft: container.scrollLeft,
    scrollTop: container.scrollTop,
    viewWidth: container.clientWidth
  };
}

/**
 * Keep the view still after a re-render: put the anchor tab back at the same
 * distance from the left edge. The anchor is the leftmost visible tab that is
 * still there and wasn't itself moved. Following a moved tab (pinned, dragged to
 * the end, ...) would drag the whole view along with it.
 * @param {HTMLElement} container - Scrollable container
 * @param {ReturnType<typeof saveScrollAnchor>|null} anchor - Saved positions
 */
export function restoreScrollAnchor(container, anchor) {
  if (!anchor) return;
  const { tabs, scrollLeft, scrollTop, viewWidth } = anchor;

  const elements = new Map(
    Array.from(container.querySelectorAll('[data-tab-id]'), el => [el.dataset.tabId, el])
  );
  const unmoved = findUnmoved([...elements.keys()], new Map(tabs.map((t, i) => [t.id, i])));

  // Visible tabs first, then the nearest ones after the view, then before it
  const shown = tabs.filter(t => t.width > 0);
  const before = shown.filter(t => t.left + t.width <= scrollLeft).reverse();
  const visible = shown.filter(t => t.left + t.width > scrollLeft && t.left < scrollLeft + viewWidth);
  const after = shown.filter(t => t.left >= scrollLeft + viewWidth);

  let left = scrollLeft;
  for (const tab of [...visible, ...after, ...before]) {
    if (!unmoved.has(tab.id)) continue;
    const now = contentPosition(elements.get(tab.id), container);
    if (now.width === 0) continue; // now inside a collapsed section
    left = scrollLeft + (now.left - tab.left);
    break;
  }

  // The browser clamps this to the start / end of the strip
  container.scrollTo({ left, top: scrollTop, behavior: 'auto' });
}
