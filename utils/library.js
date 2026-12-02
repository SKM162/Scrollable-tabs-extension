/**
 * @fileoverview Stashes (saved, closed tab lists) and journeys (opt-in record
 * of how pages were reached). Everything lives in chrome.storage.local on this
 * device; nothing is sent anywhere. Shared by the popup, the Library page and
 * the service worker.
 */

export const STASH_KEY = 'stashes';
export const JOURNEY_KEY = 'journeys';

/** Journeys are capped so storage stays small */
export const JOURNEY_LIMITS = { MAX_NODES: 4000, DEFAULT_RETENTION_DAYS: 30 };

const uid = () => (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// -----------------------------------------------------------------------------
// Stashes
// -----------------------------------------------------------------------------

/**
 * @typedef {Object} StashTab
 * @property {string} url
 * @property {string} title
 * @property {boolean} [pinned]
 * @property {string} [groupTitle]
 * @property {string} [groupColor]
 * @property {number} [lastAccessed]
 *
 * @typedef {Object} Stash
 * @property {string} id
 * @property {string} name
 * @property {number} createdAt
 * @property {StashTab[]} tabs
 */

/** @returns {Promise<Stash[]>} newest first */
export async function listStashes() {
  const { [STASH_KEY]: stashes = [] } = await chrome.storage.local.get(STASH_KEY);
  return Array.isArray(stashes) ? stashes : [];
}

async function writeStashes(stashes) {
  await chrome.storage.local.set({ [STASH_KEY]: stashes });
}

/**
 * Save tabs as a new stash.
 * @param {string} name
 * @param {StashTab[]} tabs
 * @returns {Promise<Stash>}
 */
export async function saveStash(name, tabs) {
  const stash = {
    id: uid(),
    name: (name || '').trim() || defaultStashName(tabs),
    createdAt: Date.now(),
    tabs: tabs.map(t => ({
      url: t.url,
      title: t.title || t.url,
      pinned: !!t.pinned,
      groupTitle: t.groupTitle || '',
      groupColor: t.groupColor || '',
      lastAccessed: t.lastAccessed || 0
    }))
  };
  const stashes = await listStashes();
  stashes.unshift(stash);
  await writeStashes(stashes);
  return stash;
}

/** "news.ycombinator.com + 4 more · 3 Dec" style default name */
export function defaultStashName(tabs) {
  const groups = new Set(tabs.map(t => t.groupTitle).filter(Boolean));
  const date = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  if (groups.size === 1 && tabs.every(t => t.groupTitle)) return `${[...groups][0]} · ${date}`;
  const counts = new Map();
  for (const t of tabs) {
    let host = '';
    try { host = new URL(t.url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
    if (host) counts.set(host, (counts.get(host) || 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!top) return `Stash · ${date}`;
  const more = tabs.length - 1;
  return `${top}${more > 0 ? ` + ${more} more` : ''} · ${date}`;
}

/** @param {string} id */
export async function deleteStash(id) {
  await writeStashes((await listStashes()).filter(s => s.id !== id));
}

/** @param {string} id @param {string} name */
export async function renameStash(id, name) {
  const stashes = await listStashes();
  const s = stashes.find(x => x.id === id);
  if (s && name.trim()) {
    s.name = name.trim().slice(0, 120);
    await writeStashes(stashes);
  }
}

/**
 * Remove tabs from a stash by position; the stash goes when it's empty.
 * @param {string} id
 * @param {number[]} indexes
 */
export async function removeFromStash(id, indexes) {
  const drop = new Set(indexes);
  const stashes = await listStashes();
  const s = stashes.find(x => x.id === id);
  if (!s) return;
  s.tabs = s.tabs.filter((_, i) => !drop.has(i));
  await writeStashes(s.tabs.length ? stashes : stashes.filter(x => x.id !== id));
}

/**
 * Add stashes from an export file (ours), skipping exact duplicates.
 * @param {any} data - Parsed JSON
 * @returns {Promise<number>} how many stashes were added
 */
export async function importStashes(data) {
  const incoming = Array.isArray(data?.stashes) ? data.stashes : Array.isArray(data) ? data : [];
  const stashes = await listStashes();
  const seen = new Set(stashes.map(s => `${s.name}|${s.createdAt}`));
  let added = 0;
  for (const s of incoming) {
    const tabs = (Array.isArray(s?.tabs) ? s.tabs : [])
      .filter(t => typeof t?.url === 'string' && /^(https?|chrome|file|ftp):/i.test(t.url))
      .map(t => ({ url: t.url, title: String(t.title || t.url).slice(0, 500), pinned: !!t.pinned,
        groupTitle: String(t.groupTitle || '').slice(0, 100), groupColor: String(t.groupColor || ''),
        lastAccessed: Number(t.lastAccessed) || 0 }));
    if (!tabs.length) continue;
    const name = String(s.name || 'Imported').slice(0, 120);
    const createdAt = Number(s.createdAt) || Date.now();
    if (seen.has(`${name}|${createdAt}`)) continue;
    stashes.push({ id: uid(), name, createdAt, tabs });
    added++;
  }
  stashes.sort((a, b) => b.createdAt - a.createdAt);
  await writeStashes(stashes);
  return added;
}

/** Markdown for one or more stashes (links grouped under each stash) */
export function stashesToMarkdown(stashes) {
  const esc = (s) => String(s).replace(/([\[\]])/g, '\\$1');
  return stashes.map(s => {
    const date = new Date(s.createdAt).toLocaleString();
    const lines = s.tabs.map(t => `- [${esc(t.title || t.url)}](${t.url})${t.groupTitle ? ` — _${esc(t.groupTitle)}_` : ''}`);
    return `## ${esc(s.name)}\n_${s.tabs.length} tabs · saved ${date}_\n\n${lines.join('\n')}`;
  }).join('\n\n');
}

// -----------------------------------------------------------------------------
// Journeys (opt-in)
// -----------------------------------------------------------------------------

/**
 * @typedef {Object} JourneyNode
 * @property {string} id
 * @property {number} tabId
 * @property {string} url
 * @property {string} title
 * @property {number} time - When the page was reached
 * @property {string|null} parentId - The page it was reached from
 * @property {string} via - link | typed | search | bookmark | new-tab | form | redirect | other
 *
 * @typedef {{nodes: Object<string, JourneyNode>, heads: Object<string, string>}} JourneyStore
 *   heads: tab id -> the node that tab is showing now
 */

/** @returns {Promise<JourneyStore>} */
export async function loadJourneys() {
  const { [JOURNEY_KEY]: j } = await chrome.storage.local.get(JOURNEY_KEY);
  return { nodes: j?.nodes || {}, heads: j?.heads || {} };
}

export async function saveJourneys(store) {
  await chrome.storage.local.set({ [JOURNEY_KEY]: store });
}

export async function clearJourneys() {
  await chrome.storage.local.remove(JOURNEY_KEY);
}

/**
 * Drop nodes older than the retention period, then the oldest ones over the
 * cap. A dropped node's children become roots.
 * @param {JourneyStore} store
 * @param {number} retentionDays
 */
export function pruneJourneys(store, retentionDays = JOURNEY_LIMITS.DEFAULT_RETENTION_DAYS) {
  const cutoff = Date.now() - retentionDays * 86400000;
  let list = Object.values(store.nodes).filter(n => n.time >= cutoff);
  if (list.length > JOURNEY_LIMITS.MAX_NODES) {
    list.sort((a, b) => b.time - a.time);
    list = list.slice(0, JOURNEY_LIMITS.MAX_NODES);
  }
  const nodes = {};
  list.forEach(n => { nodes[n.id] = n; });
  for (const n of list) if (n.parentId && !nodes[n.parentId]) n.parentId = null;
  const heads = {};
  for (const [tabId, nodeId] of Object.entries(store.heads)) if (nodes[nodeId]) heads[tabId] = nodeId;
  store.nodes = nodes;
  store.heads = heads;
  return store;
}

/**
 * Turn the flat node list into trees, newest journey first.
 * @param {JourneyStore} store
 * @returns {{node: JourneyNode, children: any[]}[]}
 */
export function buildJourneyTrees(store) {
  const byId = new Map(Object.values(store.nodes).map(n => [n.id, { node: n, children: [] }]));
  const roots = [];
  for (const item of byId.values()) {
    const parent = item.node.parentId && byId.get(item.node.parentId);
    if (parent) parent.children.push(item);
    else roots.push(item);
  }
  const latest = (item) => Math.max(item.node.time, ...item.children.map(latest));
  const sortRec = (items) => {
    items.sort((a, b) => a.node.time - b.node.time);
    items.forEach(i => sortRec(i.children));
  };
  sortRec(roots);
  roots.sort((a, b) => latest(b) - latest(a));
  return roots;
}

const VIA_TEXT = {
  link: 'followed a link',
  typed: 'typed the address',
  search: 'searched from the address bar',
  bookmark: 'opened a bookmark',
  'new-tab': 'opened in a new tab from the page above',
  form: 'submitted a form',
  redirect: 'was redirected',
  other: 'arrived'
};

/**
 * Markdown outline of journeys, with a short brief for an AI assistant.
 * @param {{node: JourneyNode, children: any[]}[]} trees
 * @param {{forAI?: boolean}} [options]
 */
export function journeysToMarkdown(trees, { forAI = true } = {}) {
  const esc = (s) => String(s).replace(/([\[\]])/g, '\\$1');
  const out = [];
  if (forAI) {
    out.push(
      'Below is how I moved between web pages while browsing (each nested item was reached from the one above it).',
      'Please explain the concepts I was exploring, how they connect to each other, and what I seem to have been trying to learn or decide.',
      'Then suggest what to read next and which pages I can safely close.',
      ''
    );
  }
  const walk = (item, depth) => {
    const n = item.node;
    const time = new Date(n.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    out.push(`${'  '.repeat(depth)}- [${esc(n.title || n.url)}](${n.url}) — ${VIA_TEXT[n.via] || VIA_TEXT.other}, ${time}`);
    item.children.forEach(c => walk(c, depth + 1));
  };
  trees.forEach((t, i) => {
    out.push(`## Journey ${i + 1}`);
    walk(t, 0);
    out.push('');
  });
  return out.join('\n');
}

/** JSON export of journeys (as trees, so the structure is explicit) */
export function journeysToJSON(trees) {
  const strip = (item) => ({
    url: item.node.url,
    title: item.node.title,
    reachedAt: new Date(item.node.time).toISOString(),
    via: item.node.via,
    next: item.children.map(strip)
  });
  return JSON.stringify({ exportedAt: new Date().toISOString(), journeys: trees.map(strip) }, null, 2);
}
