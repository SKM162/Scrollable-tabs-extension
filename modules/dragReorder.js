/** @fileoverview Drag a tab (or the selected tabs) to a new place in the strip */

import { CLASSES, DRAG } from './constants.js';
import { withTabEditRetry } from './tabApi.js';

/** chrome.tabGroups.TAB_GROUP_ID_NONE (-1) */
const NO_GROUP = chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1;

const preventDefault = (e) => e.preventDefault();

/**
 * Pointer-driven drag and drop for the tab strip.
 *
 * - A drag starts once the pointer has moved a few pixels with the button
 *   held on a tab; a plain click is never affected.
 * - Dropping between two tabs puts the tab(s) there and gives them that
 *   place's group (or no group, between ungrouped tabs). Dropping on a tab
 *   group's header adds them to the end of that group.
 * - Pinned tabs only move among pinned tabs and unpinned tabs never land in
 *   the pinned section.
 * - In selection mode, dragging a selected tab moves every selected tab that
 *   is on screen, keeping their order. Nothing else is ever moved.
 * - Esc cancels a drag.
 */
export class DragReorder {
  /**
   * @param {Object} options
   * @param {HTMLElement} options.container - The scrolling tab strip
   * @param {(tabId: number) => chrome.tabs.Tab|undefined} options.getTab
   * @param {(tabId: number) => chrome.tabs.Tab[]} options.getDraggedTabs -
   *   Tabs that move when this tab is dragged (it, or the visible selection)
   * @param {() => boolean} [options.canStart] - e.g. false while a menu is open
   * @param {(result: {moved: number, groupTitle?: string}) => void} [options.onDrop]
   * @param {(err: Error) => void} [options.onError]
   * @param {() => void} [options.onDragEnd] - After every drag, dropped or not
   */
  constructor({ container, getTab, getDraggedTabs, canStart, onDrop, onError, onDragEnd }) {
    this.container = container;
    this.getTab = getTab;
    this.getDraggedTabs = getDraggedTabs;
    this.canStart = canStart || (() => true);
    this.onDrop = onDrop || (() => {});
    this.onError = onError || (() => {});
    this.onDragEnd = onDragEnd || (() => {});

    this._pending = null;   // pointerdown that may become a drag
    this._drag = null;      // active drag state
    this._busy = false;     // a drop is being applied
    this._scrollRaf = 0;

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onScroll = this._onScroll.bind(this);
  }

  setup() {
    this.container.addEventListener('pointerdown', this._onPointerDown);
    this.container.addEventListener('dragstart', preventDefault);
  }

  cleanup() {
    this._cancel();
    this.container.removeEventListener('pointerdown', this._onPointerDown);
    this.container.removeEventListener('dragstart', preventDefault);
  }

  /** A drag is in progress (or its drop is still being applied) */
  isDragging() {
    return !!this._drag || this._busy;
  }

  // ---------------------------------------------------------------------------
  // Pointer handling
  // ---------------------------------------------------------------------------

  _onPointerDown(e) {
    if (e.button !== 0 || this._busy || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const tabEl = e.target.closest?.(`.${CLASSES.TAB_ITEM}`);
    if (!tabEl || tabEl.classList.contains('closing')) return;
    // Not from the tab's menu button or an open menu
    if (e.target.closest(`.${CLASSES.TAB_DROPDOWN_BTN}, .${CLASSES.TAB_DROPDOWN_MENU}`)) return;
    if (!this.canStart()) return;
    const tabId = Number(tabEl.dataset.tabId);
    if (!this.getTab(tabId)) return;

    this._pending = { tabId, tabEl, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
  }

  _onPointerMove(e) {
    if (this._pending && !this._drag) {
      const dx = e.clientX - this._pending.x;
      const dy = e.clientY - this._pending.y;
      if (Math.hypot(dx, dy) < DRAG.START_DISTANCE_PX) return;
      if (!this._start(e)) {
        this._detach();
        return;
      }
    }
    if (!this._drag) return;
    e.preventDefault();
    this._drag.x = e.clientX;
    this._drag.y = e.clientY;
    this._moveGhost();
    this._updateTarget();
    this._autoScroll();
  }

  _onPointerUp(e) {
    const drag = this._drag;
    this._detach();
    if (!drag) {
      this._pending = null;
      return;
    }
    // The click that ends a drag must not also activate/select the tab
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);

    const target = e.type === 'pointerup' ? drag.target : null;
    this._teardownVisuals(drag);
    this._drag = null;
    this._pending = null;
    if (!target) {
      this.onDragEnd();
      return;
    }
    this._apply(drag.tabs, target);
  }

  _onKeyDown(e) {
    if (e.key !== 'Escape' || !this._drag) return;
    e.preventDefault();
    e.stopPropagation();
    this._cancel();
  }

  _onScroll() {
    if (this._drag) this._updateTarget();
  }

  _detach() {
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
  }

  _cancel() {
    this._detach();
    const drag = this._drag;
    this._drag = null;
    this._pending = null;
    if (drag) {
      this._teardownVisuals(drag);
      this.onDragEnd();
    }
  }

  // ---------------------------------------------------------------------------
  // Drag visuals
  // ---------------------------------------------------------------------------

  _start(e) {
    const { tabId, tabEl } = this._pending;
    const tabs = this.getDraggedTabs(tabId).filter(Boolean);
    if (tabs.length === 0 || !tabEl.isConnected) return false;
    // A mix of pinned and unpinned tabs has no single place it could go
    const pinned = tabs[0].pinned;
    if (tabs.some(t => t.pinned !== pinned)) return false;

    const ids = new Set(tabs.map(t => t.id));
    const sources = [...this.container.querySelectorAll(`.${CLASSES.TAB_ITEM}`)]
      .filter(el => ids.has(Number(el.dataset.tabId)));
    sources.forEach(el => el.classList.add('drag-source'));

    const ghost = tabEl.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.classList.remove('drag-source', 'tab-enter', CLASSES.ACTIVE_TAB);
    ghost.querySelector(`.${CLASSES.TAB_DROPDOWN_MENU}`)?.remove();
    ghost.removeAttribute('title');
    if (tabs.length > 1) {
      const badge = document.createElement('span');
      badge.className = 'drag-count';
      badge.textContent = String(tabs.length);
      ghost.appendChild(badge);
    }
    const rect = tabEl.getBoundingClientRect();
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    document.body.appendChild(ghost);

    const indicator = document.createElement('div');
    indicator.className = 'drop-indicator';
    document.body.appendChild(indicator);

    this._drag = {
      tabs,
      ids,
      pinned,
      sources,
      ghost,
      indicator,
      grabX: this._pending.x - rect.left,
      grabY: this._pending.y - rect.top,
      x: e.clientX,
      y: e.clientY,
      target: null,
      highlighted: null
    };
    document.documentElement.classList.add('tab-dragging');
    window.addEventListener('keydown', this._onKeyDown, true);
    this.container.addEventListener('scroll', this._onScroll, { passive: true });
    try { this.container.setPointerCapture?.(this._pending.pointerId); } catch { /* ignore */ }
    return true;
  }

  _moveGhost() {
    const d = this._drag;
    d.ghost.style.transform = `translate(${d.x - d.grabX}px, ${d.y - d.grabY}px)`;
  }

  _teardownVisuals(drag) {
    cancelAnimationFrame(this._scrollRaf);
    this._scrollRaf = 0;
    drag.ghost.remove();
    drag.indicator.remove();
    drag.sources.forEach(el => el.classList.remove('drag-source'));
    drag.highlighted?.classList.remove('drop-into');
    document.documentElement.classList.remove('tab-dragging');
    window.removeEventListener('keydown', this._onKeyDown, true);
    this.container.removeEventListener('scroll', this._onScroll);
  }

  // ---------------------------------------------------------------------------
  // Drop target
  // ---------------------------------------------------------------------------

  /**
   * Work out where the tab(s) would land, from geometry rather than
   * elementFromPoint (the strip turns off pointer events on tabs while it
   * scrolls, which it does during auto-scroll).
   */
  _updateTarget() {
    const d = this._drag;
    const target = this._findTarget(d.x, d.y);
    d.target = target;

    if (d.highlighted && d.highlighted !== target?.section) {
      d.highlighted.classList.remove('drop-into');
      d.highlighted = null;
    }
    document.documentElement.classList.toggle('drop-none', !target);

    if (!target) {
      d.indicator.style.display = 'none';
      return;
    }
    if (target.kind === 'group') {
      d.indicator.style.display = 'none';
      target.section.classList.add('drop-into');
      d.highlighted = target.section;
      return;
    }
    const r = target.el.getBoundingClientRect();
    const gap = 2;
    const x = target.after ? r.right + gap : r.left - gap - 3;
    d.indicator.style.display = 'block';
    d.indicator.style.left = `${x}px`;
    d.indicator.style.top = `${r.top - 2}px`;
    d.indicator.style.height = `${r.height + 4}px`;
  }

  /**
   * @returns {null | {kind: 'group', section: HTMLElement, groupId: number, title: string}
   *   | {kind: 'tab', el: HTMLElement, tab: chrome.tabs.Tab, after: boolean}}
   */
  _findTarget(x, y) {
    const d = this._drag;
    const strip = this.container.getBoundingClientRect();
    // Well outside the strip: no drop
    if (y < strip.top - DRAG.OUTSIDE_TOLERANCE_PX || y > strip.bottom + DRAG.OUTSIDE_TOLERANCE_PX) return null;
    const cx = Math.min(Math.max(x, strip.left + 1), strip.right - 1);

    // A group's header: add to that group (unpinned tabs only)
    if (!d.pinned) {
      for (const header of this.container.querySelectorAll(`.${CLASSES.COLLAPSIBLE_SECTION} > .${CLASSES.GROUP_HEADER}`)) {
        const section = header.parentElement;
        const groupId = Number(section.dataset.groupId);
        if (!Number.isInteger(groupId) || groupId === NO_GROUP) continue;
        const r = header.getBoundingClientRect();
        if (r.width && cx >= r.left && cx <= r.right && y >= r.top - 2 && y <= r.bottom + 2) {
          const title = section.querySelector('.group-label')?.textContent || '';
          return { kind: 'group', section, groupId, title };
        }
      }
    }

    // Otherwise: the nearest tab on screen (same pinned state), before or after it
    let best = null;
    let bestDist = Infinity;
    for (const el of this.container.querySelectorAll(`.${CLASSES.TAB_ITEM}`)) {
      if (el.classList.contains('closing')) continue;
      if (el.closest(`.${CLASSES.COLLAPSIBLE_SECTION}.${CLASSES.COLLAPSED}`)) continue;
      const tab = this.getTab(Number(el.dataset.tabId));
      if (!tab || tab.pinned !== d.pinned) continue;
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const dist = cx < r.left ? r.left - cx : cx > r.right ? cx - r.right : 0;
      if (dist < bestDist) {
        bestDist = dist;
        best = { el, tab, rect: r };
      }
      if (dist === 0) break;
    }
    if (!best) return null;
    const after = cx > best.rect.left + best.rect.width / 2;

    // Dropping a tab right next to itself changes nothing
    if (d.ids.size === 1 && d.ids.has(best.tab.id)) return null;
    return { kind: 'tab', el: best.el, tab: best.tab, after };
  }

  /** Scroll the strip while the pointer is near (or past) its left/right edge */
  _autoScroll() {
    if (this._scrollRaf) return;
    const step = () => {
      this._scrollRaf = 0;
      const d = this._drag;
      if (!d) return;
      const r = this.container.getBoundingClientRect();
      const edge = DRAG.EDGE_PX;
      let delta = 0;
      if (d.x < r.left + edge) delta = -Math.ceil((r.left + edge - d.x) / edge * DRAG.MAX_SCROLL_STEP_PX);
      else if (d.x > r.right - edge) delta = Math.ceil((d.x - (r.right - edge)) / edge * DRAG.MAX_SCROLL_STEP_PX);
      if (!delta) return;
      delta = Math.max(-DRAG.MAX_SCROLL_STEP_PX, Math.min(DRAG.MAX_SCROLL_STEP_PX, delta));
      const before = this.container.scrollLeft;
      this.container.scrollLeft += delta;
      if (this.container.scrollLeft !== before) {
        this._updateTarget();
        this._scrollRaf = requestAnimationFrame(step);
      }
    };
    this._scrollRaf = requestAnimationFrame(step);
  }

  // ---------------------------------------------------------------------------
  // Applying a drop
  // ---------------------------------------------------------------------------

  async _apply(tabs, target) {
    this._busy = true;
    try {
      const result = await moveTabs(tabs, target);
      this.onDrop(result);
    } catch (err) {
      this.onError(err);
    } finally {
      this._busy = false;
      this.onDragEnd();
    }
  }
}

/**
 * Move tabs before/after a tab, or into a group. Only the given tabs move.
 * @param {chrome.tabs.Tab[]} tabs - In the order they should end up in
 * @param {Object} target - From DragReorder._findTarget
 * @returns {Promise<{moved: number, groupTitle?: string}>}
 */
export async function moveTabs(tabs, target) {
  // Re-read everything: the snapshot the strip rendered may be stale
  const fresh = (await Promise.all(tabs.map(t => chrome.tabs.get(t.id).catch(() => null))))
    .filter(Boolean)
    .sort((a, b) => a.index - b.index);
  if (fresh.length === 0) return { moved: 0 };
  const ids = fresh.map(t => t.id);

  if (target.kind === 'group') {
    await withTabEditRetry(() => chrome.tabs.group({ tabIds: ids, groupId: target.groupId }));
    return { moved: ids.length, groupTitle: target.title };
  }

  const anchor = await chrome.tabs.get(target.tab.id);
  const windowId = anchor.windowId;
  // Place the first tab before/after the anchor, then each next tab after the
  // one before it. Each step uses live indices, so Chrome's "index after
  // removal" rule for single moves can't put a tab one place off.
  let ref = anchor;
  let after = target.after;
  for (const t of fresh) {
    if (t.id === ref.id) { after = true; continue; }
    const cur = await chrome.tabs.get(t.id);
    const refNow = await chrome.tabs.get(ref.id);
    let index;
    if (cur.windowId !== windowId) {
      index = after ? refNow.index + 1 : refNow.index;
    } else if (cur.index < refNow.index) {
      index = after ? refNow.index : refNow.index - 1;
    } else {
      index = after ? refNow.index + 1 : refNow.index;
    }
    await withTabEditRetry(() => chrome.tabs.move(t.id, { windowId, index }));
    ref = cur;
    after = true;
  }

  // Take on the group of the place they were dropped (Chrome only does that by
  // itself in the middle of a group, not at its edges)
  if (!anchor.pinned) {
    const groupId = anchor.groupId ?? NO_GROUP;
    const now = await Promise.all(ids.map(id => chrome.tabs.get(id).catch(() => null)));
    if (groupId !== NO_GROUP) {
      const outside = now.filter(t => t && t.groupId !== groupId).map(t => t.id);
      if (outside.length) await withTabEditRetry(() => chrome.tabs.group({ tabIds: ids, groupId }));
    } else {
      const grouped = now.filter(t => t && t.groupId !== NO_GROUP).map(t => t.id);
      if (grouped.length) await withTabEditRetry(() => chrome.tabs.ungroup(grouped));
    }
  }
  return { moved: ids.length };
}
