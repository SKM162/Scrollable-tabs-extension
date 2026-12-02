/** @fileoverview Putting the selected tabs into tab groups: together, by site, or by topic (on-device AI) */

import { withTabEditRetry } from './tabApi.js';

/** chrome.tabGroups.TAB_GROUP_ID_NONE (-1) */
const NO_GROUP = chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1;

/** Second-level labels that are really part of a country suffix (example.co.uk) */
const SHARED_SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go']);

/** Smart grouping limits: what fits comfortably in the on-device model's context */
export const SMART_GROUP_MAX_TABS = 60;
const SMART_TITLE_MAX = 80;
const GROUP_NAME_MAX = 24;
/** Names the model uses for "didn't fit anywhere": those tabs are left as they are */
const LEFTOVER_NAMES = /^(other|others|misc|miscellaneous|uncategori[sz]ed|general|various)$/i;

/**
 * The site a URL belongs to: its registrable domain, roughly (mail.google.com
 * and docs.google.com are both "google.com"), plus a short group name.
 * @param {string} url
 * @returns {{key: string, name: string}|null} null for pages that have no site
 */
export function siteOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol === 'chrome:' || u.protocol === 'edge:' || u.protocol === 'brave:') {
    return { key: 'browser:', name: 'Browser' };
  }
  if (u.protocol === 'chrome-extension:') return { key: `ext:${u.host}`, name: 'Extension' };
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  const host = u.hostname.replace(/^www\./, '');
  if (!host) return null;
  // IP addresses and single-label hosts (localhost) are their own site
  if (/^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.')) {
    return { key: host, name: host };
  }
  const labels = host.split('.');
  let take = 2;
  if (labels.length >= 3 && labels[labels.length - 1].length === 2 &&
      SHARED_SECOND_LEVEL.has(labels[labels.length - 2])) {
    take = 3;
  }
  const domain = labels.slice(-take).join('.');
  const name = labels[labels.length - take];
  return { key: domain, name };
}

/** Find a group in this window with this title (case-insensitive), to add to instead of making another */
async function findGroupByTitle(windowId, title) {
  if (!chrome.tabGroups || !title) return null;
  try {
    const groups = await chrome.tabGroups.query({ windowId });
    const want = title.trim().toLowerCase();
    return groups.find(g => (g.title || '').trim().toLowerCase() === want) || null;
  } catch {
    return null;
  }
}

/**
 * Put tabs into one group (an existing group with the same title in the
 * window is reused).
 * @param {chrome.tabs.Tab[]} tabs - Unpinned tabs of one window
 * @param {string} [title]
 * @returns {Promise<number>} the group id
 */
async function makeGroup(tabs, title) {
  const tabIds = tabs.map(t => t.id);
  const windowId = tabs[0].windowId;
  const existing = title ? await findGroupByTitle(windowId, title) : null;
  if (existing) {
    await withTabEditRetry(() => chrome.tabs.group({ tabIds, groupId: existing.id }));
    return existing.id;
  }
  const groupId = await withTabEditRetry(() =>
    chrome.tabs.group({ tabIds, createProperties: { windowId } }));
  if (title && chrome.tabGroups) {
    await chrome.tabGroups.update(groupId, { title }).catch(() => {});
  }
  return groupId;
}

/** Re-read tabs and split off the pinned ones (pinned tabs can't be grouped) */
async function freshUnpinned(tabs) {
  const fresh = (await Promise.all(tabs.map(t => chrome.tabs.get(t.id).catch(() => null))))
    .filter(Boolean)
    .sort((a, b) => a.index - b.index);
  const unpinned = fresh.filter(t => !t.pinned);
  return { unpinned, pinnedSkipped: fresh.length - unpinned.length };
}

/**
 * Group the tabs together.
 * @param {chrome.tabs.Tab[]} tabs
 * @param {string} [title]
 * @returns {Promise<{groups: number, tabs: number, pinnedSkipped: number}>}
 */
export async function groupTogether(tabs, title = '') {
  const { unpinned, pinnedSkipped } = await freshUnpinned(tabs);
  if (unpinned.length === 0) return { groups: 0, tabs: 0, pinnedSkipped };
  await makeGroup(unpinned, title.trim().slice(0, GROUP_NAME_MAX * 2));
  return { groups: 1, tabs: unpinned.length, pinnedSkipped };
}

/**
 * Make a group per site, for sites with at least two of the tabs. Tabs of a
 * site with only one of them are left as they are.
 * @param {chrome.tabs.Tab[]} tabs
 * @returns {Promise<{groups: number, tabs: number, pinnedSkipped: number, leftAlone: number}>}
 */
export async function groupBySite(tabs) {
  const { unpinned, pinnedSkipped } = await freshUnpinned(tabs);
  const bySite = new Map();
  for (const tab of unpinned) {
    const site = siteOf(tab.url || tab.pendingUrl || '');
    if (!site) continue;
    if (!bySite.has(site.key)) bySite.set(site.key, { name: site.name, tabs: [] });
    bySite.get(site.key).tabs.push(tab);
  }
  let groups = 0;
  let grouped = 0;
  for (const { name, tabs: siteTabs } of bySite.values()) {
    if (siteTabs.length < 2) continue;
    await makeGroup(siteTabs, name);
    groups++;
    grouped += siteTabs.length;
  }
  return { groups, tabs: grouped, pinnedSkipped, leftAlone: unpinned.length - grouped };
}

/**
 * Take the tabs out of their groups.
 * @param {chrome.tabs.Tab[]} tabs
 * @returns {Promise<number>} how many were ungrouped
 */
export async function ungroupTabs(tabs) {
  const fresh = (await Promise.all(tabs.map(t => chrome.tabs.get(t.id).catch(() => null)))).filter(Boolean);
  const ids = fresh.filter(t => t.groupId !== undefined && t.groupId !== NO_GROUP).map(t => t.id);
  if (ids.length) await withTabEditRetry(() => chrome.tabs.ungroup(ids));
  return ids.length;
}

// -----------------------------------------------------------------------------
// Smart grouping with Chrome's built-in, on-device model (Gemini Nano)
// -----------------------------------------------------------------------------

const MODEL_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }]
};

/**
 * Whether Chrome's on-device model can be used here.
 * @returns {Promise<'available'|'downloadable'|'downloading'|'unavailable'>}
 */
export async function smartGroupAvailability() {
  const LM = globalThis.LanguageModel;
  if (!LM?.availability) return 'unavailable';
  try {
    return await LM.availability(MODEL_OPTIONS);
  } catch {
    try {
      return await LM.availability();
    } catch {
      return 'unavailable';
    }
  }
}

const SYSTEM_PROMPT =
  'You sort browser tabs into tab groups by topic or task. ' +
  'Use between 2 and 6 groups. Give each group a short name of 1 to 3 words, ' +
  'in Title Case, without emoji. Every tab number appears in exactly one group. ' +
  'A tab that fits no group goes into a group named "Other".';

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          tabs: { type: 'array', items: { type: 'integer' } }
        },
        required: ['name', 'tabs']
      }
    }
  },
  required: ['groups']
};

/**
 * Turn the model's answer into groups of tabs. Anything malformed is dropped:
 * unknown numbers, tabs listed twice (first group wins), leftovers ("Other"),
 * and groups that end up with fewer than two tabs.
 * @param {string} text - Model output
 * @param {chrome.tabs.Tab[]} tabs - Tabs as numbered in the prompt (1-based)
 * @returns {{name: string, tabs: chrome.tabs.Tab[]}[]}
 */
export function parseSmartGroups(text, tabs) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    return [];
  }
  const list = Array.isArray(data?.groups) ? data.groups : [];
  const used = new Set();
  const result = [];
  for (const g of list) {
    const name = String(g?.name ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim()
      .slice(0, GROUP_NAME_MAX);
    if (!name || LEFTOVER_NAMES.test(name)) continue;
    const members = [];
    for (const n of Array.isArray(g?.tabs) ? g.tabs : []) {
      const i = Number(n) - 1;
      if (!Number.isInteger(i) || i < 0 || i >= tabs.length || used.has(i)) continue;
      used.add(i);
      members.push(tabs[i]);
    }
    if (members.length >= 2) result.push({ name, tabs: members });
  }
  return result;
}

/**
 * Ask the on-device model to group the tabs by topic, then make the groups.
 * Only titles and site names are given to the model, and it runs locally:
 * nothing leaves the device.
 * @param {chrome.tabs.Tab[]} tabs
 * @param {{signal?: AbortSignal, onProgress?: (fraction: number) => void}} [options]
 * @returns {Promise<{groups: number, tabs: number, pinnedSkipped: number, leftAlone: number}>}
 */
export async function smartGroup(tabs, { signal, onProgress } = {}) {
  const LM = globalThis.LanguageModel;
  if (!LM) throw new Error('On-device AI is not available in this browser');
  const { unpinned, pinnedSkipped } = await freshUnpinned(tabs);
  if (unpinned.length < 2) return { groups: 0, tabs: 0, pinnedSkipped, leftAlone: unpinned.length };
  if (unpinned.length > SMART_GROUP_MAX_TABS) {
    throw new Error(`Smart grouping works on up to ${SMART_GROUP_MAX_TABS} tabs at a time`);
  }

  const monitor = (m) => m.addEventListener('downloadprogress', (e) => onProgress?.(e.loaded));
  const createOptions = {
    ...MODEL_OPTIONS,
    signal,
    monitor,
    initialPrompts: [{ role: 'system', content: SYSTEM_PROMPT }]
  };
  let session;
  try {
    session = await LM.create(createOptions);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    // Older builds don't know expectedInputs/Outputs
    session = await LM.create({ signal, monitor, initialPrompts: createOptions.initialPrompts });
  }

  try {
    const lines = unpinned.map((t, i) => {
      const title = (t.title || 'Untitled').replace(/\s+/g, ' ').slice(0, SMART_TITLE_MAX);
      const site = siteOf(t.url || t.pendingUrl || '')?.key || '';
      return `${i + 1}. ${title}${site ? ` (${site})` : ''}`;
    });
    const prompt = `Group these ${unpinned.length} tabs:\n${lines.join('\n')}`;
    const answer = await session.prompt(prompt, { responseConstraint: RESPONSE_SCHEMA, signal });
    const groups = parseSmartGroups(answer, unpinned);
    let grouped = 0;
    for (const g of groups) {
      if (signal?.aborted) break;
      await makeGroup(g.tabs, g.name);
      grouped += g.tabs.length;
    }
    return { groups: groups.length, tabs: grouped, pinnedSkipped, leftAlone: unpinned.length - grouped };
  } finally {
    session.destroy?.();
  }
}
