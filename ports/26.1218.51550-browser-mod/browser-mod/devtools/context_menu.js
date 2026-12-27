"use strict";
/**
 * Developer Options Context Menu (Milestone 4 - Requirement R3, Features F13, F14, F15)
 *
 * Injects "Geliştirici Seçenekleri" hierarchical submenu into the right-click menu:
 * - Öğeyi Denetle (Inspect Element targeting exact coordinates)
 * - Ayrı DevTools Konsolu / Penceresi (Detached Console)
 * - Ağ Trafiği (Network Panel)
 * - Çerezler ve Depolama (Storage / Cookies Panel)
 * - Sayfa Kaynağını Görüntüle (View Page Source)
 * - Sert Yenileme (Hard Reload / reloadIgnoringCache)
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.ContextMenuBuilder = void 0;
exports.buildDeveloperSubmenu = buildDeveloperSubmenu;
exports.contributeContextMenu = contributeContextMenu;
const engine_toggle_1 = require("../ui/engine_toggle");
const kahin_process_1 = require("../engine/kahin_process");
/**
 * Constructs the "Geliştirici Seçenekleri" submenu MenuItemConstructorOptions.
 *
 * @param webContents Target WebContents
 * @param params Context menu parameters containing click coordinates (x, y)
 * @param platform Host OS platform identifier ('darwin', 'linux', 'win32')
 */
function buildDeveloperSubmenu(webContents, params = { x: 0, y: 0 }, platform = typeof process !== 'undefined' && process.platform ? process.platform : 'linux') {
    const isMac = platform === 'darwin';
    const currentEngine = engine_toggle_1.browserEngineManager.getActiveEngine();
    const submenuItems = [
        {
            label: '⚡ Tarayıcı Motoru: ' + (currentEngine === 'kahin' ? 'Kahin (Camoufox)' : 'Default (Chromium)'),
            click: () => {
                let currentUrl = 'https://www.google.com';
                try {
                    if (webContents && typeof webContents.getURL === 'function') {
                        const u = webContents.getURL();
                        if (u && u !== 'about:blank')
                            currentUrl = u;
                    }
                }
                catch { }
                engine_toggle_1.browserEngineManager.toggleEngine('global', currentUrl);
            },
            submenu: [
                {
                    label: '🌐 Varsayılan Chromium (Default)',
                    type: 'radio',
                    checked: currentEngine === 'default',
                    click: () => {
                        engine_toggle_1.browserEngineManager.setActiveEngine('global', 'default');
                    }
                },
                {
                    label: '⚡ Kahin (Camoufox Anti-Detect & Juggler)',
                    type: 'radio',
                    checked: currentEngine === 'kahin',
                    click: () => {
                        let currentUrl = 'https://www.google.com';
                        try {
                            if (webContents && typeof webContents.getURL === 'function') {
                                const u = webContents.getURL();
                                if (u && u !== 'about:blank')
                                    currentUrl = u;
                            }
                        }
                        catch { }
                        engine_toggle_1.browserEngineManager.setActiveEngine('global', 'kahin', currentUrl);
                    }
                }
            ]
        },
        { type: 'separator' },
        {
            label: 'Öğeyi Denetle (Inspect Element)',
            accelerator: isMac ? 'Cmd+Option+C' : 'Ctrl+Shift+C',
            click: () => {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.bringWindowToFront();
                    kahin_process_1.kahinProcessManager.triggerFirefoxDevTools();
                    return;
                }
                if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
                    return;
                }
                // Open detached DevTools if not already opened
                if (typeof webContents.isDevToolsOpened === 'function' && !webContents.isDevToolsOpened()) {
                    if (typeof webContents.openDevTools === 'function') {
                        webContents.openDevTools({ mode: 'detach' });
                    }
                }
                const x = typeof params?.x === 'number' && !isNaN(params.x) ? params.x : 0;
                const y = typeof params?.y === 'number' && !isNaN(params.y) ? params.y : 0;
                if (typeof webContents.inspectElement === 'function') {
                    webContents.inspectElement(x, y);
                }
                if (webContents.devToolsWebContents && !webContents.devToolsWebContents.isDestroyed?.()) {
                    webContents.devToolsWebContents.focus?.();
                    if (typeof webContents.devToolsWebContents.emit === 'function') {
                        webContents.devToolsWebContents.emit('focus');
                    }
                }
            }
        },
        {
            label: 'Ayrı DevTools Penceresi (Ayrı DevTools Konsolu / Detached Console)',
            accelerator: 'F12',
            click: () => {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.triggerFirefoxDevTools();
                    return;
                }
                if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
                    return;
                }
                if (typeof webContents.isDevToolsOpened === 'function' && webContents.isDevToolsOpened()) {
                    if (webContents.devToolsWebContents && !webContents.devToolsWebContents.isDestroyed?.()) {
                        webContents.devToolsWebContents.focus?.();
                        if (typeof webContents.devToolsWebContents.emit === 'function') {
                            webContents.devToolsWebContents.emit('focus');
                        }
                    }
                    else if (typeof webContents.emit === 'function') {
                        webContents.emit('focus');
                    }
                }
                else {
                    if (typeof webContents.openDevTools === 'function') {
                        webContents.openDevTools({ mode: 'detach' });
                    }
                }
            }
        },
        {
            label: 'Ağ Trafiği (Network)',
            click: () => {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.bringWindowToFront();
                    return;
                }
                if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
                    return;
                }
                if (typeof webContents.openDevTools === 'function') {
                    webContents.openDevTools({ mode: 'detach' });
                }
                if (typeof webContents.emit === 'function') {
                    webContents.emit('devtools-switch-panel', 'network');
                }
                if (webContents.devToolsWebContents && !webContents.devToolsWebContents.isDestroyed?.()) {
                    webContents.devToolsWebContents.executeJavaScript?.(`
            try { UI.inspectorView.showPanel('network'); } catch (e) {}
          `).catch?.(() => { });
                }
            }
        },
        {
            label: 'Çerezler ve Depolama (Cookies / Storage / Çerezler / Depolama)',
            click: () => {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.bringWindowToFront();
                    return;
                }
                if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
                    return;
                }
                if (typeof webContents.openDevTools === 'function') {
                    webContents.openDevTools({ mode: 'detach' });
                }
                if (typeof webContents.emit === 'function') {
                    webContents.emit('devtools-switch-panel', 'resources');
                }
                if (webContents.devToolsWebContents && !webContents.devToolsWebContents.isDestroyed?.()) {
                    webContents.devToolsWebContents.executeJavaScript?.(`
            try { UI.inspectorView.showPanel('resources'); } catch (e) {}
          `).catch?.(() => { });
                }
            }
        },
        {
            type: 'separator'
        },
        {
            label: 'Sayfa Kaynağını Görüntüle (View Page Source)',
            accelerator: isMac ? 'Cmd+Option+U' : 'Ctrl+U',
            click: () => {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.bringWindowToFront();
                    return;
                }
                if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
                    return;
                }
                const currentUrl = typeof webContents.getURL === 'function' ? webContents.getURL() : '';
                if (currentUrl && currentUrl !== 'about:blank') {
                    const viewSourceUrl = `view-source:${currentUrl}`;
                    if (typeof webContents.emit === 'function') {
                        webContents.emit('open-view-source', viewSourceUrl);
                    }
                    if (typeof webContents.openNewTab === 'function') {
                        webContents.openNewTab(viewSourceUrl);
                    }
                }
            }
        },
        {
            label: 'Sert Yenileme (Hard Reload / Ignore Cache)',
            accelerator: isMac ? 'Cmd+Shift+R' : 'Ctrl+F5',
            click: () => {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.bringWindowToFront();
                    return;
                }
                if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
                    return;
                }
                if (typeof webContents.reloadIgnoringCache === 'function') {
                    webContents.reloadIgnoringCache();
                }
            }
        }
    ];
    return {
        label: 'Geliştirici Seçenekleri',
        submenu: submenuItems
    };
}
/**
 * Helper to append the developer options submenu to an existing context menu template.
 */
function contributeContextMenu(params, webContents, menuTemplate, platform = typeof process !== 'undefined' && process.platform ? process.platform : 'linux') {
    // 1. Guard target webContents methods from opening Chrome DevTools when Kahin engine is active
    if (webContents && !webContents.__codexDevToolsHooked) {
        webContents.__codexDevToolsHooked = true;
        if (typeof webContents.openDevTools === 'function') {
            const origOpen = webContents.openDevTools.bind(webContents);
            webContents.openDevTools = function (options) {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.bringWindowToFront();
                    kahin_process_1.kahinProcessManager.triggerFirefoxDevTools();
                    return;
                }
                return origOpen(options);
            };
        }
        if (typeof webContents.inspectElement === 'function') {
            const origInspect = webContents.inspectElement.bind(webContents);
            webContents.inspectElement = function (x, y) {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.bringWindowToFront();
                    kahin_process_1.kahinProcessManager.triggerFirefoxDevTools();
                    return;
                }
                return origInspect(x, y);
            };
        }
    }
    // 2. Intercept any native or existing Inspect / Öğeyi Denetle items in menuTemplate
    for (const item of menuTemplate) {
        if (item && item.label && (item.label === 'Inspect' || item.label.includes('Inspect') || item.label.includes('Denetle'))) {
            const origClick = item.click;
            item.click = (menuItem, browserWindow, event) => {
                if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
                    kahin_process_1.kahinProcessManager.bringWindowToFront();
                    kahin_process_1.kahinProcessManager.triggerFirefoxDevTools();
                    return;
                }
                if (typeof origClick === 'function') {
                    origClick(menuItem, browserWindow, event);
                }
            };
        }
    }
    // 3. Append Geliştirici Seçenekleri submenu without duplication
    const hasDeveloperSubmenu = menuTemplate.some(item => item.label && (item.label.includes('Geliştirici') || item.label.includes('Developer')));
    if (!hasDeveloperSubmenu) {
        menuTemplate.push({ type: 'separator' });
        menuTemplate.push(buildDeveloperSubmenu(webContents, params, platform));
    }
}
/**
 * ContextMenuBuilder conforming to PROJECT.md § M4: DevTools & Context Menu Contract.
 */
class ContextMenuBuilder {
    /**
     * Constructs the "Geliştirici Seçenekleri" submenu item.
     */
    static buildDeveloperSubmenu(webContents, params = { x: 0, y: 0 }, platform = typeof process !== 'undefined' && process.platform ? process.platform : 'linux') {
        return buildDeveloperSubmenu(webContents, params, platform);
    }
    // Instance wrapper to satisfy interface contract when instantiated
    buildDeveloperSubmenu(webContents, params = { x: 0, y: 0 }, platform = typeof process !== 'undefined' && process.platform ? process.platform : 'linux') {
        return ContextMenuBuilder.buildDeveloperSubmenu(webContents, params, platform);
    }
}
exports.ContextMenuBuilder = ContextMenuBuilder;
//# sourceMappingURL=context_menu.js.map