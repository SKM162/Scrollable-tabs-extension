# Scrollable-tabs-extension 
![Badge](https://hitscounter.dev/api/hit?url=https%3A%2F%2Fgithub.com%2FSKM162%2FScrollable-tabs-extension&label=Visits&icon=lightning-charge-fill&color=%236610f2&message=&style=for-the-badge&tz=Indian%2FMaldives)

Chrome extension that mimics scrollable tab strip experimental feature of chrome (chrome://flags/#scrollable-tabstrip).

A Chrome extension that provides a horizontal, scrollable view of all open tabs in a popup window.

Made with AI and human touch <3.

## Features

- **Horizontal scrollable list** of all tabs, with pinned tabs and tab groups (names and colours)
- **Auto-focus on active tab** when popup opens
- **Click to switch** tabs
- **Real-time synchronization** with browser tab changes
- **Visual indicators** for audio playing and muted tabs
- **Hover info**: hovering a tab shows its full title and site in place of the current tab's
- **Search as you type**: start typing anywhere in the popup; Enter opens the first match
- **Filter tabs** by audio (playing or muted), pinned, grouped, or ungrouped status, plus two clutter finders: **Duplicate copies** (every extra copy of a page, so "select all + close" keeps one of each) and **Unused N+ days** (from Chrome's own last-used time; nothing is tracked)
- **Drag to reorder**: drag a tab, or one of the selected tabs to move them all, to a new place; dropping between grouped tabs or on a group's name puts it in that group. Pinned tabs stay among pinned tabs; Esc cancels
- **Group selected tabs**: together under a name, **by site** (mail.google.com + docs.google.com → "google"), or **by topic** with Chrome's built-in on-device model when your Chrome has it (titles and sites only; nothing leaves the device). Or remove them from groups
- **Save & close (stash)**: put the selected tabs away in the **Library** to free up the browser. Reopen a whole stash (in place or a new window, with its groups) or single tabs, rename, search, copy as Markdown, export / import JSON
- **Undo close**: closing or stashing tabs from the strip shows *Undo* (also <kbd>Ctrl/Cmd</kbd>+<kbd>Z</kbd>); tabs come back in their place, pinned and in their group
- **Journeys (opt-in)**: records how you reached each page (followed a link, searched, typed, opened from another tab) and shows it as trails in the Library, with *Copy for AI* / Markdown / JSON export so an assistant can explain what you were exploring. Off by default; asks for Chrome's navigation access only when turned on and gives it back when off; kept only on your device for 7/30/90 days; never in incognito
- **Multi-select** (Ctrl/Cmd+click, Shift+click for ranges, Ctrl/Cmd+A) with batch close, mute, pin, **move to front** (right after pinned tabs) and move to a new window. Batch actions only touch tabs you can see, and closing many tabs asks for confirmation
- **Middle-click** a tab to close it, **right-click** it for its menu; collapsed groups stay collapsed while the popup is open
- **Light / dark / system theme** and adjustable popup width, scroll speed and display options
- **Keyboard shortcut** to open the strip: <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> (change it at `chrome://extensions/shortcuts`)
- **Surf mode**: the strip opens by itself every time you switch tabs, and stays open after you pick a tab from it (Chrome 127+)
- **Keep strip open**: docks the strip at the top or bottom of the page so it stays open while you click around and follows you to every tab; toggle with <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>, hide it on one page with <kbd>Esc</kbd>. By default the docked strip uses a **compact** one-row layout about as tall as Chrome's tab strip (icon chips, hover for titles, right-click a tab for its menu); a **full** layout matching the popup is in settings. Asks for access to all sites only when you turn it on (used only to place the strip), and can't appear on `chrome://` pages, the New Tab page or the Web Store
- **Bug report / feedback form** that opens a pre-filled GitHub issue (no data is sent until you submit it there)

Keyboard shortcuts are listed on the settings page.

![screenshot of extension](store/screenshot-1-strip.png)

Website: https://skm162.github.io/Scrollable-tabs-extension/ · [Privacy policy](https://skm162.github.io/Scrollable-tabs-extension/privacy.html)

## Installation

Get it from [Chrome web store](https://chromewebstore.google.com/detail/scrollable-tabs/beneiafglkilogdikodimmbmnkbpnnba)

OR

### Load Extension locally:
Official reference: https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked
1. Clone or download and extract the repository.
1. Open Chrome and navigate to `chrome://extensions/`
2. Enable "Developer mode" (toggle icon at top right)
3. Click "Load unpacked" (at top left)
4. Select the extension directory cloned or downloaded.

### Build the Chrome Web Store package
```sh
./scripts/package.sh   # -> dist/scrollable-tabs-<version>.zip (runtime files only)
```
Listing text, permission justifications and screenshots are in [`store/`](store/listing.md).

## Usage

Click the extension icon in the Chrome toolbar to open the tab navigator popup. The active tab will be automatically be focussed.

### Current Status (will be removed once stable at basic level.)

**Phase 1 (MVP) - ✅ Complete**
- Base popup with horizontal tab list
- Click to switch tabs
- Auto-center on active tab
- Real-time tab sync
- Tab group support

**Phase 2 - ✅ Complete**
- Navigation
- Basic settings (popup window size, auto focus on current tab, tab titles, current tab count)
- Basic tab menu options (close, pin/unpin, mute/unmute)

**Phase 3 - ✅ Complete**
- Better UI/UX for tab menu options
- fix scroll focus change after tab closing and tab not closing sometimes.
- fix smooth scrolling
- fix loading of thumbnails at each start, caching implemented.
- fix group closing icons
- Light/dark theme support
- new tab creation
- fix picture in picture handling (tab's pip status not supported by chrome.). fixed audio playing indication.

**Phase 4 - ✅ Complete**
- filtering tabs

**Phase 5 - in progress**
- ✅ tab search
- ✅ multi-select with batch actions (close, mute, pin, move to front, move to new window)
- ✅ tab reordering (drag and drop, move to front)
- ✅ grouping (together, by site, by topic with on-device AI)
- ✅ offloading: stashes, unused/duplicate filters, undo close
- ✅ journeys (opt-in) with AI-ready export
- next: "How did I get here?" from a tab's menu, auto-suggest stashing idle tabs, per-site journey exclusions

## Contributions are welcomed!

# Attributions
Default thumbnail for tabs - [By Sarang - Own work, Public Domain](https://commons.wikimedia.org/w/index.php?curid=18827703)

## License

Apache License 2.0 — see [LICENSE](LICENSE).
