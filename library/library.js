/** @fileoverview Library page: stashes (saved tab lists) and journeys (how pages were reached) */

import { DEFAULT_SETTINGS, JOURNEY_PERMISSIONS } from '../modules/constants.js';
import { loadSettings, saveSettings } from '../utils/storage.js';
import { installErrorLog } from '../utils/errorLog.js';
import {
  STASH_KEY, JOURNEY_KEY,
  listStashes, deleteStash, renameStash, removeFromStash, importStashes, stashesToMarkdown,
  loadJourneys, buildJourneyTrees, journeysToMarkdown, journeysToJSON
} from '../utils/library.js';

installErrorLog('library');

const $ = (sel) => document.querySelector(sel);
const JOURNEY_PAGE = 40;

let settings = { ...DEFAULT_SETTINGS };
let stashes = [];
let journeyTrees = [];
let openTabIds = new Set();
let journeyShown = JOURNEY_PAGE;

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v);
  }
  node.append(...children.filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

function favicon(url) {
  const img = el('img', { className: 'favicon', alt: '', width: 16, height: 16, loading: 'lazy' });
  const src = new URL(chrome.runtime.getURL('/_favicon/'));
  src.searchParams.set('pageUrl', url);
  src.searchParams.set('size', '32');
  img.src = src.toString();
  img.onerror = () => { img.onerror = null; img.src = '../assets/default-favicon.svg'; };
  return img;
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

const fmtDate = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function ago(t) {
  if (!t) return '';
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 60) return `${Math.max(1, mins)} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

let toastTimer;
function toast(text, type = '') {
  const t = $('#toast');
  t.textContent = text;
  t.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 2800);
}

function download(name, text, type) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('Could not copy to the clipboard', 'error');
  }
}

const stamp = () => new Date().toISOString().slice(0, 10);

/** Page URLs Chrome lets an extension open */
const openable = (url) => /^(https?|ftp|file|chrome):/i.test(url) && !/^chrome:\/\/(kill|hang|crash)/i.test(url);

// -----------------------------------------------------------------------------
// Theme & views
// -----------------------------------------------------------------------------

function applyTheme() {
  const t = settings.theme === 'dark' || (settings.theme !== 'light' &&
    matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
}

function showView(view) {
  const journeys = view === 'journeys';
  $('#viewStashes').hidden = journeys;
  $('#viewJourneys').hidden = !journeys;
  $('#tabStashes').setAttribute('aria-selected', String(!journeys));
  $('#tabJourneys').setAttribute('aria-selected', String(journeys));
  if (location.hash !== `#${view}`) history.replaceState(null, '', `#${view}`);
}

// -----------------------------------------------------------------------------
// Stashes
// -----------------------------------------------------------------------------

/**
 * Open stashed tabs in a window, back in groups named as before.
 * @param {Object[]} tabs
 * @param {{newWindow?: boolean}} options
 * @returns {Promise<number>} how many opened
 */
async function openStashTabs(tabs, { newWindow = false } = {}) {
  const list = tabs.filter(t => openable(t.url));
  if (!list.length) return 0;
  let windowId;
  const created = [];
  if (newWindow) {
    const win = await chrome.windows.create({ url: list[0].url, focused: true });
    windowId = win.id;
    created.push({ tab: win.tabs[0], src: list[0] });
    for (const t of list.slice(1)) {
      created.push({ tab: await chrome.tabs.create({ windowId, url: t.url, active: false }), src: t });
    }
  } else {
    windowId = (await chrome.windows.getCurrent()).id;
    for (const t of list) {
      created.push({ tab: await chrome.tabs.create({ windowId, url: t.url, active: false }), src: t });
    }
  }
  // Groups come back by name (Chrome gives new groups new ids)
  const byGroup = new Map();
  for (const { tab, src } of created) {
    if (!src.groupTitle) continue;
    if (!byGroup.has(src.groupTitle)) byGroup.set(src.groupTitle, { color: src.groupColor, ids: [] });
    byGroup.get(src.groupTitle).ids.push(tab.id);
  }
  for (const [title, { color, ids }] of byGroup) {
    try {
      const groupId = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId } });
      await chrome.tabGroups.update(groupId, color ? { title, color } : { title });
    } catch (err) {
      console.warn('Could not regroup', title, err);
    }
  }
  return created.length;
}

function renderStashes() {
  const query = $('#stashSearch').value.trim().toLowerCase();
  const list = $('#stashList');
  const total = stashes.reduce((n, s) => n + s.tabs.length, 0);
  $('#stashCount').textContent = total ? String(total) : '';
  $('#stashEmpty').hidden = stashes.length > 0;

  const cards = [];
  for (const stash of stashes) {
    const matches = stash.tabs
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => !query || `${t.title} ${t.url} ${stash.name}`.toLowerCase().includes(query));
    if (query && matches.length === 0) continue;
    cards.push(stashCard(stash, matches));
  }
  list.replaceChildren(...cards);
  if (query && cards.length === 0) list.append(el('p', { className: 'hint', text: 'No stashed tabs match.' }));
}

function stashCard(stash, rows) {
  const name = el('h2', {
    className: 'stash-name',
    text: stash.name,
    title: 'Click to rename',
    tabindex: '0',
    onclick: () => startRename(name, stash),
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); startRename(name, stash); } }
  });
  const groups = [...new Set(stash.tabs.map(t => t.groupTitle).filter(Boolean))];
  const meta = el('div', { className: 'meta' },
    `${stash.tabs.length} tab${stash.tabs.length === 1 ? '' : 's'} · saved ${fmtDate(stash.createdAt)}`,
    groups.length ? ` · groups: ${groups.join(', ')}` : '');

  const del = el('button', { className: 'btn btn-danger', text: 'Delete' });
  del.addEventListener('click', async () => {
    if (!del.classList.contains('confirming')) {
      del.classList.add('confirming');
      del.textContent = `Delete ${stash.tabs.length} tabs?`;
      setTimeout(() => { del.classList.remove('confirming'); del.textContent = 'Delete'; }, 3500);
      return;
    }
    await deleteStash(stash.id);
    toast('Stash deleted');
  });

  const restore = async (newWindow) => {
    const n = await openStashTabs(stash.tabs, { newWindow });
    if (settings.stashRemoveOnOpen) await deleteStash(stash.id);
    toast(`${n} tab${n === 1 ? '' : 's'} opened`);
  };

  const actions = el('div', { className: 'actions' },
    el('button', { className: 'btn btn-primary', text: 'Restore', title: 'Open every tab of this stash here', onclick: () => restore(false) }),
    el('button', { className: 'btn', text: 'New window', title: 'Open them in a new window', onclick: () => restore(true) }),
    el('button', { className: 'btn', text: 'Copy', title: 'Copy as a Markdown list of links', onclick: () => copy(stashesToMarkdown([stash]), 'Stash') }),
    del);

  const ul = el('ul', { className: 'tab-rows' }, ...rows.map(({ t, i }) => stashRow(stash, t, i)));
  return el('article', { className: 'card' },
    el('div', { className: 'card-head' }, el('div', { className: 'card-title' }, name, meta), actions), ul);
}

function stashRow(stash, tab, index) {
  const open = async (e) => {
    e.preventDefault();
    if (!openable(tab.url)) return toast('Chrome doesn\'t let extensions open this page', 'error');
    await chrome.tabs.create({ url: tab.url, active: !(e.ctrlKey || e.metaKey || e.button === 1) });
    if (settings.stashRemoveOnOpen) await removeFromStash(stash.id, [index]);
  };
  return el('li', {},
    favicon(tab.url),
    el('a', { href: tab.url, className: 'tab-title', text: tab.title || tab.url, title: tab.url, onclick: open, onauxclick: (e) => { if (e.button === 1) open(e); } }),
    el('span', { className: 'host', text: hostOf(tab.url) }),
    tab.groupTitle ? el('span', { className: `chip chip-${tab.groupColor || 'grey'}`, text: tab.groupTitle }) : null,
    tab.lastAccessed ? el('span', { className: 'when', text: `last used ${ago(tab.lastAccessed)}`, title: fmtDate(tab.lastAccessed) }) : null,
    el('button', { className: 'icon-btn', text: '×', title: 'Remove from stash', 'aria-label': 'Remove from stash', onclick: () => removeFromStash(stash.id, [index]) }));
}

function startRename(h2, stash) {
  const input = el('input', { className: 'rename', value: stash.name, maxlength: '120', 'aria-label': 'Stash name' });
  const done = async (save) => {
    if (save && input.value.trim() && input.value.trim() !== stash.name) await renameStash(stash.id, input.value);
    else renderStashes();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') done(true);
    if (e.key === 'Escape') done(false);
  });
  input.addEventListener('blur', () => done(true));
  h2.replaceWith(input);
  input.focus();
  input.select();
}

// -----------------------------------------------------------------------------
// Journeys
// -----------------------------------------------------------------------------

const VIA_LABEL = {
  link: 'link', 'new-tab': 'opened from page', typed: 'typed', search: 'searched',
  bookmark: 'bookmark', form: 'form', other: ''
};

/** Keep only trees (and branches) that match the search / lead to an open tab */
function filterTrees(trees) {
  const query = $('#journeySearch').value.trim().toLowerCase();
  const openOnly = $('#openOnly').checked;
  const keep = (item) => {
    const children = item.children.map(keep).filter(Boolean);
    const n = item.node;
    const selfMatch = (!query || `${n.title} ${n.url}`.toLowerCase().includes(query)) &&
      (!openOnly || openTabIds.has(n.id));
    if (selfMatch || children.length) return { node: n, children, match: selfMatch };
    return null;
  };
  return trees.map(keep).filter(Boolean);
}

function journeyItem(item) {
  const n = item.node;
  const isOpen = openTabIds.has(n.id);
  const go = async (e) => {
    e.preventDefault();
    // Jump to the tab if it's still showing this page, else open it
    if (isOpen) {
      try {
        const tab = await chrome.tabs.get(n.tabId);
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        return;
      } catch { /* closed meanwhile */ }
    }
    await chrome.tabs.create({ url: n.url });
  };
  const row = el('div', { className: `node${isOpen ? ' is-open' : ''}` },
    favicon(n.url),
    el('a', { href: n.url, className: 'tab-title', text: n.title || n.url, title: n.url, onclick: go }),
    el('span', { className: 'host', text: hostOf(n.url) }),
    VIA_LABEL[n.via] ? el('span', { className: `via via-${n.via}`, text: VIA_LABEL[n.via] }) : null,
    isOpen ? el('span', { className: 'chip chip-blue', text: 'open' }) : null,
    el('span', { className: 'when', text: new Date(n.time).toLocaleTimeString(undefined, { timeStyle: 'short' }), title: fmtDate(n.time) }));
  const li = el('li', {}, row);
  if (item.children.length) li.append(el('ul', {}, ...item.children.map(journeyItem)));
  return li;
}

function countNodes(trees) {
  let n = 0;
  const walk = (i) => { n++; i.children.forEach(walk); };
  trees.forEach(walk);
  return n;
}

async function renderJourneys() {
  const enabled = !!settings.journeysEnabled && await chrome.permissions.contains(JOURNEY_PERMISSIONS).catch(() => false);
  $('#journeyOptIn').hidden = enabled;
  $('#journeyOn').hidden = !enabled;
  const total = countNodes(journeyTrees);
  $('#journeyCount').textContent = enabled && total ? String(total) : '';
  if (!enabled) return;

  const shown = filterTrees(journeyTrees);
  $('#journeyEmpty').hidden = journeyTrees.length > 0;
  $('#journeyHint').textContent = journeyTrees.length
    ? `${shown.length} journey${shown.length === 1 ? '' : 's'} · ${countNodes(shown)} pages · kept for ${settings.journeyRetentionDays} days (change in settings)`
    : '';

  // Journeys grouped by the day they started
  const list = $('#journeyList');
  const parts = [];
  let lastDay = '';
  for (const tree of shown.slice(0, journeyShown)) {
    const day = new Date(tree.node.time).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    if (day !== lastDay) {
      parts.push(el('h3', { className: 'day', text: day }));
      lastDay = day;
    }
    parts.push(el('ul', { className: 'journey card' }, journeyItem(tree)));
  }
  list.replaceChildren(...parts);
  $('#journeyMore').hidden = shown.length <= journeyShown;
}

async function loadJourneyData() {
  const store = await loadJourneys();
  journeyTrees = buildJourneyTrees(store);
  // A node is "open" when a tab that still exists is showing it
  const tabs = await chrome.tabs.query({}).catch(() => []);
  const live = new Set(tabs.map(t => String(t.id)));
  openTabIds = new Set(Object.entries(store.heads).filter(([tabId]) => live.has(tabId)).map(([, id]) => id));
}

async function setJourneys(enabled) {
  await saveSettings({ journeysEnabled: enabled });
  settings.journeysEnabled = enabled;
  if (!enabled) await chrome.permissions.remove(JOURNEY_PERMISSIONS).catch(() => {});
  await renderJourneys();
}

// -----------------------------------------------------------------------------
// Setup
// -----------------------------------------------------------------------------

async function init() {
  settings = await loadSettings(DEFAULT_SETTINGS);
  applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));
  showView(location.hash === '#journeys' ? 'journeys' : 'stashes');

  // Stashes
  $('#removeOnOpen').checked = !!settings.stashRemoveOnOpen;
  $('#removeOnOpen').addEventListener('change', async (e) => {
    settings.stashRemoveOnOpen = e.target.checked;
    await saveSettings({ stashRemoveOnOpen: e.target.checked });
  });
  $('#stashSearch').addEventListener('input', renderStashes);
  $('#exportStashesMd').addEventListener('click', () => {
    if (!stashes.length) return toast('Nothing to copy yet');
    copy(stashesToMarkdown(stashes), 'Stashes');
  });
  $('#exportStashesJson').addEventListener('click', () => {
    if (!stashes.length) return toast('Nothing to export yet');
    download(`scrollable-tabs-stashes-${stamp()}.json`,
      JSON.stringify({ app: 'scrollable-tabs', version: 1, exportedAt: new Date().toISOString(), stashes }, null, 2),
      'application/json');
  });
  $('#importStashes').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const added = await importStashes(JSON.parse(await file.text()));
      toast(added ? `${added} stash${added === 1 ? '' : 'es'} imported` : 'Nothing new to import');
    } catch {
      toast('That file isn\'t a Scrollable Tabs export', 'error');
    }
  });

  // Journeys
  $('#journeyEnable').addEventListener('click', () => {
    // permissions.request must come straight from the click
    chrome.permissions.request(JOURNEY_PERMISSIONS).then(
      (granted) => granted ? setJourneys(true).then(() => toast('Journeys are on')) : toast('Journeys stay off'),
      () => toast('Chrome did not allow it', 'error'));
  });
  $('#journeySearch').addEventListener('input', () => { journeyShown = JOURNEY_PAGE; renderJourneys(); });
  $('#openOnly').addEventListener('change', () => { journeyShown = JOURNEY_PAGE; renderJourneys(); });
  $('#journeyMore').addEventListener('click', () => { journeyShown += JOURNEY_PAGE; renderJourneys(); });
  $('#copyForAI').addEventListener('click', () => {
    const shown = filterTrees(journeyTrees).slice(0, journeyShown);
    if (!shown.length) return toast('No journeys to copy');
    copy(journeysToMarkdown(shown, { forAI: true }), 'Journeys');
  });
  $('#exportJourneysMd').addEventListener('click', () => {
    const shown = filterTrees(journeyTrees);
    if (!shown.length) return toast('No journeys to export');
    download(`journeys-${stamp()}.md`, journeysToMarkdown(shown, { forAI: true }), 'text/markdown');
  });
  $('#exportJourneysJson').addEventListener('click', () => {
    const shown = filterTrees(journeyTrees);
    if (!shown.length) return toast('No journeys to export');
    download(`journeys-${stamp()}.json`, journeysToJSON(shown), 'application/json');
  });
  const clearBtn = $('#clearJourneys');
  clearBtn.addEventListener('click', async () => {
    if (!clearBtn.classList.contains('confirming')) {
      clearBtn.classList.add('confirming');
      clearBtn.textContent = 'Delete every journey?';
      setTimeout(() => { clearBtn.classList.remove('confirming'); clearBtn.textContent = 'Delete all'; }, 3500);
      return;
    }
    await chrome.runtime.sendMessage({ type: 'scrollable-tabs:journeys-changed', cleared: true }).catch(() => {});
    toast('Journeys deleted');
  });

  stashes = await listStashes();
  renderStashes();
  await loadJourneyData();
  await renderJourneys();

  // Live updates (stashes from the strip, new journey steps)
  let journeyTimer;
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && changes[STASH_KEY]) {
      stashes = changes[STASH_KEY].newValue || [];
      renderStashes();
    }
    if (area === 'local' && changes[JOURNEY_KEY]) {
      clearTimeout(journeyTimer);
      journeyTimer = setTimeout(async () => { await loadJourneyData(); renderJourneys(); }, 300);
    }
    if (area === 'sync' && (changes.journeysEnabled || changes.theme || changes.journeyRetentionDays)) {
      settings = await loadSettings(DEFAULT_SETTINGS);
      applyTheme();
      renderJourneys();
    }
  });
  window.addEventListener('hashchange', () => showView(location.hash === '#journeys' ? 'journeys' : 'stashes'));
}

document.addEventListener('DOMContentLoaded', init);
