/** @fileoverview Resilient wrappers around chrome.tabs calls */

/**
 * Chrome rejects tab edits while a tab is being dragged in the tab strip, and
 * briefly around some tab-strip animations, with:
 *   "Tabs cannot be edited right now (user may be dragging a tab)."
 * That error is transient, so these calls are retried with a short backoff
 * instead of failing (which previously left tabs open after "closing" them).
 */
const TRANSIENT_ERROR = /cannot be edited right now|user may be dragging/i;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Shown when Chrome refuses tab edits. Chrome can get stuck in this state:
 * clicking a tab that is half off the edge of a scrolling tab strip makes the
 * strip scroll under the pointer and Chrome keeps believing a drag is in
 * progress. Every tab change (switch, close, pin, move, group, duplicate,
 * move to window) is then refused for ALL windows of the profile until the
 * user clicks a tab in the strip. Mute and reload are not affected.
 */
export const TAB_STRIP_BUSY_MESSAGE =
  "Chrome's tab bar is stuck mid-drag, so tabs can't be changed. Click any tab in Chrome's tab bar, then reopen this.";

/** @param {*} err @returns {boolean} true if Chrome refused because the tab strip is busy */
export function isTabStripBusyError(err) {
  return TRANSIENT_ERROR.test(err?.message || String(err ?? ''));
}

/**
 * Run a chrome.tabs/chrome.windows call, retrying while Chrome reports the tab
 * strip as busy.
 *
 * The popup closes as soon as the user clicks into the browser, so a real drag
 * can't be in progress while the popup is being used: a "busy" strip here is
 * either a brief animation or Chrome's stuck-drag state, which waiting doesn't
 * fix. Retrying for ~0.6s covers the first case without leaving the user
 * staring at a frozen popup in the second (it used to retry for 3s).
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{retries?: number, delayMs?: number}} [options]
 * @returns {Promise<T>}
 */
export async function withTabEditRetry(fn, { retries = 4, delayMs = 150 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !TRANSIENT_ERROR.test(err?.message || '')) throw err;
      await sleep(delayMs);
    }
  }
}

/**
 * Close several tabs. One stale/invalid id makes chrome.tabs.remove([...])
 * reject as a whole, so on a non-transient failure each tab is closed
 * individually and the result reports exactly what happened.
 * @param {number[]} tabIds
 * @returns {Promise<{closed: number[], failed: number[], busy: boolean}>}
 *   busy: Chrome refused because its tab strip is stuck (see TAB_STRIP_BUSY_MESSAGE)
 */
export async function removeTabs(tabIds) {
  if (tabIds.length === 0) return { closed: [], failed: [], busy: false };
  try {
    await withTabEditRetry(() => chrome.tabs.remove(tabIds));
    return { closed: [...tabIds], failed: [], busy: false };
  } catch (err) {
    // Closing one by one can't get past a busy tab strip either
    if (isTabStripBusyError(err)) return { closed: [], failed: [...tabIds], busy: true };
    console.warn('Batch close failed, closing tabs one by one:', err);
  }

  const results = await Promise.allSettled(
    tabIds.map(id => withTabEditRetry(() => chrome.tabs.remove(id)))
  );
  const closed = [];
  const failed = [];
  results.forEach((r, i) => (r.status === 'fulfilled' ? closed : failed).push(tabIds[i]));
  const busy = results.some(r => r.status === 'rejected' && isTabStripBusyError(r.reason));
  return { closed, failed, busy };
}

/**
 * Ask Chrome whether tabs can be edited right now, without changing anything:
 * re-activating the already active tab is a no-op, but Chrome checks the tab
 * strip before it compares, so it fails exactly when tab edits would fail.
 * @param {number} activeTabId
 * @returns {Promise<boolean>} false only when the tab strip is stuck/busy
 */
export async function isTabStripEditable(activeTabId) {
  if (typeof activeTabId !== 'number') return true;
  try {
    await chrome.tabs.update(activeTabId, { active: true });
    return true;
  } catch (err) {
    return !isTabStripBusyError(err);
  }
}
