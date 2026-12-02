# Chrome Web Store listing — v0.6.0

Copy these into the Developer Dashboard. Upload `dist/scrollable-tabs-0.6.0.zip`
(build it with `./scripts/package.sh`).

## Package

| Field | Value |
|---|---|
| Version | 0.6.0 |
| Minimum Chrome | 104 |
| Upload | `dist/scrollable-tabs-0.6.0.zip` |

## Store listing tab

**Name:** Scrollable Tabs

**Summary** (from the manifest, 132 characters max):
> A horizontal, scrollable strip of all your tabs: search, filter, multi-select and manage them from the toolbar.

**Description:**

```
Scrollable Tabs brings back the idea of Chrome's experimental scrollable tab strip: every open tab in one horizontal, scrollable row, right from your toolbar. No more squinting at tabs squeezed down to a sliver.

ALL YOUR TABS IN ONE STRIP
• Pinned tabs and your tab groups (with their names and colours) are shown in order
• The current tab is centred when you open the popup
• Collapse groups to save space; scroll with the mouse wheel, trackpad or the navigation buttons
• Hover a tab to see its full title and site

FIND TABS FAST
• Just start typing to search titles and URLs; Enter opens the first match
• Filter to tabs that are playing audio or muted, pinned, in a group, or not in a group
• Find clutter: duplicate copies of the same page, and tabs you haven't opened in days

ORGANISE BY DRAGGING
• Drag a tab (or all selected tabs) to a new place; drop it on a group's name to add it to that group
• Group selected tabs in one go: together under a name, by site, or by topic with Chrome's built-in on-device AI (where available; nothing leaves your computer)

OFFLOAD TABS WITHOUT LOSING THEM
• Save & close: put selected tabs away as a named stash and free up your browser
• The Library keeps your stashes: reopen all or one, rename, search, copy as Markdown, export and import
• Closed something by mistake? Undo (or Ctrl/Cmd+Z) brings the tabs back where they were
• Optional Journeys: see how you reached each page (link, search, typed, opened from another tab) as a trail, and copy it for an AI assistant to explain what you were exploring. Off until you turn it on, and kept only on your device

SELECT MANY TABS AND ACT ON THEM AT ONCE
• Ctrl/Cmd+click to select, Shift+click for a range, Ctrl/Cmd+A for all shown tabs
• Close, mute, pin, move to the front (right after your pinned tabs) or move to a new window
• Safe by design: actions only touch the tabs you can see, pinned tabs are never closed in bulk, and closing many tabs asks for confirmation

QUICK ACTIONS FOR ANY TAB
• Pin, mute, reload, copy URL, duplicate, open a new tab next to it, move to a new window or close
• Middle-click a tab to close it

YOURS TO ADJUST
• Light, dark or system theme
• Popup width, tab titles, tab counter, auto-centre, keyboard navigation and scroll speed

PRIVATE
Everything happens inside your browser. Scrollable Tabs has no servers, no analytics and no tracking, and it never reads the content of the pages you visit.

Open source: https://github.com/SKM162/Scrollable-tabs-extension
```

**Category:** Productivity → Tools (or "Workflow & Planning")
**Language:** English

**Graphics:**
- Icon: `assets/icons/icon128.png`
- Screenshots (1280×800): `store/screenshot-1-strip.png`, `store/screenshot-2-search.png`, `store/screenshot-3-selection.png`
- Small promo tile (440×280) and marquee (1400×560): `assets/promo/` on the `homepage` branch (unchanged)

**Homepage URL:** https://skm162.github.io/Scrollable-tabs-extension/
**Support URL:** https://github.com/SKM162/Scrollable-tabs-extension/issues

## Privacy practices tab

**Single purpose:**
> View and manage the tabs of the current window in a horizontal, scrollable list in the toolbar popup.

**Permission justifications:**

| Permission | Justification |
|---|---|
| `tabs` | Read the title, URL and state (active, pinned, audible, muted) of open tabs to list and search them in the popup, and to switch, close, pin, mute, reload, duplicate and move tabs when the user asks. |
| `tabGroups` | Show each tab group's name and colour in the strip and keep grouped tabs together; put tabs into or out of groups when the user drags them, groups the selected tabs, moves them to the front, or reopens closed or stashed tabs. |
| `storage` | Save the user's settings (theme, popup width, display options), remember collapsed groups for the browsing session, keep the tab lists the user stashes ("Save & close") and, only if they turn Journeys on, their journeys, keep an unsent feedback draft, and keep a small local log of recent errors that the user can choose to attach to a bug report. All of it stays on the device. |
| `favicon` | Show each tab's site icon from Chrome's own favicon cache, so the popup never fetches icons from the sites themselves. |
| `scripting` | Only for the optional "Keep Strip Open" mode: place the tab strip (the extension's own page, in a frame) on the page the user is viewing so it stays open while they click around. No page content is read or changed. |

**Optional permission `webNavigation`:** requested only when the user turns on "Record Journeys" (settings or Library) and removed when they turn it off. Used to know, for each page the user opens, which page it came from and whether they followed a link, searched or typed the address, so the Library can show their browsing as trails. Stored only in `chrome.storage.local` on the device, deleted after the retention period the user picks (7/30/90 days) or on demand, never recorded for incognito tabs and never transmitted.

**Host permissions:** none required. `<all_urls>` is an *optional* host permission, requested only when the user turns on "Keep Strip Open" in settings and given back when they turn it off. It is used solely to show the strip on the pages the user visits; nothing is read from or sent about those pages.

**Remote code:** No, I am not using remote code. (All JavaScript is in the package; there are no remote scripts, `eval` or Wasm.)

**Data usage:** tick nothing. The extension does not collect or transmit any user data: tab information is only read locally to draw the popup. Stashes and opt-in Journeys (page URLs and titles) are kept in local extension storage on the user's device and never leave it; the on-device AI grouping uses Chrome's built-in model, so tab titles stay on the device too. (If the dashboard asks about "Web history", it is handled locally only and not collected.) The bug report form only builds a GitHub link; nothing is sent unless the user reviews and submits the issue on GitHub themselves.

Certify all three statements (not sold to third parties; not used for unrelated purposes; not used for creditworthiness or lending).

**Privacy policy URL:** https://skm162.github.io/Scrollable-tabs-extension/privacy.html

## What's new in 0.6.0

```
• Drag tabs to reorder them or to move them into a group
• Group selected tabs: together, by site, or by topic with on-device AI
• Save & close: stash tabs in the Library to free up your browser, reopen them any time
• Filters for duplicate copies and for tabs you haven't used in days
• Undo after closing or stashing tabs (Ctrl/Cmd+Z)
• Optional Journeys: see how you got to each page and copy the trail for an AI to explain
• Keyboard shortcut to open the strip (Alt+Shift+S, changeable in Chrome)
• Surf Mode: the strip opens by itself whenever you switch tabs
• Keep Strip Open: dock the strip on pages so it stays open while you browse (Alt+Shift+D)
• Compact docked strip: one slim row, about as tall as Chrome's tab strip
• Right-click a tab for its menu
```

## What's new in 0.5.0

```
• Search bar: start typing anywhere to find tabs; Enter opens the first match
• Multi-select with batch close, mute, pin, move to front and move to a new window
• Move selected tabs to the front, right after your pinned tabs
• Hovered and current tab share the info bar; navigation stays available while selecting
• Middle-click to close; collapsed groups stay collapsed
• Bug report form that opens a pre-filled GitHub issue
• Many reliability fixes: tabs that failed to close, wrong-tab closes, scroll jumps and safer bulk closing
```
