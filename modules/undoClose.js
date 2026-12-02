/** @fileoverview Undo for tabs closed from the strip */

import { withTabEditRetry } from './tabApi.js';

/** chrome.tabGroups.TAB_GROUP_ID_NONE (-1) */
const NO_GROUP = chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1;

/** Pages Chrome won't let an extension open with chrome.tabs.create */
const UNOPENABLE = /^(javascript|data|blob|view-source|devtools):/i;
/** These come back as a fresh New Tab page */
const NEW_TAB = /^chrome:\/\/(newtab|new-tab-page)\/?$/i;

/**
 * What's needed to bring a tab back: where it was, pinned, and its group.
 * Taken right before closing (the strip's own copy of the tab may be stale).
 * @param {number[]} tabIds
 * @returns {Promise<Object[]>}
 */
export async function snapshotTabs(tabIds) {
  const tabs = (await Promise.all(tabIds.map(id => chrome.tabs.get(id).catch(() => null)))).filter(Boolean);
  const groups = new Map();
  for (const t of tabs) {
    if (t.groupId === undefined || t.groupId === NO_GROUP || groups.has(t.groupId) || !chrome.tabGroups) continue;
    groups.set(t.groupId, await chrome.tabGroups.get(t.groupId).catch(() => null));
  }
  return tabs.map(t => {
    const g = groups.get(t.groupId);
    return {
      id: t.id,
      url: t.url || t.pendingUrl || '',
      title: t.title || '',
      windowId: t.windowId,
      index: t.index,
      pinned: !!t.pinned,
      groupId: t.groupId ?? NO_GROUP,
      groupTitle: g?.title || '',
      groupColor: g?.color || ''
    };
  });
}

/**
 * Open closed tabs again in their old places. Pages come back fresh (their
 * back/forward history isn't restored; that needs Chrome's own Ctrl+Shift+T).
 * A group that no longer exists is made again with its old name and colour.
 * @param {Object[]} snapshot - From snapshotTabs, for tabs that were closed
 * @returns {Promise<{restored: number, failed: number}>}
 */
export async function restoreTabs(snapshot) {
  const ordered = [...snapshot].sort((a, b) => a.index - b.index);
  const newGroupFor = new Map();
  let restored = 0;
  let failed = 0;

  for (const s of ordered) {
    if (UNOPENABLE.test(s.url)) {
      failed++;
      continue;
    }
    const props = { index: s.index, active: false, pinned: s.pinned };
    if (s.url && !NEW_TAB.test(s.url)) props.url = s.url;
    try {
      // The window may be gone (its last tab was closed): open in the current one
      const winOk = await chrome.windows.get(s.windowId).then(() => true, () => false);
      if (winOk) props.windowId = s.windowId;
      else delete props.index;
      const tab = await withTabEditRetry(() => chrome.tabs.create(props));
      restored++;

      if (s.pinned || s.groupId === NO_GROUP || !chrome.tabGroups) continue;
      let groupId = newGroupFor.get(s.groupId);
      if (groupId === undefined) {
        const stillThere = winOk && await chrome.tabGroups.get(s.groupId).then(g => g.windowId === tab.windowId, () => false);
        groupId = stillThere ? s.groupId : null;
      }
      if (groupId !== null) {
        await withTabEditRetry(() => chrome.tabs.group({ tabIds: [tab.id], groupId }));
      } else {
        groupId = await withTabEditRetry(() =>
          chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } }));
        const update = {};
        if (s.groupTitle) update.title = s.groupTitle;
        if (s.groupColor) update.color = s.groupColor;
        await chrome.tabGroups.update(groupId, update).catch(() => {});
      }
      newGroupFor.set(s.groupId, groupId);
    } catch (err) {
      console.error('Could not reopen tab:', s.url, err);
      failed++;
    }
  }
  return { restored, failed };
}
