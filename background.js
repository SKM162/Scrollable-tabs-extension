/**
 * @fileoverview Service worker: keyboard commands, Surf mode and the docked strip.
 *
 * - Surf mode: when the active tab changes, open the toolbar popup again
 *   (chrome.action.openPopup, Chrome 127+).
 * - Journeys (opt-in): how each page was reached, recorded on this device.
 * - Docked strip ("keep open"): the strip is injected into the page as an
 *   iframe so it stays open while you click around. Needs the optional
 *   all-sites access, which is only requested when the user turns it on.
 */

import { DEFAULT_SETTINGS, DOCK, SURF_REOPEN_DELAY_MS } from './modules/constants.js';
import {
  loadJourneys, saveJourneys, pruneJourneys, clearJourneys, JOURNEY_LIMITS
} from './utils/library.js';

const MODE_DEFAULTS = {
  surfMode: DEFAULT_SETTINGS.surfMode,
  dockEnabled: DEFAULT_SETTINGS.dockEnabled
};

/** Tabs created in the last moment: opening a new tab isn't "switching" to one */
const RECENTLY_CREATED_MS = 1500;
const recentlyCreated = new Set();

async function getModes() {
  try {
    return await chrome.storage.sync.get(MODE_DEFAULTS);
  } catch {
    return { ...MODE_DEFAULTS };
  }
}

function hasDockAccess() {
  return chrome.permissions.contains({ origins: DOCK.ORIGINS }).catch(() => false);
}

/**
 * Register the dock content script (so every page load gets it) while the dock
 * is on and access is granted; unregister it otherwise.
 * @returns {Promise<boolean>} whether the dock is active
 */
async function syncDockScript() {
  const { dockEnabled } = await getModes();
  const active = dockEnabled && await hasDockAccess();
  let registered = [];
  try {
    registered = await chrome.scripting.getRegisteredContentScripts({ ids: [DOCK.SCRIPT_ID] });
  } catch { /* none registered */ }

  try {
    if (active && registered.length === 0) {
      await chrome.scripting.registerContentScripts([{
        id: DOCK.SCRIPT_ID,
        js: [DOCK.SCRIPT_FILE],
        matches: DOCK.ORIGINS,
        runAt: 'document_idle',
        allFrames: false,
        persistAcrossSessions: true
      }]);
    } else if (!active && registered.length > 0) {
      await chrome.scripting.unregisterContentScripts({ ids: [DOCK.SCRIPT_ID] });
    }
  } catch (err) {
    console.warn('Could not update the dock content script:', err);
  }
  return active;
}

/**
 * Put the dock into a tab that was open before the dock was turned on (later
 * page loads get it from the registered content script). Safe to repeat: the
 * script only re-checks whether it should be showing.
 * @returns {Promise<boolean>} false on pages Chrome doesn't allow scripts in
 */
async function injectDock(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [DOCK.SCRIPT_FILE] });
    return true;
  } catch {
    // chrome://, the Web Store, the New Tab page, PDFs, error pages, ...
    return false;
  }
}

async function injectDockIntoActiveTabs() {
  const tabs = await chrome.tabs.query({ active: true }).catch(() => []);
  await Promise.all(tabs.map(t => injectDock(t.id)));
}

/** Is the toolbar popup already open (in this window)? */
async function isPopupOpen(windowId) {
  if (!chrome.runtime.getContexts) return false;
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['POPUP'] });
    return contexts.some(c => c.windowId === windowId || c.windowId === -1);
  } catch {
    return false;
  }
}

let surfTimer = null;

/**
 * Surf mode: open the popup after a tab switch. The short delay lets a popup
 * that is closing (or staying open, when the switch came from the popup itself)
 * settle first, so it is never opened twice.
 */
function surfOpenPopup(windowId) {
  if (!chrome.action?.openPopup) return; // Chrome < 127
  clearTimeout(surfTimer);
  surfTimer = setTimeout(async () => {
    if (await isPopupOpen(windowId)) return;
    try {
      await chrome.action.openPopup({ windowId });
    } catch {
      // Window not focused / minimised, or another popup is showing
    }
  }, SURF_REOPEN_DELAY_MS);
}

chrome.tabs.onCreated.addListener((tab) => {
  recentlyCreated.add(tab.id);
  setTimeout(() => recentlyCreated.delete(tab.id), RECENTLY_CREATED_MS);
});

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  const { surfMode, dockEnabled } = await getModes();
  if (dockEnabled && await hasDockAccess() && await injectDock(tabId)) return;
  // A brand-new tab (Ctrl+T, link opened in a new tab) isn't surfing, and the
  // popup would steal the focus from the address bar or the page
  if (surfMode && !recentlyCreated.has(tabId)) surfOpenPopup(windowId);
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-dock') return;
  const { dockEnabled } = await getModes();
  if (!dockEnabled && !(await hasDockAccess())) {
    // Access can only be granted from a page with a click: send the user to
    // the setting, which asks for it
    await chrome.tabs.create({ url: chrome.runtime.getURL('settings/settings.html#modes') });
    return;
  }
  await chrome.storage.sync.set({ dockEnabled: !dockEnabled });
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync' || !changes.dockEnabled) return;
  const active = await syncDockScript();
  if (active) await injectDockIntoActiveTabs();
  // Pages that already have the dock hide it themselves (they watch storage)
});

// Access removed from chrome://extensions: the dock can't work any more
chrome.permissions.onRemoved.addListener(async ({ origins = [] }) => {
  if (!origins.some(o => DOCK.ORIGINS.includes(o))) return;
  const { dockEnabled } = await getModes();
  if (dockEnabled) await chrome.storage.sync.set({ dockEnabled: false });
  await syncDockScript();
});

/**
 * The dock iframe loads popup.html, which any site could also frame. Each dock
 * asks for a one-time token here and the strip refuses to run in a frame
 * without one, so other sites can't embed it (e.g. to trick clicks on it).
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== DOCK.MSG_TOKEN || !sender.tab || sender.frameId !== 0) return;
  const token = crypto.randomUUID();
  chrome.storage.session.set({ [DOCK.TOKEN_PREFIX + token]: true })
    .then(() => sendResponse(token), () => sendResponse(null));
  return true;
});

chrome.runtime.onInstalled.addListener(() => { syncDockScript(); });
chrome.runtime.onStartup.addListener(() => { syncDockScript(); });

// -----------------------------------------------------------------------------
// Journeys (opt-in): how each page was reached, kept on this device only.
// The navigation events need the optional "webNavigation" permission, which is
// only asked for when the user turns journeys on (and given back when off), so
// none of this runs unless they opted in.
// -----------------------------------------------------------------------------

const JOURNEY_SETTINGS = {
  journeysEnabled: DEFAULT_SETTINGS.journeysEnabled,
  journeyRetentionDays: DEFAULT_SETTINGS.journeyRetentionDays
};
/** Address-bar and bookmark navigations start a new journey */
const FRESH_START = new Set(['typed', 'generated', 'keyword', 'keyword_generated', 'auto_bookmark', 'start_page']);
/** A page that replaces itself this soon (client redirect) updates its node instead of adding one */
const CLIENT_REDIRECT_MS = 4000;
const SAVE_DELAY_MS = 800;

/** new tab id -> the tab it was opened from */
const openedFrom = new Map();
let journeyCache = null;
let journeyQueue = Promise.resolve();
let saveTimer = null;

function journeyTask(fn) {
  journeyQueue = journeyQueue.then(fn).catch(err => console.warn('Journey update failed:', err));
  return journeyQueue;
}

async function journeyStore() {
  if (!journeyCache) journeyCache = await loadJourneys();
  return journeyCache;
}

function scheduleJourneySave(retentionDays) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => journeyTask(async () => {
    const store = await journeyStore();
    if (Object.keys(store.nodes).length > JOURNEY_LIMITS.MAX_NODES || Math.random() < 0.1) {
      pruneJourneys(store, retentionDays);
    }
    await saveJourneys(store);
  }), SAVE_DELAY_MS);
}

function viaOf(transitionType, fromOtherTab) {
  if (transitionType === 'typed') return 'typed';
  if (transitionType === 'generated' || transitionType.startsWith('keyword')) return 'search';
  if (transitionType === 'auto_bookmark') return 'bookmark';
  if (transitionType === 'form_submit') return 'form';
  if (fromOtherTab) return 'new-tab';
  if (transitionType === 'link') return 'link';
  return 'other';
}

/** tab id -> a title that arrived before its page's node was made */
const earlyTitles = new Map();

function onJourneyCommitted(details) {
  if (details.frameId !== 0 || !/^https?:/i.test(details.url)) return;
  // Everything runs in the queue so title updates can't overtake the new page
  journeyTask(async () => {
    const settings = await chrome.storage.sync.get(JOURNEY_SETTINGS).catch(() => JOURNEY_SETTINGS);
    if (!settings.journeysEnabled) return;
    const tab = await chrome.tabs.get(details.tabId).catch(() => null);
    if (!tab || tab.incognito) return;
    const store = await journeyStore();
    const key = String(details.tabId);
    const head = store.nodes[store.heads[key]];
    const type = details.transitionType || 'other';
    const qualifiers = details.transitionQualifiers || [];
    const now = Date.now();

    // Same page again (reload, fragment change): nothing new
    if (head && (type === 'reload' || head.url === details.url)) return;

    // Back/forward: move along what's already recorded for this tab
    if (head && qualifiers.includes('forward_back')) {
      const known = Object.values(store.nodes)
        .filter(n => n.tabId === details.tabId && n.url === details.url)
        .sort((a, b) => b.time - a.time)[0];
      if (known) {
        store.heads[key] = known.id;
        scheduleJourneySave(settings.journeyRetentionDays);
        return;
      }
    }

    // The page sent itself somewhere else right away: same step
    if (head && qualifiers.includes('client_redirect') && now - head.time < CLIENT_REDIRECT_MS) {
      head.url = details.url;
      head.title = tab.title && tab.title !== details.url ? tab.title : head.title;
      scheduleJourneySave(settings.journeyRetentionDays);
      return;
    }

    let parentId = null;
    let fromOtherTab = false;
    if (FRESH_START.has(type)) {
      parentId = null;
    } else if (head) {
      parentId = head.id;
    } else {
      const source = openedFrom.get(details.tabId) ?? tab.openerTabId;
      const sourceHead = source !== undefined ? store.heads[String(source)] : undefined;
      if (sourceHead && store.nodes[sourceHead]) {
        parentId = sourceHead;
        fromOtherTab = true;
      }
    }
    openedFrom.delete(details.tabId);

    const id = crypto.randomUUID();
    const early = earlyTitles.get(details.tabId);
    earlyTitles.delete(details.tabId);
    store.nodes[id] = {
      id,
      tabId: details.tabId,
      url: details.url,
      title: early && sameDoc(early.url, details.url) ? early.title : '',
      time: now,
      parentId,
      via: viaOf(type, fromOtherTab)
    };
    store.heads[key] = id;
    scheduleJourneySave(settings.journeyRetentionDays);
  });
}

function onJourneyTitle(tabId, changeInfo, tab) {
  if (!changeInfo.title) return;
  journeyTask(async () => {
    if (!journeyCache && !(await chrome.storage.sync.get(JOURNEY_SETTINGS)).journeysEnabled) return;
    const store = await journeyStore();
    const head = store.nodes[store.heads[String(tabId)]];
    if (!head || !sameDoc(head.url, tab.url)) {
      // The page's node isn't made yet (or the page isn't recorded)
      earlyTitles.set(tabId, { url: tab.url || '', title: changeInfo.title.slice(0, 300) });
      return;
    }
    if (head.title === changeInfo.title) return;
    head.title = changeInfo.title.slice(0, 300);
    scheduleJourneySave();
  });
}

const sameDoc = (a = '', b = '') => a.split('#')[0] === b.split('#')[0];

function onJourneyTabRemoved(tabId) {
  openedFrom.delete(tabId);
  earlyTitles.delete(tabId);
  journeyTask(async () => {
    const store = await journeyStore();
    if (store.heads[String(tabId)] === undefined) return;
    delete store.heads[String(tabId)];
    scheduleJourneySave();
  });
}

let journeyListenersOn = false;
function startJourneyListeners() {
  if (journeyListenersOn || !chrome.webNavigation) return;
  journeyListenersOn = true;
  chrome.webNavigation.onCommitted.addListener(onJourneyCommitted);
  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId }) => {
    openedFrom.set(tabId, sourceTabId);
  });
  chrome.tabs.onUpdated.addListener(onJourneyTitle);
  chrome.tabs.onRemoved.addListener(onJourneyTabRemoved);
}

// Registered at startup when the permission is held (so events wake the worker)
startJourneyListeners();
chrome.permissions.onAdded.addListener(({ permissions = [] }) => {
  if (permissions.includes('webNavigation')) startJourneyListeners();
});

// The Library page and settings talk to the worker so its cache stays right
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'scrollable-tabs:journeys-changed') return;
  journeyTask(async () => {
    clearTimeout(saveTimer);
    journeyCache = null;
    if (message.cleared) await clearJourneys();
  }).then(() => sendResponse(true));
  return true;
});

// Tab ids start over after a restart: old "open in tab N" links are meaningless
chrome.runtime.onStartup.addListener(() => journeyTask(async () => {
  const store = await journeyStore();
  if (!Object.keys(store.heads).length) return;
  store.heads = {};
  await saveJourneys(store);
}));
