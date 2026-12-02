/**
 * @fileoverview Service worker: keyboard commands, Surf mode and the docked strip.
 *
 * - Surf mode: when the active tab changes, open the toolbar popup again
 *   (chrome.action.openPopup, Chrome 127+).
 * - Docked strip ("keep open"): the strip is injected into the page as an
 *   iframe so it stays open while you click around. Needs the optional
 *   all-sites access, which is only requested when the user turns it on.
 */

import { DEFAULT_SETTINGS, DOCK, SURF_REOPEN_DELAY_MS } from './modules/constants.js';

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
