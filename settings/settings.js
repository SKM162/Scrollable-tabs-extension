/** @fileoverview Settings Page Logic */

import { loadSettings, saveSettings } from '../utils/storage.js';
import { installErrorLog } from '../utils/errorLog.js';
import { DEFAULT_SETTINGS, SCROLL_SPEED, DOCK, JOURNEY_PERMISSIONS } from '../modules/constants.js';

installErrorLog('settings');

const formatSpeed = (v) => `${parseFloat(v).toFixed(1)}x`;

let saveTimeout = null;

function applyTheme(theme) {
  let effectiveTheme = theme;

  if (theme === 'auto') {
    effectiveTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  document.documentElement.setAttribute('data-theme', effectiveTheme);
}

class SettingsManager {
  constructor() {
    this.currentSettings = { ...DEFAULT_SETTINGS };
    this.elements = {};
  }

  async init() {
    this.cacheElements();
    await this.loadSettings();
    this.applyInitialTheme();
    this.populateForm();
    this.setupSliderUpdates();
    this.setupThemeToggle();
    this.syncThemeToggleState();
    this.setupAutoSave();
    this.setupModes();
    this.setupOffload();
    this.renderShortcuts();
    this.revealFromHash();
  }

  applyInitialTheme() {
    const theme = this.currentSettings.theme || 'auto';
    applyTheme(theme);
  }

  cacheElements() {
    this.elements = {
      popupWidth: document.getElementById('popupWidth'),
      popupWidthValue: document.getElementById('popupWidthValue'),
      showTitles: document.getElementById('showTitles'),
      showIndices: document.getElementById('showIndices'),
      autoCenter: document.getElementById('autoCenter'),
      keyboardNav: document.getElementById('keyboardNav'),
      scrollSpeed: document.getElementById('scrollSpeed'),
      scrollSpeedValue: document.getElementById('scrollSpeedValue'),
      theme: document.getElementById('theme'),
      resetBtn: document.getElementById('resetBtn'),
      notification: document.getElementById('notification'),
      notificationText: document.getElementById('notificationText'),
      themeButtons: document.querySelectorAll('.theme-btn'),
      surfMode: document.getElementById('surfMode'),
      surfModeDesc: document.getElementById('surfModeDesc'),
      dockEnabled: document.getElementById('dockEnabled'),
      dockPosition: document.getElementById('dockPosition'),
      dockStyle: document.getElementById('dockStyle'),
      commandList: document.getElementById('commandList'),
      changeShortcutsBtn: document.getElementById('changeShortcutsBtn'),
      modesCard: document.getElementById('modes'),
      unusedDays: document.getElementById('unusedDays'),
      journeysEnabled: document.getElementById('journeysEnabled'),
      journeyRetentionDays: document.getElementById('journeyRetentionDays'),
      openLibraryBtn: document.getElementById('openLibraryBtn')
    };
  }

  async loadSettings() {
    try {
      this.currentSettings = await loadSettings(DEFAULT_SETTINGS);
    } catch (error) {
      console.error('Error loading settings:', error);
    }
  }

  populateForm() {
    this.elements.theme.value = this.currentSettings.theme || 'auto';
    this.elements.popupWidth.value = this.currentSettings.popupWidth;
    this.elements.popupWidthValue.textContent = `${this.currentSettings.popupWidth}px`;
    this.elements.showTitles.checked = this.currentSettings.showTitles;
    this.elements.showIndices.checked = this.currentSettings.showIndices;
    this.elements.autoCenter.checked = this.currentSettings.autoCenter;
    this.elements.keyboardNav.checked = this.currentSettings.keyboardNav;
    const speed = Math.min(SCROLL_SPEED.MAX, Math.max(SCROLL_SPEED.MIN, Number(this.currentSettings.scrollSpeed) || 1));
    this.elements.scrollSpeed.value = speed;
    this.elements.scrollSpeedValue.textContent = formatSpeed(speed);
    this.elements.surfMode.checked = !!this.currentSettings.surfMode;
    this.elements.dockEnabled.checked = !!this.currentSettings.dockEnabled;
    this.elements.dockPosition.value = this.currentSettings.dockPosition === 'top' ? 'top' : 'bottom';
    this.elements.dockStyle.value = this.currentSettings.dockStyle === 'full' ? 'full' : 'compact';
    this.elements.unusedDays.value = String(this.currentSettings.unusedDays || DEFAULT_SETTINGS.unusedDays);
    this.elements.journeyRetentionDays.value = String(this.currentSettings.journeyRetentionDays || DEFAULT_SETTINGS.journeyRetentionDays);
    this.elements.journeysEnabled.checked = !!this.currentSettings.journeysEnabled;
    // The setting can be on while the access was removed on chrome://extensions
    chrome.permissions.contains(JOURNEY_PERMISSIONS).then(has => {
      if (!has) this.elements.journeysEnabled.checked = false;
    }, () => {});
  }

  /** Unused-tab threshold, journeys (opt-in) and the Library */
  setupOffload() {
    const saveNumber = (key) => async () => {
      const value = Number(this.elements[key].value);
      await saveSettings({ [key]: value });
      this.currentSettings[key] = value;
      this.showNotification('Saved');
    };
    this.elements.unusedDays.addEventListener('change', saveNumber('unusedDays'));
    this.elements.journeyRetentionDays.addEventListener('change', saveNumber('journeyRetentionDays'));

    this.elements.journeysEnabled.addEventListener('change', () => {
      // permissions.request must run straight from the click, before any await
      if (this.elements.journeysEnabled.checked) {
        chrome.permissions.request(JOURNEY_PERMISSIONS).then(
          (granted) => this.setJourneys(granted),
          () => this.setJourneys(false));
      } else {
        this.setJourneys(false);
      }
    });

    this.elements.openLibraryBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('library/library.html') });
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.journeysEnabled) {
        this.currentSettings.journeysEnabled = !!changes.journeysEnabled.newValue;
        this.elements.journeysEnabled.checked = !!changes.journeysEnabled.newValue;
      }
    });
  }

  /** Recording journeys holds the navigation access only while it's on */
  async setJourneys(enabled) {
    this.elements.journeysEnabled.checked = enabled;
    await saveSettings({ journeysEnabled: enabled });
    this.currentSettings.journeysEnabled = enabled;
    if (!enabled) await chrome.permissions.remove(JOURNEY_PERMISSIONS).catch(() => {});
    this.showNotification(enabled ? 'Journeys are recorded from now on' : 'Saved');
  }

  /** Surf mode, the docked strip and keyboard shortcuts */
  setupModes() {
    // Opening the popup without a click needs chrome.action.openPopup (Chrome 127+)
    if (!chrome.action?.openPopup) {
      this.elements.surfMode.disabled = true;
      this.elements.surfMode.closest('.setting-row')?.classList.add('is-disabled');
      this.elements.surfModeDesc.textContent += '. Needs Chrome 127 or newer.';
    }

    this.elements.surfMode.addEventListener('change', async () => {
      await saveSettings({ surfMode: this.elements.surfMode.checked });
      this.currentSettings.surfMode = this.elements.surfMode.checked;
      this.showNotification('Saved');
    });

    this.elements.dockEnabled.addEventListener('change', () => {
      // permissions.request must run straight from the click, before any await
      if (this.elements.dockEnabled.checked) {
        chrome.permissions.request({ origins: DOCK.ORIGINS }).then(
          (granted) => this.setDock(granted),
          () => this.setDock(false)
        );
      } else {
        this.setDock(false);
      }
    });

    this.elements.dockPosition.addEventListener('change', async () => {
      await saveSettings({ dockPosition: this.elements.dockPosition.value });
      this.currentSettings.dockPosition = this.elements.dockPosition.value;
      this.showNotification('Saved');
    });

    this.elements.dockStyle.addEventListener('change', async () => {
      await saveSettings({ dockStyle: this.elements.dockStyle.value });
      this.currentSettings.dockStyle = this.elements.dockStyle.value;
      this.showNotification('Saved');
    });

    this.elements.changeShortcutsBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    });

    // Stay in step when a mode is toggled elsewhere (e.g. with the shortcut)
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      for (const key of ['surfMode', 'dockEnabled']) {
        if (!changes[key]) continue;
        this.currentSettings[key] = !!changes[key].newValue;
        this.elements[key].checked = !!changes[key].newValue;
      }
    });
    // Shortcuts may have been changed on chrome://extensions/shortcuts
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.renderShortcuts();
    });
  }

  /**
   * Turn the docked strip on or off. Turning it off also gives back the
   * all-sites access, so it's only held while the feature is in use.
   */
  async setDock(enabled) {
    this.elements.dockEnabled.checked = enabled;
    await saveSettings({ dockEnabled: enabled });
    this.currentSettings.dockEnabled = enabled;
    if (!enabled) {
      await chrome.permissions.remove({ origins: DOCK.ORIGINS }).catch(() => {});
    }
    this.showNotification(enabled ? 'Strip will stay open on pages' : 'Saved');
  }

  async renderShortcuts() {
    const list = this.elements.commandList;
    let commands = [];
    try {
      commands = await chrome.commands.getAll();
    } catch { /* not available */ }
    const labels = {
      _execute_action: 'Open the strip',
      'toggle-dock': 'Keep strip open on / off'
    };
    list.replaceChildren(...commands
      .filter(c => labels[c.name])
      .map(c => {
        const row = document.createElement('div');
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        if (c.shortcut) {
          c.shortcut.split('+').forEach((key, i) => {
            if (i) dt.append('+');
            const kbd = document.createElement('kbd');
            kbd.textContent = key;
            dt.append(kbd);
          });
        } else {
          dt.textContent = 'Not set';
        }
        dd.textContent = labels[c.name];
        row.append(dt, dd);
        return row;
      }));
  }

  /** settings.html#modes (opened by the shortcut): point at the setting */
  revealFromHash() {
    if (location.hash !== '#modes') return;
    const card = this.elements.modesCard;
    card.scrollIntoView({ block: 'center' });
    card.classList.add('highlight');
    setTimeout(() => card.classList.remove('highlight'), 2500);
    if (!this.currentSettings.dockEnabled) {
      this.showNotification('Turn on "Keep Strip Open" to use that shortcut');
    }
  }

  setupAutoSave() {
    const autoSaveHandler = () => {
      if (saveTimeout) clearTimeout(saveTimeout);
      saveTimeout = setTimeout(() => this.saveSettings(), 300);
    };

    this.elements.theme.addEventListener('change', autoSaveHandler);
    this.elements.popupWidth.addEventListener('input', autoSaveHandler);
    this.elements.scrollSpeed.addEventListener('input', autoSaveHandler);
    this.elements.showTitles.addEventListener('change', autoSaveHandler);
    this.elements.showIndices.addEventListener('change', autoSaveHandler);
    this.elements.autoCenter.addEventListener('change', autoSaveHandler);
    this.elements.keyboardNav.addEventListener('change', autoSaveHandler);

    this.elements.resetBtn.addEventListener('click', () => this.resetSettings());
    this.elements.theme.addEventListener('change', () => {
      applyTheme(this.elements.theme.value);
      this.syncThemeToggleState();
    });
  }

  setupSliderUpdates() {
    this.elements.popupWidth.addEventListener('input', (e) => {
      this.elements.popupWidthValue.textContent = `${e.target.value}px`;
    });

    this.elements.scrollSpeed.addEventListener('input', (e) => {
      this.elements.scrollSpeedValue.textContent = formatSpeed(e.target.value);
    });
  }

  setupThemeToggle() {
    this.elements.themeButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.theme;
        this.elements.theme.value = theme;
        applyTheme(theme);
        this.syncThemeToggleState();
        if (saveTimeout) clearTimeout(saveTimeout);
        saveTimeout = setTimeout(() => this.saveSettings(), 300);
      });
    });
  }

  syncThemeToggleState() {
    const currentTheme = this.elements.theme.value;
    this.elements.themeButtons.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.theme === currentTheme);
    });
  }

  showNotification(message) {
    this.elements.notificationText.textContent = message;
    this.elements.notification.classList.add('show');
    setTimeout(() => {
      this.elements.notification.classList.remove('show');
    }, 2500);
  }

  async saveSettings(manual = false) {
    const newSettings = {
      popupWidth: parseInt(this.elements.popupWidth.value),
      showTitles: this.elements.showTitles.checked,
      showIndices: this.elements.showIndices.checked,
      autoCenter: this.elements.autoCenter.checked,
      keyboardNav: this.elements.keyboardNav.checked,
      scrollSpeed: parseFloat(this.elements.scrollSpeed.value),
      theme: this.elements.theme.value
    };

    try {
      await saveSettings(newSettings);
      this.currentSettings = { ...newSettings };
      this.showNotification(manual ? 'Settings saved' : 'Saved');
    } catch (error) {
      console.error('Error saving settings:', error);
      this.showNotification('Error saving settings');
    }
  }

  async resetSettings() {
    if (confirm('Reset all settings to defaults?')) {
      try {
        await saveSettings(DEFAULT_SETTINGS);
        await chrome.permissions.remove({ origins: DOCK.ORIGINS }).catch(() => {});
        await chrome.permissions.remove(JOURNEY_PERMISSIONS).catch(() => {});
        this.currentSettings = { ...DEFAULT_SETTINGS };
        this.populateForm();
        applyTheme(DEFAULT_SETTINGS.theme);
        this.syncThemeToggleState();
        this.showNotification('Settings reset to defaults');
      } catch (error) {
        console.error('Error resetting settings:', error);
        this.showNotification('Error resetting settings');
      }
    }
  }
}

const settings = new SettingsManager();
document.addEventListener('DOMContentLoaded', () => settings.init());