/** @fileoverview Scrollable Tabs - Main Popup Logic */

import {
  DEFAULT_SETTINGS,
  DOCK,
  SELECTORS,
  POPUP_DIMENSIONS,
  CLASSES,
  THEMES,
  ICONS,
  TabManager,
  ScrollManager,
  DropdownManager,
  SelectionManager,
  DragReorder,
  UNDO,
  groupTogether,
  groupBySite,
  ungroupTabs,
  smartGroup,
  smartGroupAvailability,
  snapshotTabs,
  restoreTabs,
  createDropdownMenu,
  createKeyboardNavigator,
  enableKeyboardNavigation,
  saveScrollAnchor,
  restoreScrollAnchor,
  handleDropdownAction,
  DROPDOWN_ACTIONS,
  withTabEditRetry,
  removeTabs,
  showMessage,
  setIcon,
  $,
  $$
} from '../modules/index.js';
import { loadSettings, saveSettings } from '../utils/storage.js';
import { saveStash, deleteStash } from '../utils/library.js';
import { installErrorLog } from '../utils/errorLog.js';

installErrorLog('popup');

/** chrome.tabGroups.TAB_GROUP_ID_NONE (-1) */
const NO_GROUP = chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1;

const params = new URLSearchParams(location.search);
/** Running inside a page as the docked strip (content/dock.js), not the toolbar popup */
const IS_DOCKED = params.get('dock') === '1' && window.top !== window;

/**
 * popup.html is web-accessible (the dock frames it), so any site could frame
 * it too. In a frame, only run with a one-time token issued to our own dock.
 * @returns {Promise<boolean>}
 */
async function verifyFrame() {
  if (window.top === window) return true;
  const token = params.get('token');
  if (!IS_DOCKED || !token) return false;
  const key = DOCK.TOKEN_PREFIX + token;
  try {
    const { [key]: valid } = await chrome.storage.session.get(key);
    await chrome.storage.session.remove(key);
    return valid === true;
  } catch {
    return false;
  }
}

class TabNavigator {
  constructor() {
    this.settings = { ...DEFAULT_SETTINGS };
    this.tabManager = null;
    this.scrollManager = null;
    this.dropdownManager = null;
    this.selectionManager = null;
    this.keyboardHandler = null;
    this.cleanupFns = [];
    this.elements = {};
  }

  async init() {
    if (!(await verifyFrame())) {
      document.body.replaceChildren();
      return;
    }
    if (IS_DOCKED) document.documentElement.classList.add('docked');

    // Cache DOM elements after DOM is ready
    this.cacheElements();
    
    // Start the tab query while settings load instead of one after the other
    const tabsPromise = chrome.tabs.query({ currentWindow: true }).catch(() => null);
    await this.loadSettings();
    if (IS_DOCKED) this.setupDockLayout();
    const days = Number(this.settings.unusedDays) || DEFAULT_SETTINGS.unusedDays;
    if (this.elements.unusedLabel) this.elements.unusedLabel.textContent = `Unused ${days}+ day${days === 1 ? '' : 's'}`;
    this.setupTheme();
    this.setupIcons();
    this.setupDimensions();
    this.setupManagers();
    this.setupEventListeners();

    await this.tabManager.loadCollapsedState();
    const initialTabs = await tabsPromise;
    if (initialTabs) this.tabManager.tabs = initialTabs;
    await this.refreshTabList(false, false, { skipFetch: !!initialTabs });
  }
  
  cacheElements() {
    this.elements = {
      tabContainer: $(SELECTORS.TAB_CONTAINER),
      tabCounter: $(SELECTORS.TAB_COUNTER),
      popupContainer: $(SELECTORS.POPUP_CONTAINER),
      currentTabTitle: $(SELECTORS.CURRENT_TAB_TITLE),
      currentTabUrl: $(SELECTORS.CURRENT_TAB_URL),
      currentTabInfo: $(SELECTORS.CURRENT_TAB_INFO),
      hoveredTabTitle: $(SELECTORS.HOVERED_TAB_TITLE),
      hoveredTabUrl: $(SELECTORS.HOVERED_TAB_URL),
      hoveredTabInfo: $(SELECTORS.HOVERED_TAB_INFO),
      tabCounterWrapper: $(SELECTORS.TAB_COUNTER_WRAPPER),
      themeToggleBtn: $(SELECTORS.THEME_TOGGLE_BTN),
      settingsBtn: $(SELECTORS.SETTINGS_BTN),
      searchInput: $(SELECTORS.SEARCH_INPUT),
      filterDropdown: $(SELECTORS.FILTER_DROPDOWN),
      filterBtn: $(SELECTORS.FILTER_BTN),
      filterMenu: $(SELECTORS.FILTER_MENU),
      filterResults: $(SELECTORS.FILTER_RESULTS),
      clearFiltersBtn: $(SELECTORS.CLEAR_FILTERS_BTN),
      clearFiltersBtnInline: $(SELECTORS.CLEAR_FILTERS_BTN_INLINE),
      selectionModeBtn: $(SELECTORS.SELECTION_MODE_BTN),
      bugReportBtn: $(SELECTORS.BUG_REPORT_BTN),
      dockCloseBtn: $('#dockCloseBtn'),
      searchIcon: $('#searchIcon'),
      selectionCount: $('#selectionCount'),
      selectionSummary: $('#selectionSummary'),
      selectionHint: $('#selectionHint'),
      tabInfoSlot: $('#tabInfoSlot'),
      selectionBar: $('#selectionBar'),
      selectAllBtn: $('#selectAllBtn'),
      deselectAllBtn: $('#deselectAllBtn'),
      batchFrontBtn: $('#batchFrontBtn'),
      batchGroupBtn: $('#batchGroupBtn'),
      batchStashBtn: $('#batchStashBtn'),
      libraryBtn: $('#libraryBtn'),
      unusedLabel: $('#unusedLabel'),
      unusedCount: $('#unusedCount'),
      groupMenu: $('#groupMenu'),
      groupNameForm: $('#groupNameForm'),
      groupNameInput: $('#groupNameInput'),
      duplicateCount: $('#duplicateCount'),
      batchCloseBtn: $('#batchCloseBtn'),
      batchMuteBtn: $('#batchMuteBtn'),
      batchPinBtn: $('#batchPinBtn'),
      batchWindowBtn: $('#batchWindowBtn')
    };
  }

  async loadSettings() {
    this.settings = await loadSettings(DEFAULT_SETTINGS);
  }

  setupTheme() {
    const themeSetting = this.settings.theme || THEMES.AUTO;
    this.applyTheme(themeSetting);

    // In "auto", follow the OS switching between light and dark while open
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => {
      if ((this.settings.theme || THEMES.AUTO) !== THEMES.AUTO) return;
      this.applyTheme(THEMES.AUTO);
      this.updateThemeButton();
    };
    media.addEventListener('change', onSystemThemeChange);
    this.cleanupFns.push(() => media.removeEventListener('change', onSystemThemeChange));
    
    this.elements.themeToggleBtn?.addEventListener('click', () => {
      this.toggleTheme();
    });
  }

  updateThemeButton() {
    const dark = document.documentElement.getAttribute('data-theme') === THEMES.DARK;
    setIcon(this.elements.themeToggleBtn, dark ? 'DARK_MODE' : 'LIGHT_MODE');
    if (this.elements.themeToggleBtn) {
      this.elements.themeToggleBtn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    }
  }

  setupIcons() {
    this.updateThemeButton();
    setIcon(this.elements.settingsBtn, 'SETTINGS');
    setIcon(this.elements.filterBtn, 'FILTER');
    setIcon(this.elements.clearFiltersBtnInline, 'CLEAR_SEARCH');
    setIcon(this.elements.searchIcon, 'SEARCH');
    setIcon(this.elements.tabCounterWrapper?.querySelector('.tab-counter-icon'), 'TAB_COUNTER');
    setIcon(this.elements.selectionModeBtn, 'SELECT');
    setIcon(this.elements.bugReportBtn, 'BUG');
    setIcon(this.elements.dockCloseBtn, 'CLEAR_SEARCH');
    setIcon(this.elements.selectAllBtn, 'SELECT_ALL');
    setIcon(this.elements.deselectAllBtn, 'DESELECT_ALL');
    setIcon(this.elements.batchFrontBtn, 'MOVE_TO_FRONT');
    setIcon(this.elements.batchGroupBtn, 'GROUP_TABS');
    setIcon(this.elements.batchStashBtn, 'STASH');
    setIcon(this.elements.libraryBtn, 'LIBRARY');
    setIcon(this.elements.batchCloseBtn, 'CLOSE_TABS');
    // Same icons as the per-tab dropdown menu; mute/pin switch to unmute/unpin
    // in updateBatchActionIcons() when every selected tab is already muted/pinned
    setIcon(this.elements.batchMuteBtn, 'MUTE');
    setIcon(this.elements.batchPinBtn, 'PIN');
    setIcon(this.elements.batchWindowBtn, 'OPEN_IN_NEW_WINDOW');
  }

  applyTheme(themeSetting) {
    let effectiveTheme = themeSetting;
    
    if (themeSetting === THEMES.AUTO) {
      effectiveTheme = window.matchMedia('(prefers-color-scheme: dark)').matches 
        ? THEMES.DARK 
        : THEMES.LIGHT;
    }
    
    document.documentElement.setAttribute('data-theme', effectiveTheme);
  }

  toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme');
    const newTheme = currentTheme === THEMES.DARK ? THEMES.LIGHT : THEMES.DARK;
    
    document.documentElement.setAttribute('data-theme', newTheme);
    this.updateThemeButton();
    
    this.settings.theme = newTheme;
    // Persist the choice (previously it was only kept in memory and lost on close)
    saveSettings({ theme: newTheme });
  }

  /**
   * Docked strip: layout (compact one-row or full) and position follow the
   * settings live, so changing them doesn't need a page reload.
   */
  setupDockLayout() {
    const root = document.documentElement;
    const apply = () => {
      root.classList.toggle('compact', this.settings.dockStyle !== 'full');
      root.classList.toggle('show-active-title', !!this.settings.showTitles);
      root.dataset.dockPos = this.settings.dockPosition === 'top' ? 'top' : 'bottom';
    };
    apply();
    const onChange = (changes, area) => {
      if (area !== 'sync' || !(changes.dockStyle || changes.dockPosition)) return;
      for (const key of ['dockStyle', 'dockPosition']) {
        if (changes[key]) this.settings[key] = changes[key].newValue;
      }
      const wasCompact = root.classList.contains('compact');
      apply();
      this.setupDimensions();
      // Tab tooltips and the counter format depend on the layout
      if (wasCompact !== root.classList.contains('compact')) this.refreshTabList(false, false);
      this.reportDockHeight();
    };
    chrome.storage.onChanged.addListener(onChange);
    this.cleanupFns.push(() => chrome.storage.onChanged.removeListener(onChange));

    // Compact menus are pinned to the viewport; keep them next to their tab
    // when the dock grows to make room for them, or the strip scrolls
    const reposition = () => this.positionCompactMenu();
    window.addEventListener('resize', reposition);
    this.elements.tabContainer.addEventListener('scroll', reposition, { passive: true });
    this.cleanupFns.push(() => window.removeEventListener('resize', reposition));
  }

  isCompact() {
    return IS_DOCKED && document.documentElement.classList.contains('compact');
  }

  /**
   * Tell the page how tall the docked strip is. While a menu is open the
   * compact strip borrows extra room from the page for it (the frame is
   * transparent there and a click on it just closes the menu).
   */
  reportDockHeight() {
    if (!IS_DOCKED) return;
    const menuOpen = this.dropdownManager?.isOpen() ||
      this.elements.filterMenu?.classList.contains('visible') ||
      this.isGroupMenuOpen();
    const extra = this.isCompact() && menuOpen ? DOCK.OVERLAY_SPACE : 0;
    window.parent.postMessage(
      { type: DOCK.MSG_HEIGHT, height: this.elements.popupContainer.offsetHeight + extra }, '*');
  }

  /** Compact layout: place the open tab menu above (or below) its tab */
  positionCompactMenu() {
    if (!this.isCompact()) return;
    const menu = document.querySelector(`.${CLASSES.TAB_DROPDOWN_MENU}.${CLASSES.VISIBLE}`);
    const tabElement = menu?.closest(`.${CLASSES.TAB_ITEM}`);
    if (!menu || !tabElement) return;
    const rect = tabElement.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const left = Math.min(Math.max(4, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 4);
    const above = document.documentElement.dataset.dockPos !== 'top';
    menu.style.left = `${Math.max(4, left)}px`;
    menu.style.right = 'auto';
    menu.style.top = `${above ? rect.top - height - 6 : rect.bottom + 6}px`;
  }

  setupDimensions() {
    if (IS_DOCKED) {
      // The dock spans the page; tell it how tall the strip is
      this.elements.popupContainer.style.height = this.isCompact()
        ? ''
        : `${POPUP_DIMENSIONS.DEFAULT_HEIGHT}px`;
      if (!this._dockObserver) {
        this._dockObserver = new ResizeObserver(() => this.reportDockHeight());
        this._dockObserver.observe(this.elements.popupContainer);
        this.cleanupFns.push(() => this._dockObserver.disconnect());
      }
      return;
    }
    const w = Math.min(
      Math.max(POPUP_DIMENSIONS.MIN_WIDTH, this.settings.popupWidth || 500),
      POPUP_DIMENSIONS.MAX_WIDTH
    );
    this.elements.popupContainer.style.width = `${w}px`;
    this.elements.popupContainer.style.height = `${POPUP_DIMENSIONS.DEFAULT_HEIGHT}px`;
  }

  setupManagers() {
    // Tabs we asked Chrome to close and whose removal we're still waiting on
    this._closingTabIds = new Set();
    // Render state: a refresh requested while one is running is queued, not dropped
    this._isRendering = false;
    this._renderQueued = false;
    // A refresh requested while a tab's dropdown menu is open is deferred until it
    // closes, so background tab updates (title/favicon changes) can't rebuild the
    // DOM under the user's cursor and destroy the menu they're about to click.
    this._refreshDeferred = false;
    // Once the user scrolls/clicks we stop auto-centering on 'resize'
    this._userInteracted = false;

    // Selection manager
    this.selectionManager = new SelectionManager({
      onSelectionChange: (selectedTabs) => {
        this.tabManager.updateSelectionState(new Set(selectedTabs));
        this.cancelCloseConfirmation();
        this.updateSelectionInfo();
      },
      onSelectionModeChange: (isActive) => {
        // Per-tab menus are hidden in selection mode; don't leave one open
        if (isActive) this.dropdownManager?.closeAll();
        else this.closeGroupMenu();
        this.elements.popupContainer.classList.toggle(CLASSES.SELECTION_MODE, isActive);
        this.elements.selectionModeBtn?.classList.toggle(CLASSES.ACTIVE, isActive);
        this.elements.selectionModeBtn?.setAttribute('aria-pressed', String(isActive));
        if (this.elements.selectionModeBtn) {
          this.elements.selectionModeBtn.title = isActive ? 'Exit selection mode (Esc)' : 'Select multiple tabs';
        }
        this.cancelCloseConfirmation();
        this.updateSelectionInfo();
      }
    });

    // Tab manager
    this.tabManager = new TabManager({
      container: this.elements.tabContainer,
      settings: this.settings,
      isSelected: (tabId) => this.selectionManager.isSelected(tabId),
      onSectionToggle: () => this.pruneSelectionToVisible(),
      onTabMiddleClick: (tab) => {
        this.dropdownManager.closeAll();
        this.closeTab(tab);
      },
      onClearFilters: () => this.clearAllFilters(),
      onTabClick: async (tabId, event) => {
        if (this.selectionManager.isInSelectionMode() ||
            event?.ctrlKey || event?.metaKey || event?.shiftKey) {
          this.selectionManager.toggleTab(tabId, event, this.tabManager.getVisibleTabs());
          return;
        }
        try {
          await withTabEditRetry(() => chrome.tabs.update(tabId, { active: true }));
        } catch (err) {
          console.error('Failed to activate tab:', err);
        }
        this.afterTabSwitch();
      },
      onTabHover: (tab) => this.updateHoveredTabInfo(tab),
      onTabHoverEnd: () => this.clearHoveredTabInfo(),
      onDropdownAction: (action, tab, tabElement) => {
        if (action === 'toggle') {
          this.dropdownManager.toggle(tabElement, tab, this.elements.popupContainer);
          this.reportDockHeight();
          this.positionCompactMenu();
        } else if (action === 'close') {
          this.dropdownManager.closeAll();
          this.closeTab(tab);
        } else {
          this.dropdownManager.closeAll();
          handleDropdownAction(action, tab).then(ok => {
            if (!ok) showMessage('That action could not be completed', 'error');
            else if (action === DROPDOWN_ACTIONS.COPY_URL) showMessage('URL copied', 'success');
          });
        }
      }
    });

    // Scroll manager
    this.scrollManager = new ScrollManager(this.elements.tabContainer, {
      scrollSpeed: this.settings.scrollSpeed,
      onScrollStart: () => {},
      onScrollEnd: () => {}
    });
    this.scrollManager.setup();

    // Dropdown manager
    this.dropdownManager = new DropdownManager({
      createMenu: (tab) => createDropdownMenu(tab, (action, t) => {
        this.tabManager.onDropdownAction(action, t);
      }),
      onClose: () => {
        this.reportDockHeight();
        if (this._refreshDeferred) {
          this._refreshDeferred = false;
          this.refreshTabList();
        }
      }
    });
    this.dropdownManager.setup();

    // Drag a tab (or the selected tabs) to reorder or regroup
    this.dragReorder = new DragReorder({
      container: this.elements.tabContainer,
      getTab: (tabId) => this.tabManager.getTab(tabId),
      getDraggedTabs: (tabId) => {
        if (this.selectionManager.isInSelectionMode() && this.selectionManager.isSelected(tabId)) {
          return this.getActionableSelection();
        }
        return [this.tabManager.getTab(tabId)];
      },
      canStart: () => !this.dropdownManager.isOpen() && !this.isGroupMenuOpen(),
      onDrop: async ({ moved, groupTitle }) => {
        if (moved > 1 || groupTitle !== undefined) {
          const what = `${moved} tab${moved === 1 ? '' : 's'}`;
          showMessage(groupTitle !== undefined
            ? `${what} added to ${groupTitle ? `“${groupTitle}”` : 'the group'}`
            : `${what} moved`, 'success');
        }
        await this.refreshTabList(false, true);
      },
      onError: (err) => {
        console.error('Drag and drop failed:', err);
        showMessage('Could not move the tab there', 'error');
        this.refreshTabList(false, true);
      },
      onDragEnd: () => {
        if (this._refreshDeferred && !this.dropdownManager.isOpen()) {
          this._refreshDeferred = false;
          this.refreshTabList();
        }
      }
    });
    this.dragReorder.setup();

    // Keyboard. Always installed: only arrow/Home/End/Enter tab switching
    // depends on the "Keyboard Navigation" setting.
    this.keyboardHandler = createKeyboardNavigator({
      navEnabled: !!this.settings.keyboardNav,
      getTabs: () => this.tabManager.getVisibleTabs(),
      onTabChange: (tabId) => {
        this._revealActiveOnSync = true;
        return withTabEditRetry(() => chrome.tabs.update(tabId, { active: true }))
          .catch(err => console.error('Failed to activate tab:', err));
      },
      // Enter = "done": closes the popup; the docked strip just stays
      onClose: () => { if (!IS_DOCKED) window.close(); },
      onSelectAll: () => this.selectAllVisible(),
      onDelete: () => {
        if (!this.selectionManager.isInSelectionMode() ||
            this.selectionManager.getSelectionCount() === 0) return false;
        this.batchCloseSelected();
        return true;
      },
      onTypeToSearch: (char) => {
        const input = this.elements.searchInput;
        if (!input) return;
        input.focus();
        input.value += char;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      },
      // Escape peels back one layer at a time; only with nothing left to undo
      // does it fall through (and Chrome closes the popup).
      onEscape: () => {
        if (this.dropdownManager.isOpen()) {
          this.dropdownManager.closeAll();
          return true;
        }
        if (this.elements.filterMenu?.classList.contains('visible')) {
          this.closeFilterMenu();
          return true;
        }
        if (this.isGroupMenuOpen()) {
          this.closeGroupMenu();
          return true;
        }
        if (this.tabManager.hasActiveFilters()) {
          this.clearAllFilters();
          return true;
        }
        if (document.activeElement === this.elements.searchInput) {
          this.elements.searchInput.blur();
          return true;
        }
        if (this.selectionManager.isInSelectionMode()) {
          this.selectionManager.exitSelectionMode();
          return true;
        }
        // Nothing left to undo: Chrome closes the popup itself; the dock asks
        // the page to hide it
        if (IS_DOCKED) {
          this.closeView();
          return true;
        }
        return false;
      }
    });
    this.cleanupFns.push(enableKeyboardNavigation(this.keyboardHandler));
  }

  /**
   * After switching to a tab from the strip. The popup normally closes; in
   * Surf mode it stays so you can keep hopping between tabs, and the docked
   * strip in the old tab goes away by itself as that tab is hidden.
   */
  afterTabSwitch() {
    if (IS_DOCKED || this.settings.surfMode) return;
    window.close();
  }

  /** Close the popup, or hide the docked strip on this page */
  closeView() {
    if (IS_DOCKED) {
      window.parent.postMessage({ type: DOCK.MSG_CLOSE }, '*');
    } else {
      window.close();
    }
  }

  closeFilterMenu() {
    const wasOpen = this.elements.filterMenu?.classList.contains('visible');
    this.elements.filterMenu?.classList.remove('visible');
    this.elements.filterBtn?.setAttribute('aria-expanded', 'false');
    if (wasOpen) this.reportDockHeight();
  }

  setupEventListeners() {
    // Selection mode + batch actions
    this.elements.selectionModeBtn?.addEventListener('click', () => {
      this.selectionManager.toggleSelectionMode();
    });
    this.elements.selectAllBtn?.addEventListener('click', () => this.selectAllVisible());
    this.elements.deselectAllBtn?.addEventListener('click', () => this.selectionManager.deselectAll());
    this.elements.batchCloseBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.batchCloseSelected();
    });
    this.elements.batchFrontBtn?.addEventListener('click', () => this.batchMoveToFront());
    this.setupGroupMenu();
    this.elements.batchStashBtn?.addEventListener('click', () => this.batchStashSelected());
    this.elements.libraryBtn?.addEventListener('click', () => this.openExtensionPage('library/library.html'));
    // Ctrl/Cmd+Z reopens the tabs closed last (outside text fields)
    const onUndoKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable]')) return;
      if (!this._lastClosed) return;
      e.preventDefault();
      this.undoLastClose();
    };
    document.addEventListener('keydown', onUndoKey);
    this.cleanupFns.push(() => document.removeEventListener('keydown', onUndoKey));
    this.elements.batchMuteBtn?.addEventListener('click', () => this.batchMuteSelected());
    this.elements.batchPinBtn?.addEventListener('click', () => this.batchPinSelected());
    this.elements.batchWindowBtn?.addEventListener('click', () => this.batchMoveToWindow());
    // Any click elsewhere cancels a pending "confirm close"
    document.addEventListener('click', (e) => {
      if (!this.elements.batchCloseBtn?.contains(e.target)) this.cancelCloseConfirmation();
    });

    // Bug report / feedback form (opens in a tab; the popup is too small for a form)
    this.elements.bugReportBtn?.addEventListener('click', () => this.openExtensionPage('feedback/feedback.html'));

    this.elements.dockCloseBtn?.addEventListener('click', () => this.closeView());

    // Settings button
    $(SELECTORS.SETTINGS_BTN)?.addEventListener('click', () => {
      chrome.runtime.openOptionsPage();
    });

    // Filter dropdown toggle
    this.elements.filterBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const menu = this.elements.filterMenu;
      if (!menu) return;
      const open = menu.classList.toggle('visible');
      this.elements.filterBtn.setAttribute('aria-expanded', String(open));
      if (open) {
        this.dropdownManager.closeAll();
        this.closeGroupMenu();
        this.updateDuplicateCount();
      }
      this.reportDockHeight();
    });

    // Close dropdown when clicking outside
    document.addEventListener('click', (e) => {
      if (this.elements.filterDropdown && !this.elements.filterDropdown.contains(e.target)) {
        this.closeFilterMenu();
      }
    });

    // The compact search box is just its icon until used: clicking anywhere on
    // it (the icon included) starts a search
    $('#headerSearch')?.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      this.elements.searchInput?.focus();
    });

    // Search input
    this.elements.searchInput?.addEventListener('input', (e) => {
      this.tabManager.setFilter('searchText', e.target.value.trim());
      this.updateFilterResults();
      this._scrollToStartAfterRender = true;
      this.refreshTabList(false, false);
    });
    // Enter in the search box switches to the first match
    this.elements.searchInput?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const [first] = this.tabManager.getVisibleTabs();
      if (first) this.tabManager.onTabClick(first.id, e);
    });

    // Filter radio buttons (only one active at a time, can click to deselect)
    this.elements.filterMenu?.querySelectorAll('.filter-switch').forEach(label => {
      const radio = label.querySelector('input[type="radio"]');
      if (!radio) return;
      
      label.addEventListener('click', (e) => {
        e.preventDefault();
        
        if (radio.checked && this.tabManager.filters.radio === radio.dataset.filter) {
          radio.checked = false;
          this.tabManager.setFilter('radio', null);
        } else {
          radio.checked = true;
          this.tabManager.setFilter('radio', radio.dataset.filter);
        }
        
        this.updateFilterResults();
        this._scrollToStartAfterRender = true;
        this.refreshTabList(false, false);
      });
    });

    // Clear filters button
    this.elements.clearFiltersBtn?.addEventListener('click', () => {
      this.clearAllFilters();
    });

    // Inline clear filters button
    this.elements.clearFiltersBtnInline?.addEventListener('click', () => {
      this.clearAllFilters();
    });

    // Scroll buttons
    $(SELECTORS.SCROLL_FIRST_BTN)?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.scrollManager.scrollToFirst();
    });
    $(SELECTORS.SCROLL_PAGE_BACK_BTN)?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.scrollManager.scrollPageBack();
    });
    $(SELECTORS.SCROLL_PAGE_FWD_BTN)?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.scrollManager.scrollPageForward();
    });
    $(SELECTORS.SCROLL_LAST_BTN)?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.scrollManager.scrollToLast();
    });

    // Current tab info click
    this.elements.currentTabInfo?.addEventListener('click', () => {
      this.scrollToCurrentTab();
    });

    // Tab counter click
    this.elements.tabCounterWrapper?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.scrollToCurrentTab();
    });

    // Track user interaction so we stop auto-centering once they've moved around
    // Safety net: if the hovered tab's element is removed or replaced (closed,
    // re-rendered) its mouseleave never fires, so also reset when leaving the strip
    this.elements.tabContainer.addEventListener('mouseleave', () => this.clearHoveredTabInfo());

    const markInteracted = () => { this._userInteracted = true; };
    this.elements.tabContainer.addEventListener('wheel', markInteracted, { passive: true });
    this.elements.tabContainer.addEventListener('pointerdown', markInteracted);
    this.elements.popupContainer.querySelectorAll('.nav-btn-inline').forEach(btn => {
      btn.addEventListener('click', markInteracted);
    });

    // Window resize.
    // Chrome fires 'resize' on the action popup on many layout passes (hover,
    // opening a dropdown, ...) even when the size doesn't change. Re-centering
    // on each of those snapped the strip back to the active tab, moving the tab
    // the user was about to close out from under the cursor whenever the active
    // tab was scrolled out of view. Only react to real size changes, and only
    // before the user has started scrolling.
    let lastSize = `${window.innerWidth}x${window.innerHeight}`;
    const handleResize = () => {
      const size = `${window.innerWidth}x${window.innerHeight}`;
      if (size === lastSize) return;
      lastSize = size;
      if (this._userInteracted || this.dropdownManager.isOpen()) return;
      this.tabManager.highlightActiveTab();
      if (this.settings.autoCenter) {
        const activeTab = this.tabManager.getActiveTab();
        const element = activeTab && this.tabManager.findTabElement(activeTab.id);
        if (element) this.scrollManager.centerTab(element);
      }
    };
    window.addEventListener('resize', handleResize);
    this.cleanupFns.push(() => window.removeEventListener('resize', handleResize));

    // Chrome tab events
    this.setupChromeListeners();
  }

  setupChromeListeners() {
    // Debounced refresh to batch multiple rapid events
    this._refreshTimeout = null;
    const debouncedRefresh = () => {
      if (this._refreshTimeout) clearTimeout(this._refreshTimeout);
      this._refreshTimeout = setTimeout(() => {
        this._refreshTimeout = null;
        this.refreshTabList();
      }, 50);
    };

    const listeners = [
      {
        // Activation doesn't change the strip's structure: just re-read the tab
        // list and move the highlight instead of rebuilding the whole DOM.
        event: chrome.tabs.onActivated,
        handler: () => this.syncActiveTab()
      },
      { event: chrome.tabs.onCreated, handler: debouncedRefresh },
      {
        event: chrome.tabs.onRemoved,
        handler: (tabId) => {
          if (this._closingTabIds.has(tabId)) {
            // We closed it ourselves and already removed it from the DOM
            this.tabManager.forgetTab(tabId);
            this.updateTabCounter();
            this.updateFilterResults();
            return;
          }
          debouncedRefresh();
        }
      },
      { event: chrome.tabs.onMoved, handler: debouncedRefresh },
      { event: chrome.tabs.onAttached, handler: debouncedRefresh },
      { event: chrome.tabs.onDetached, handler: debouncedRefresh },
      // Chrome gives a tab a NEW id when it's discarded (Memory Saver) or
      // prerendered. Without this, the popup kept the old id and "Close" failed
      // silently with "No tab with id", so the tab came back on next open.
      { event: chrome.tabs.onReplaced, handler: debouncedRefresh },
      {
        event: chrome.tabs.onUpdated,
        handler: (tabId, changeInfo) => {
          // Only refresh on meaningful changes to avoid scroll jumps
          // Skip 'loading' status to prevent jumps during page reloads
          const shouldRefresh = (
            changeInfo.favIconUrl ||
            changeInfo.audible !== undefined ||
            changeInfo.mutedInfo !== undefined ||
            changeInfo.pinned !== undefined ||
            changeInfo.groupId !== undefined ||
            changeInfo.discarded !== undefined ||
            (changeInfo.status === 'complete' && !changeInfo.title) ||
            // Only update title if it's not a loading title change
            (changeInfo.title && !changeInfo.title.startsWith('http') && changeInfo.status !== 'loading')
          );

          if (shouldRefresh) {
            debouncedRefresh();
          }
        }
      }
    ];

    if (chrome.tabGroups?.onUpdated) {
      listeners.push({
        event: chrome.tabGroups.onUpdated,
        handler: (group) => {
          // Group title/colour changed: drop the cached info so it's re-read
          this.tabManager._groupInfoCache?.delete(group.id);
          debouncedRefresh();
        }
      });
    }

    listeners.forEach(({ event, handler }) => event?.addListener(handler));
    this.cleanupFns.push(() => {
      listeners.forEach(({ event, handler }) => event?.removeListener(handler));
    });
  }

  /**
   * Re-read tabs and move the active highlight without a full re-render
   */
  async syncActiveTab() {
    if (this._isRendering) {
      this._renderQueued = true;
      return;
    }
    await this.tabManager.fetchTabs();
    this._closingTabIds.forEach(id => this.tabManager.forgetTab(id));
    const activeTab = this.tabManager.getActiveTab();
    if (activeTab && !this.tabManager.findTabElement(activeTab.id) && !this.tabManager.hasActiveFilters()) {
      // Active tab isn't in the DOM (e.g. newly created): fall back to a full refresh
      return this.refreshTabList();
    }
    this.tabManager.highlightActiveTab();
    if (this._revealActiveOnSync) {
      // Keyboard navigation: keep the newly active tab on screen
      this._revealActiveOnSync = false;
      this.scrollManager.ensureVisible(activeTab && this.tabManager.findTabElement(activeTab.id));
    }
    this.updateCurrentTabInfo();
    this.updateTabCounter();
  }

  /**
   * Close a tab from the dropdown menu.
   *
   * The element is removed optimistically for a smooth UX, but the result of
   * chrome.tabs.remove() is now awaited. Previously it was fire-and-forget,
   * so when removal failed (stale id after a discard, tab being dragged, ...)
   * the tab vanished from the popup but stayed open in the browser.
   * @param {chrome.tabs.Tab} tab
   */
  async closeTab(tab) {
    // Ignore repeat requests for a tab that is already closing (e.g. a quick
    // double middle-click on its fading-out element). A second remove() would
    // fail and the fallback below could then close the neighbouring tab.
    if (this._closingTabIds.has(tab.id)) return;
    // Ids the popup already knows about: a tab Chrome replaced (discard /
    // prerender) always gets a NEW id, so none of these can be its replacement.
    const knownIds = new Set(this.tabManager.getTabs().map(t => t.id));
    this._closingTabIds.add(tab.id);
    const snapshotPromise = snapshotTabs([tab.id]).catch(() => []);
    this.selectionManager.deselectTab(tab.id);
    this._removeTabElement(tab.id);

    let closed = false;
    const snapshot = await snapshotPromise;
    try {
      await withTabEditRetry(() => chrome.tabs.remove(tab.id));
      closed = true;
    } catch (err) {
      // The id may be stale because Chrome replaced the tab (discard/prerender).
      // Look for the same tab (same window, position and URL) under its new id.
      try {
        const current = await chrome.tabs.query({ windowId: tab.windowId });
        const replacement = current.find(t =>
          !knownIds.has(t.id) && t.index === tab.index && t.url === tab.url);
        if (replacement) {
          this._closingTabIds.add(replacement.id);
          await withTabEditRetry(() => chrome.tabs.remove(replacement.id));
          closed = true;
          setTimeout(() => this._closingTabIds.delete(replacement.id), 1000);
        } else {
          console.error('Failed to close tab:', err);
        }
      } catch (retryErr) {
        console.error('Failed to close tab:', retryErr);
      }
    }

    if (closed) {
      this.tabManager.forgetTab(tab.id);
      this.updateTabCounter();
      this.updateFilterResults();
      // (a replacement tab found above has the same URL and place, so the
      // snapshot still brings back the right page)
      this.offerUndo(snapshot, `Closed “${snapshot[0]?.title || 'tab'}”`);
      // Keep the ids briefly so late onRemoved events are recognised as ours
      setTimeout(() => this._closingTabIds.delete(tab.id), 1000);
    } else {
      // Bring the view back in sync with reality: the tab is still open
      this._closingTabIds.delete(tab.id);
      await this.refreshTabList(false, true);
    }
  }

  async refreshTabList(forceCenter = false, force = false, { skipFetch = false } = {}) {
    // Don't rebuild the DOM under an open dropdown; refresh once it closes
    if (!force && (this.dropdownManager?.isOpen() || this.dragReorder?.isDragging())) {
      this._refreshDeferred = true;
      return;
    }
    // A refresh requested mid-render is queued instead of silently dropped,
    // otherwise the popup could keep showing stale tabs (e.g. a closed tab
    // re-appearing after changing a filter).
    if (this._isRendering) {
      this._renderQueued = true;
      return;
    }
    this._isRendering = true;

    try {
      if (!skipFetch) await this.tabManager.fetchTabs();
      // Tabs we're in the middle of closing shouldn't flash back in
      this._closingTabIds.forEach(id => this.tabManager.forgetTab(id));

      // Save scroll anchor before re-render (only if not forcing center)
      const anchor = (this.tabManager.isFirstRender || forceCenter)
        ? null
        : saveScrollAnchor(this.elements.tabContainer);

      await this.tabManager.render();
      // Drop selected tabs that were closed elsewhere or are now hidden by the
      // search/filter, so batch actions only ever touch tabs on screen.
      this.pruneSelectionToVisible();
      
      this.updateCurrentTabInfo();
      this.updateTabCounter();
      this.updateFilterResults();

      // Handle scroll position or auto-center
      if (this.tabManager.isFirstRender) {
        this.tabManager.markFirstRenderComplete();
        if (this.settings.autoCenter) {
          // Use requestAnimationFrame for smoother initial centering
          requestAnimationFrame(() => {
            this.centerOnActiveTabWithRetry(10, 50);
          });
        }
      } else if (forceCenter) {
        // Force center on active tab (e.g., after explicit user actions)
        this.centerOnActiveTabWithRetry(5, 50);
      } else if (this._scrollToStartAfterRender) {
        // The result set changed: show the first matches, not an old offset
        this.elements.tabContainer.scrollLeft = 0;
      } else {
        // Restore the previous scroll position synchronously, in the same task
        // as the DOM swap, so the user never sees (or clicks) an un-scrolled strip
        restoreScrollAnchor(this.elements.tabContainer, anchor);
      }
    } catch (error) {
      console.error('Error in refreshTabList:', error);
    } finally {
      this._scrollToStartAfterRender = false;
      this._isRendering = false;
      if (this._renderQueued) {
        this._renderQueued = false;
        this.refreshTabList();
      }
    }
  }

  /**
   * Center on active tab with retry logic for tabs that are still loading
   * @param {number} maxRetries - Maximum number of retry attempts
   * @param {number} delayMs - Delay between retries in milliseconds
   */
  centerOnActiveTabWithRetry(maxRetries = 10, delayMs = 50) {
    let attempts = 0;
    
    const tryCenter = () => {
      attempts++;
      const activeTab = this.tabManager.getActiveTab();
      
      if (activeTab) {
        // Expands the active tab's group if it's collapsed (a tab inside a
        // display:none section has no size, so centering on it scrolled to 0)
        const element = this.tabManager.revealTab(activeTab.id);
        
        if (element) {
          // Use requestAnimationFrame for smoother scrolling
          requestAnimationFrame(() => {
            this.scrollManager.centerTab(element);
          });
          return;
        }
      }
      
      // If not found and we have retries left, try again
      if (attempts < maxRetries) {
        setTimeout(tryCenter, delayMs);
      }
    };
    
    // Start immediately for faster response
    tryCenter();
  }

  scrollToCurrentTab() {
    const activeTab = this.tabManager.getActiveTab();
    if (!activeTab) return;

    // Expands its section if collapsed
    const tabElement = this.tabManager.revealTab(activeTab.id);
    if (!tabElement) return;

    setTimeout(() => {
      this.scrollManager.centerTab(tabElement);
    }, 50);
  }

  updateCurrentTabInfo() {
    const info = this.tabManager.getCurrentTabInfo();
    if (this.elements.currentTabTitle) {
      this.elements.currentTabTitle.textContent = info.title;
    }
    if (this.elements.currentTabUrl) {
      this.elements.currentTabUrl.textContent = info.hostname;
    }
  }

  updateHoveredTabInfo(tab) {
    const info = this.tabManager.getTabInfo(tab.id);
    if (info) {
      this.elements.hoveredTabTitle.textContent = info.title;
      this.elements.hoveredTabUrl.textContent = info.hostname;
      this.elements.tabInfoSlot?.classList.add('hovering');
    }
  }

  clearHoveredTabInfo() {
    this.elements.tabInfoSlot?.classList.remove('hovering');
  }

  updateTabCounter() {
    const counterText = this.tabManager.getTabCounterText();
    if (this.elements.tabCounter) {
      this.elements.tabCounter.textContent = counterText;
    }
  }

  updateFilterResults() {
    if (!this.elements.filterResults) return;

    if (this.tabManager.hasActiveFilters()) {
      const stats = this.tabManager.getFilterStats();
      this.elements.filterResults.textContent = `${stats.filtered}/${stats.total}`;
      this.elements.filterResults.title = `${stats.filtered} of ${stats.total} tabs match`;
    } else {
      this.elements.filterResults.textContent = '';
      this.elements.filterResults.title = '';
    }
    // Make an active toggle filter visible without opening the menu
    this.elements.filterBtn?.classList.toggle('has-filter', !!this.tabManager.filters.radio);
    if (this.elements.filterMenu?.classList.contains('visible')) this.updateDuplicateCount();
    this.updateClearFiltersButton();
  }

  clearAllFilters() {
    this.tabManager.clearFilters();
    if (this.elements.searchInput) {
      this.elements.searchInput.value = '';
    }
    this.elements.filterMenu?.querySelectorAll('.filter-switch input[type="radio"]').forEach(radio => {
      radio.checked = false;
    });
    this.updateFilterResults();
    // Back to the normal view: put the active tab in the middle again
    this.refreshTabList(true, false);
  }

  updateClearFiltersButton() {
    const hasFilters = !!this.tabManager.hasActiveFilters();
    this.elements.clearFiltersBtn?.classList.toggle('visible', hasFilters);
    this.elements.clearFiltersBtnInline?.classList.toggle('visible', hasFilters);
  }

  // ---------------------------------------------------------------------------
  // Selection
  // ---------------------------------------------------------------------------

  /** Select every tab currently on screen (respects search/filter and collapsed groups) */
  selectAllVisible() {
    const visible = this.tabManager.getVisibleTabs();
    this.selectionManager.selectAll(visible);
  }

  /**
   * Keep the selection limited to tabs the user can see.
   * Called after every render and when a group is collapsed.
   */
  pruneSelectionToVisible() {
    if (!this.selectionManager || this.selectionManager.getSelectionCount() === 0) return;
    const dropped = this.selectionManager.retainOnly(this.tabManager.getVisibleTabs().map(t => t.id));
    if (dropped > 0 && this.tabManager.getTabs().length > 0) {
      this.updateSelectionInfo();
    }
  }

  /**
   * Selected tabs that are actually actionable right now: still open AND visible.
   * Batch actions use only this list (never the raw selection set).
   * @returns {chrome.tabs.Tab[]}
   */
  getActionableSelection() {
    return this.tabManager.getVisibleTabs().filter(t => this.selectionManager.isSelected(t.id));
  }

  /** Update the selection toolbar (the info bar keeps showing the current tab) */
  updateSelectionInfo() {
    if (!this.selectionManager?.isInSelectionMode()) return;

    const count = this.selectionManager.getSelectionCount();
    const visibleCount = this.tabManager.getVisibleTabs().length;
    const filtered = !!this.tabManager.hasActiveFilters();
    const plural = visibleCount === 1 ? '' : 's';

    if (this.elements.selectionCount) {
      this.elements.selectionCount.textContent = String(count);
      this.elements.selectionCount.title = `${count} selected`;
    }
    this.elements.selectionBar?.classList.toggle('empty', count === 0);
    if (this.elements.selectionSummary) {
      this.elements.selectionSummary.textContent = count > 0
        ? `${count} of ${visibleCount}${filtered ? ' shown' : ''} selected`
        : `Click tabs to select${filtered ? ' (filtered)' : ''}`;
    }
    if (this.elements.selectionHint) {
      const hint = count > 0
        ? 'Shift+click for a range · Delete closes · Esc exits'
        : 'Ctrl/Cmd+A selects all shown · Esc exits';
      this.elements.selectionHint.textContent = hint;
      this.elements.selectionHint.title = hint;
    }
    this.updateBatchActionIcons();
    if (this.elements.selectAllBtn) {
      this.elements.selectAllBtn.title = filtered
        ? `Select all ${visibleCount} filtered tab${plural}`
        : `Select all ${visibleCount} tab${plural}`;
    }
  }

  /** Show Mute/Unmute and Pin/Unpin like the tab menu does, based on the selection */
  updateBatchActionIcons() {
    const selected = this.getActionableSelection();
    const allMuted = selected.length > 0 && selected.every(t => t.mutedInfo?.muted);
    const allPinned = selected.length > 0 && selected.every(t => t.pinned);
    const set = (btn, icon, title) => {
      if (!btn) return;
      if (btn.dataset.icon !== icon) {
        setIcon(btn, icon);
        btn.dataset.icon = icon;
      }
      btn.title = title;
    };
    set(this.elements.batchMuteBtn, allMuted ? 'UNMUTE' : 'MUTE', allMuted ? 'Unmute selected tabs' : 'Mute selected tabs');
    set(this.elements.batchPinBtn, allPinned ? 'UNPIN' : 'PIN', allPinned ? 'Unpin selected tabs' : 'Pin selected tabs');
    set(this.elements.batchWindowBtn, 'OPEN_IN_NEW_WINDOW', 'Move selected tabs to a new window');
  }

  cancelCloseConfirmation() {
    const btn = this.elements.batchCloseBtn;
    if (!btn || !btn.classList.contains('confirming')) return;
    clearTimeout(this._confirmTimer);
    btn.classList.remove('confirming');
    setIcon(btn, 'CLOSE_TABS');
    btn.title = 'Close selected tabs';
  }

  /**
   * Close the selected (visible) tabs.
   * Pinned tabs are skipped. Closing many tabs, or every remaining tab in the
   * window (which would close the window), needs a second click to confirm.
   */
  async batchCloseSelected() {
    const btn = this.elements.batchCloseBtn;
    const selected = this.getActionableSelection();
    const toClose = selected.filter(t => !t.pinned);
    const pinnedSkipped = selected.length - toClose.length;

    if (toClose.length === 0) {
      showMessage(pinnedSkipped ? 'Pinned tabs are not closed in bulk' : 'No tabs selected', 'error');
      return;
    }

    const closesWindow = toClose.length >= this.tabManager.getTabs().length;
    const needsConfirm = closesWindow || toClose.length >= 5;
    if (needsConfirm && !btn.classList.contains('confirming')) {
      btn.classList.add('confirming');
      this._confirmArmedAt = Date.now();
      btn.textContent = closesWindow ? `Close all ${toClose.length} + window?` : `Close ${toClose.length}?`;
      btn.title = 'Click again to confirm';
      clearTimeout(this._confirmTimer);
      this._confirmTimer = setTimeout(() => this.cancelCloseConfirmation(), 4000);
      return;
    }
    // A double-click (or a double-tap of Delete) must not arm AND confirm the
    // close in one go: ignore the confirming press if it comes too quickly.
    if (needsConfirm && Date.now() - (this._confirmArmedAt || 0) < 400) return;
    this.cancelCloseConfirmation();

    const ids = toClose.map(t => t.id);
    ids.forEach(id => {
      this._closingTabIds.add(id);
      this.tabManager.findTabElement(id)?.classList.add('closing');
    });

    const snapshot = await snapshotTabs(ids).catch(() => []);
    const { closed, failed } = await removeTabs(ids);

    closed.forEach(id => {
      this.tabManager.forgetTab(id);
      this.selectionManager.deselectTab(id);
    });
    setTimeout(() => closed.forEach(id => this._closingTabIds.delete(id)), 1000);
    failed.forEach(id => this._closingTabIds.delete(id));

    let msg = `${closed.length} tab${closed.length === 1 ? '' : 's'} closed`;
    if (pinnedSkipped) msg += ` (${pinnedSkipped} pinned skipped)`;
    if (failed.length) msg += ` · ${failed.length} could not be closed`;
    const closedSet = new Set(closed);
    const closedSnapshot = snapshot.filter(s => closedSet.has(s.id));
    if (closedSnapshot.length && !failed.length) {
      this.offerUndo(closedSnapshot, msg);
    } else {
      showMessage(msg, failed.length ? 'error' : 'success');
    }

    // Reconcile with the real tab list (also brings back any tab that failed)
    await this.refreshTabList(false, true);
  }

  /** Read the current state of the selected tabs (the render-time snapshot may be stale) */
  async _freshSelection() {
    const tabs = await Promise.all(
      this.getActionableSelection().map(t => chrome.tabs.get(t.id).catch(() => null))
    );
    return tabs.filter(Boolean);
  }

  async _runBatch(tabs, fn) {
    const results = await Promise.allSettled(tabs.map(t => withTabEditRetry(() => fn(t))));
    const failed = results.filter(r => r.status === 'rejected');
    failed.forEach(r => console.error('Batch action failed:', r.reason));
    return failed.length;
  }

  async batchMuteSelected() {
    const tabs = await this._freshSelection();
    if (tabs.length === 0) return showMessage('No tabs selected', 'error');
    const allMuted = tabs.every(t => t.mutedInfo?.muted);
    const failed = await this._runBatch(tabs, t => chrome.tabs.update(t.id, { muted: !allMuted }));
    showMessage(`${tabs.length - failed} tab${tabs.length === 1 ? '' : 's'} ${allMuted ? 'unmuted' : 'muted'}` +
      (failed ? ` · ${failed} failed` : ''), failed ? 'error' : 'success');
  }

  async batchPinSelected() {
    const tabs = await this._freshSelection();
    if (tabs.length === 0) return showMessage('No tabs selected', 'error');
    const allPinned = tabs.every(t => t.pinned);
    // Pin/unpin sequentially in tab order so the tabs keep their relative order
    const ordered = [...tabs].sort((a, b) => allPinned ? b.index - a.index : a.index - b.index);
    let failed = 0;
    for (const t of ordered) {
      try {
        await withTabEditRetry(() => chrome.tabs.update(t.id, { pinned: !allPinned }));
      } catch (err) {
        failed++;
        console.error('Pin failed:', err);
      }
    }
    showMessage(`${tabs.length - failed} tab${tabs.length === 1 ? '' : 's'} ${allPinned ? 'unpinned' : 'pinned'}` +
      (failed ? ` · ${failed} failed` : ''), failed ? 'error' : 'success');
  }

  /**
   * Move the selected tabs to the front of the window, right after the pinned
   * tabs, keeping their current relative order. Pinned tabs are already at the
   * front and are left where they are. A tab can only be at the front outside
   * its tab group (groups are contiguous), so moved tabs are ungrouped.
   */
  async batchMoveToFront() {
    const tabs = (await this._freshSelection()).sort((a, b) => a.index - b.index);
    const movable = tabs.filter(t => !t.pinned);
    const pinnedSkipped = tabs.length - movable.length;
    if (movable.length === 0) {
      return showMessage(tabs.length ? 'Pinned tabs are already at the front' : 'No tabs selected', 'error');
    }
    const ids = movable.map(t => t.id);
    const ungrouped = movable.filter(t => t.groupId !== NO_GROUP).length;
    try {
      const windowId = movable[0].windowId;
      const pinned = await chrome.tabs.query({ windowId, pinned: true });
      await withTabEditRetry(() => chrome.tabs.move(ids, { windowId, index: pinned.length }));
      // Chrome can keep a moved tab in its group, or put it into a group that
      // now starts at the front; neither is "at the front", so ungroup them.
      const after = await Promise.all(ids.map(id => chrome.tabs.get(id).catch(() => null)));
      const stillGrouped = after.filter(t => t && t.groupId !== NO_GROUP).map(t => t.id);
      if (stillGrouped.length) await withTabEditRetry(() => chrome.tabs.ungroup(stillGrouped));

      let msg = `${movable.length} tab${movable.length === 1 ? '' : 's'} moved to the front`;
      if (ungrouped) msg += ` (${ungrouped} removed from a group)`;
      if (pinnedSkipped) msg += ` · ${pinnedSkipped} pinned left as is`;
      showMessage(msg, 'success');
    } catch (err) {
      console.error('Move to front failed:', err);
      showMessage('Could not move tabs to the front', 'error');
    }
    // Show the result: the moved tabs now start the strip (after pinned tabs)
    this._scrollToStartAfterRender = true;
    await this.refreshTabList(false, true);
  }

  async batchMoveToWindow() {
    const tabs = (await this._freshSelection()).sort((a, b) => a.index - b.index);
    const movable = tabs.filter(t => !t.pinned);
    if (movable.length === 0) {
      return showMessage(tabs.length ? 'Pinned tabs cannot be moved' : 'No tabs selected', 'error');
    }
    try {
      const win = await withTabEditRetry(() => chrome.windows.create({ tabId: movable[0].id, type: 'normal' }));
      if (movable.length > 1) {
        await withTabEditRetry(() => chrome.tabs.move(movable.slice(1).map(t => t.id), { windowId: win.id, index: -1 }));
      }
      this.selectionManager.deselectAll();
      showMessage(`${movable.length} tab${movable.length === 1 ? '' : 's'} moved to new window`, 'success');
    } catch (err) {
      console.error('Move to new window failed:', err);
      showMessage('Could not move tabs to a new window', 'error');
      this.refreshTabList(false, true);
    }
  }

  /** Show how many tabs each "find clutter" filter would show */
  updateDuplicateCount() {
    const dup = this.elements.duplicateCount;
    if (dup) {
      const n = this.tabManager.getDuplicateCopyIds().size;
      dup.textContent = n ? String(n) : '';
    }
    const unused = this.elements.unusedCount;
    if (unused) {
      const n = this.tabManager.getUnusedIds().size;
      unused.textContent = n ? String(n) : '';
    }
  }

  /** Open one of the extension's pages, re-using a tab that already shows it */
  async openExtensionPage(path) {
    const url = chrome.runtime.getURL(path);
    try {
      const [existing] = await chrome.tabs.query({ url: `${url}*` });
      if (existing) {
        await chrome.tabs.update(existing.id, { active: true });
        await chrome.windows.update(existing.windowId, { focused: true });
      } else {
        await chrome.tabs.create({ url });
      }
    } catch (err) {
      console.error(`Could not open ${path}:`, err);
    }
    if (!IS_DOCKED) window.close();
  }

  // ---------------------------------------------------------------------------
  // Stash: save the selected tabs to the Library and close them
  // ---------------------------------------------------------------------------

  async batchStashSelected() {
    const selected = this.getActionableSelection();
    const toStash = selected.filter(t => !t.pinned);
    const pinnedSkipped = selected.length - toStash.length;
    if (toStash.length === 0) {
      return showMessage(pinnedSkipped ? 'Pinned tabs stay open (unpin them to stash)' : 'No tabs selected', 'error');
    }
    const ids = toStash.map(t => t.id);
    const snapshot = await snapshotTabs(ids).catch(() => []);
    if (snapshot.length === 0) return showMessage('Could not read the selected tabs', 'error');
    const fresh = await Promise.all(ids.map(id => chrome.tabs.get(id).catch(() => null)));
    const lastAccessed = new Map(fresh.filter(Boolean).map(t => [t.id, t.lastAccessed]));

    let stash;
    try {
      stash = await saveStash('', snapshot.map(s => ({ ...s, lastAccessed: lastAccessed.get(s.id) })));
    } catch (err) {
      console.error('Could not save the stash:', err);
      return showMessage('Could not save the stash; no tabs were closed', 'error');
    }

    // Stashing every tab would close the window (and this popup with it)
    if (ids.length >= this.tabManager.getTabs().length) {
      await chrome.tabs.create({ windowId: snapshot[0].windowId, active: true }).catch(() => {});
    }
    ids.forEach(id => {
      this._closingTabIds.add(id);
      this.tabManager.findTabElement(id)?.classList.add('closing');
    });
    const { closed, failed } = await removeTabs(ids);
    closed.forEach(id => {
      this.tabManager.forgetTab(id);
      this.selectionManager.deselectTab(id);
    });
    setTimeout(() => closed.forEach(id => this._closingTabIds.delete(id)), 1000);
    failed.forEach(id => this._closingTabIds.delete(id));

    let msg = `${closed.length} tab${closed.length === 1 ? '' : 's'} stashed`;
    if (pinnedSkipped) msg += ` (${pinnedSkipped} pinned kept)`;
    if (failed.length) msg += ` · ${failed.length} stayed open`;
    const closedSet = new Set(closed);
    const closedSnapshot = snapshot.filter(s => closedSet.has(s.id));
    this._lastClosed = closedSnapshot;
    this._lastStashId = stash.id;
    showMessage(msg, failed.length ? 'error' : 'success', {
      duration: UNDO.TOAST_MS,
      action: {
        label: 'Undo',
        title: 'Reopen the tabs and drop the stash (Ctrl/Cmd+Z)',
        onClick: () => this.undoLastClose()
      }
    });
    await this.refreshTabList(false, true);
  }

  // ---------------------------------------------------------------------------
  // Undo close
  // ---------------------------------------------------------------------------

  /**
   * Remember tabs that were just closed and offer to reopen them.
   * @param {Object[]} snapshot - From snapshotTabs, for the tabs that closed
   * @param {string} text
   */
  offerUndo(snapshot, text) {
    if (!snapshot.length) return;
    this._lastClosed = snapshot;
    this._lastStashId = null;
    showMessage(text, 'success', {
      duration: UNDO.TOAST_MS,
      action: {
        label: 'Undo',
        title: 'Reopen (Ctrl/Cmd+Z)',
        onClick: () => this.undoLastClose()
      }
    });
  }

  async undoLastClose() {
    const snapshot = this._lastClosed;
    if (!snapshot) return;
    this._lastClosed = null;
    // Undoing a stash also drops the stash it made
    if (this._lastStashId) {
      await deleteStash(this._lastStashId).catch(() => {});
      this._lastStashId = null;
    }
    const { restored, failed } = await restoreTabs(snapshot);
    let msg = `${restored} tab${restored === 1 ? '' : 's'} reopened`;
    if (failed) msg += ` · ${failed} could not be reopened`;
    showMessage(msg, failed ? 'error' : 'success');
    await this.refreshTabList(false, true);
  }

  // ---------------------------------------------------------------------------
  // Group menu (selection toolbar)
  // ---------------------------------------------------------------------------

  isGroupMenuOpen() {
    return !!this.elements.groupMenu?.classList.contains('visible');
  }

  setupGroupMenu() {
    const { batchGroupBtn, groupMenu, groupNameForm, groupNameInput } = this.elements;
    if (!batchGroupBtn || !groupMenu) return;

    batchGroupBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.isGroupMenuOpen()) this.closeGroupMenu();
      else this.openGroupMenu();
    });
    groupMenu.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => this.closeGroupMenu());

    groupNameForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.runGroupAction('together', groupNameInput?.value || '');
    });
    groupMenu.querySelectorAll('[data-group-action]').forEach(btn => {
      btn.addEventListener('click', () => this.runGroupAction(btn.dataset.groupAction));
    });

    const reposition = () => this.positionGroupMenu();
    window.addEventListener('resize', reposition);
    this.cleanupFns.push(() => window.removeEventListener('resize', reposition));
  }

  async openGroupMenu() {
    const menu = this.elements.groupMenu;
    if (this.getActionableSelection().length === 0) {
      showMessage('Select some tabs first', 'error');
      return;
    }
    this.dropdownManager.closeAll();
    this.closeFilterMenu();
    if (this.elements.groupNameInput) this.elements.groupNameInput.value = '';
    menu.classList.add('visible');
    this.elements.batchGroupBtn.setAttribute('aria-expanded', 'true');
    this.updateSmartGroupItem();
    this.reportDockHeight();
    this.positionGroupMenu();
    // The frame may need a moment to grow (docked strip) before it fits
    requestAnimationFrame(() => this.positionGroupMenu());
    this.elements.groupNameInput?.focus();
  }

  closeGroupMenu() {
    const menu = this.elements.groupMenu;
    if (!menu?.classList.contains('visible')) return;
    // A running smart grouping keeps going; it reports when it's done
    menu.classList.remove('visible');
    this.elements.batchGroupBtn?.setAttribute('aria-expanded', 'false');
    this.reportDockHeight();
  }

  /** Above the Group button, or below it when the docked strip sits at the top */
  positionGroupMenu() {
    const menu = this.elements.groupMenu;
    const btn = this.elements.batchGroupBtn;
    if (!this.isGroupMenuOpen() || !btn) return;
    const r = btn.getBoundingClientRect();
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const left = Math.max(4, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 4));
    const fitsAbove = r.top - h - 6 >= 0;
    const fitsBelow = r.bottom + 6 + h <= window.innerHeight;
    let top;
    if (IS_DOCKED && document.documentElement.dataset.dockPos === 'top') top = r.bottom + 6;
    else if (fitsAbove) top = r.top - h - 6;
    else if (fitsBelow) top = r.bottom + 6;
    else top = Math.max(4, window.innerHeight - h - 4);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  /** Show "By topic" only when Chrome's on-device model can be used */
  async updateSmartGroupItem() {
    const item = this.elements.groupMenu?.querySelector('[data-group-action="smart"]');
    if (!item) return;
    if (this._smartAbort) return; // running: keep its "Stop" state
    const availability = await smartGroupAvailability();
    item.hidden = availability === 'unavailable';
    const sub = $('#smartGroupSub');
    if (sub) {
      sub.textContent = availability === 'available'
        ? 'On-device AI · nothing leaves your computer'
        : 'On-device AI · Chrome downloads the model first';
    }
    this.positionGroupMenu();
  }

  /**
   * @param {'together'|'site'|'smart'|'ungroup'} action
   * @param {string} [name] - For 'together'
   */
  async runGroupAction(action, name = '') {
    // Clicking "By topic" again while it runs stops it
    if (action === 'smart' && this._smartAbort) {
      this._smartAbort.abort();
      return;
    }
    const tabs = this.getActionableSelection();
    if (tabs.length === 0) {
      this.closeGroupMenu();
      return showMessage('No tabs selected', 'error');
    }
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const pinnedNote = (r) => (r.pinnedSkipped ? ` · ${r.pinnedSkipped} pinned skipped` : '');

    try {
      if (action === 'together') {
        this.closeGroupMenu();
        const r = await groupTogether(tabs, name);
        if (!r.tabs) return showMessage('Pinned tabs can\'t be grouped', 'error');
        showMessage(`${plural(r.tabs, 'tab')} grouped${name.trim() ? ` as “${name.trim()}”` : ''}${pinnedNote(r)}`, 'success');
      } else if (action === 'site') {
        this.closeGroupMenu();
        const r = await groupBySite(tabs);
        if (!r.groups) {
          return showMessage(`No site has two or more of the selected tabs${pinnedNote(r)}`, 'error');
        }
        showMessage(`${plural(r.tabs, 'tab')} in ${plural(r.groups, 'site group')}` +
          (r.leftAlone ? ` · ${r.leftAlone} left as is` : '') + pinnedNote(r), 'success');
      } else if (action === 'ungroup') {
        this.closeGroupMenu();
        const n = await ungroupTabs(tabs);
        showMessage(n ? `${plural(n, 'tab')} removed from groups` : 'None of the selected tabs are in a group',
          n ? 'success' : 'error');
      } else if (action === 'smart') {
        await this.runSmartGroup(tabs);
        return;
      }
    } catch (err) {
      console.error(`Group action "${action}" failed:`, err);
      showMessage('Could not group the tabs', 'error');
    }
    await this.refreshTabList(false, true);
  }

  async runSmartGroup(tabs) {
    const label = $('#smartGroupLabel');
    const sub = $('#smartGroupSub');
    const item = this.elements.groupMenu?.querySelector('[data-group-action="smart"]');
    const abort = new AbortController();
    this._smartAbort = abort;
    item?.classList.add('running');
    if (label) label.textContent = 'Sorting by topic…';
    if (sub) sub.textContent = 'Click to stop';
    const onProgress = (fraction) => {
      if (sub && fraction < 1) sub.textContent = `Downloading the model… ${Math.round(fraction * 100)}% · click to stop`;
      else if (sub) sub.textContent = 'Click to stop';
    };
    try {
      const r = await smartGroup(tabs, { signal: abort.signal, onProgress });
      if (abort.signal.aborted) return;
      this.closeGroupMenu();
      if (!r.groups) {
        showMessage('The model found no topics shared by two or more tabs', 'error');
      } else {
        showMessage(`${r.tabs} tabs sorted into ${r.groups} group${r.groups === 1 ? '' : 's'}` +
          (r.leftAlone ? ` · ${r.leftAlone} left as is` : ''), 'success');
      }
    } catch (err) {
      if (err?.name === 'AbortError' || abort.signal.aborted) {
        showMessage('Stopped', 'info');
      } else {
        console.error('Smart grouping failed:', err);
        showMessage(err?.message?.startsWith('Smart grouping') ? err.message : 'On-device AI could not group these tabs', 'error');
      }
    } finally {
      this._smartAbort = null;
      item?.classList.remove('running');
      if (label) label.textContent = 'By topic';
      this.updateSmartGroupItem();
      await this.refreshTabList(false, true);
    }
  }

  destroy() {
    this._smartAbort?.abort();
    this.dragReorder?.cleanup();
    this.scrollManager?.cleanup();
    this.dropdownManager?.cleanup();
    this.cleanupFns.forEach(fn => fn());
    
    // Clear any pending refresh timeout
    if (this._refreshTimeout) {
      clearTimeout(this._refreshTimeout);
    }
  }

  /**
   * Remove a tab element from the DOM without full re-render
   * @param {number} tabId - Tab ID to remove
   */
  _removeTabElement(tabId) {
    const tabElement = this.tabManager.findTabElement(tabId);
    if (tabElement) {
      // Add closing animation class
      tabElement.classList.add('closing');
      
      // Find the group section this tab belongs to
      const groupSection = tabElement.closest('.tab-group-section');
      
      // Update tab counter immediately (computed from the tab list; the old
      // code parsed the first number out of "On tab X of Y", i.e. X, and
      // produced things like "On tab 36 of 35")
      const remaining = this.tabManager.getTabs().filter(t => t.id !== tabId);
      this.elements.tabCounter.textContent = this.tabManager.getTabCounterText(remaining);
      
      // Remove after animation completes
      setTimeout(() => {
        tabElement.remove();
        
        // Check if the group section is now empty
        if (groupSection) {
          const remainingTabs = groupSection.querySelectorAll('.tab-item');
          if (remainingTabs.length === 0) {
            groupSection.remove();
          } else {
            // Update the group count
            const countEl = groupSection.querySelector('.group-count');
            if (countEl) {
              countEl.textContent = remainingTabs.length;
            }
          }
        }
      }, 200);
    }
  }
}

// Initialize (named `app`, not `navigator`, so it doesn't shadow window.navigator)
const app = new TabNavigator();
document.addEventListener('DOMContentLoaded', () => app.init());

// Cleanup when popup is hidden/closed
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    app.destroy();
  }
});
