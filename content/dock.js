/**
 * @fileoverview Docked strip: shows the tab strip inside the page so it stays
 * open while you click around (a toolbar popup always closes on outside clicks).
 *
 * Runs as a content script (registered for page loads, and injected into the
 * active tab by the service worker). It can be injected more than once, so the
 * second run only re-checks whether the dock should be showing.
 *
 * The strip itself is popup/popup.html in an iframe inside a closed shadow
 * root, so page styles and scripts can't reach it. Only the active, visible tab
 * keeps an iframe; hidden tabs drop theirs to save memory.
 */
(() => {
  if (globalThis.__scrollableTabsDock) {
    globalThis.__scrollableTabsDock.refresh();
    return;
  }
  if (window.top !== window) return;

  // Keep in sync with DOCK in modules/constants.js (content scripts can't import)
  const MSG_CLOSE = 'scrollable-tabs:dock-close';
  const MSG_HEIGHT = 'scrollable-tabs:dock-height';
  const MSG_TOKEN = 'scrollable-tabs:dock-token';
  const FULL_HEIGHT = 257;
  // Compact: one row. The strip reports its real height once loaded
  const COMPACT_HEIGHT = 42;
  const GAP = 8;

  let settings = { dockEnabled: false, dockPosition: 'bottom', dockStyle: 'compact' };
  let host = null;
  let frame = null;
  let mounting = false;
  // Closed with Esc / the × button: stay hidden on this page until the dock is
  // turned off and on again, or the page is reloaded
  let dismissed = false;

  const alive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };

  const shouldShow = () =>
    settings.dockEnabled && !dismissed &&
    document.visibilityState === 'visible' && !document.fullscreenElement;

  const isCompact = () => settings.dockStyle !== 'full';

  function applyStyle() {
    frame?.classList.toggle('compact', isCompact());
  }

  function applyPosition() {
    if (!host) return;
    const top = settings.dockPosition === 'top';
    host.style.setProperty('top', top ? `${GAP}px` : 'auto', 'important');
    host.style.setProperty('bottom', top ? 'auto' : `${GAP}px`, 'important');
  }

  async function mount() {
    if (host || mounting) return;
    mounting = true;
    try {
      let token = null;
      try {
        token = await chrome.runtime.sendMessage({ type: MSG_TOKEN });
      } catch { /* extension reloaded or updated */ }
      if (!token || host || !shouldShow()) return;

      host = document.createElement('scrollable-tabs-dock');
      for (const [prop, value] of Object.entries({
        all: 'initial',
        position: 'fixed',
        left: `${GAP}px`,
        right: `${GAP}px`,
        'z-index': '2147483647',
        display: 'block'
      })) {
        host.style.setProperty(prop, value, 'important');
      }
      const root = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = `
        iframe {
          display: block;
          width: 100%;
          height: ${FULL_HEIGHT}px;
          border: 0;
          border-radius: 10px;
          background: transparent;
          box-shadow: 0 6px 24px rgba(0, 0, 0, 0.28);
          color-scheme: normal;
        }
        /* The compact frame grows into a transparent area while a menu is
           open, so the strip draws its own border instead of a frame shadow */
        iframe.compact {
          height: ${COMPACT_HEIGHT}px;
          border-radius: 0;
          box-shadow: none;
        }`;
      frame = document.createElement('iframe');
      frame.title = 'Scrollable Tabs';
      // "Copy URL" in the tab menu uses the clipboard
      frame.allow = 'clipboard-write';
      frame.src = `${chrome.runtime.getURL('popup/popup.html')}?dock=1&token=${encodeURIComponent(token)}`;
      root.append(style, frame);
      applyStyle();
      applyPosition();
      document.documentElement.appendChild(host);
    } finally {
      mounting = false;
    }
  }

  function unmount() {
    host?.remove();
    host = null;
    frame = null;
  }

  function refresh() {
    if (!alive()) {
      teardown();
      return;
    }
    if (shouldShow()) mount();
    else unmount();
  }

  function onMessage(event) {
    if (!frame || event.source !== frame.contentWindow) return;
    const data = event.data;
    if (data?.type === MSG_CLOSE) {
      dismissed = true;
      unmount();
    } else if (data?.type === MSG_HEIGHT && Number.isFinite(data.height)) {
      frame.style.height = `${Math.max(28, Math.min(600, Math.ceil(data.height)))}px`;
    }
  }

  function onStorageChange(changes, area) {
    if (area !== 'sync') return;
    if (changes.dockPosition) {
      settings.dockPosition = changes.dockPosition.newValue || 'bottom';
      applyPosition();
    }
    if (changes.dockStyle) {
      settings.dockStyle = changes.dockStyle.newValue || 'compact';
      applyStyle();
    }
    if (changes.dockEnabled) {
      settings.dockEnabled = !!changes.dockEnabled.newValue;
      if (settings.dockEnabled) dismissed = false;
      refresh();
    }
  }

  function teardown() {
    unmount();
    document.removeEventListener('visibilitychange', refresh);
    document.removeEventListener('fullscreenchange', refresh);
    window.removeEventListener('message', onMessage);
    try {
      chrome.storage.onChanged.removeListener(onStorageChange);
    } catch { /* context gone */ }
    delete globalThis.__scrollableTabsDock;
  }

  globalThis.__scrollableTabsDock = { refresh };
  document.addEventListener('visibilitychange', refresh);
  document.addEventListener('fullscreenchange', refresh);
  window.addEventListener('message', onMessage);
  chrome.storage.onChanged.addListener(onStorageChange);

  chrome.storage.sync.get(settings).then((stored) => {
    settings = { ...settings, ...stored };
    refresh();
  }, () => {});
})();
