import * as path from 'node:path';
import {
	app,
	Menu,
	Tray,
	BrowserWindow,
	MenuItemConstructorOptions,
} from 'electron';
import {is} from 'electron-util';
import config from './config';
import {toggleMenuBarMode} from './menu-bar-mode';

let tray: Tray | undefined;
let window: BrowserWindow | undefined;
let previousMessageCount = 0;

let contextMenu: Menu;

function showWindow(): void {
	if (!window) {
		return;
	}

	if (!window.isVisible()) {
		window.show();
	}

	if (config.get('lastWindowState').isMaximized) {
		window.maximize();
	}

	window.focus();

	// Workaround for https://github.com/electron/electron/issues/20858
	// `setAlwaysOnTop` stops working after hiding the window on KDE Plasma.
	const alwaysOnTopMenuItem = Menu.getApplicationMenu()?.getMenuItemById('always-on-top');
	if (alwaysOnTopMenuItem) {
		window.setAlwaysOnTop(alwaysOnTopMenuItem.checked);
	}
}

function toggleWindow(): void {
	if (!window) {
		return;
	}

	if (window.isVisible()) {
		window.hide();
	} else {
		showWindow();
	}
}

function buildContextMenu(): Menu {
	const appMenu = Menu.getApplicationMenu();

	const macosMenuItems: MenuItemConstructorOptions[] = is.macos
		? [
			{
				label: window?.isVisible() ? 'Hide Caprine' : 'Show Caprine',
				click() {
					toggleWindow();
				},
			},
			{
				type: 'separator',
			},
			{
				label: 'Disable Menu Bar Mode',
				click() {
					config.set('menuBarMode', false);
					if (window) {
						toggleMenuBarMode(window);
					}
				},
			},
			{
				label: 'Show Dock Icon',
				type: 'checkbox',
				checked: config.get('showDockIcon'),
				click(menuItem) {
					config.set('showDockIcon', menuItem.checked);

					if (menuItem.checked) {
						app.dock?.show();
					} else {
						app.dock?.hide();
					}

					const dockMenuItem = contextMenu.getMenuItemById('dockMenu');
					if (dockMenuItem) {
						dockMenuItem.visible = Boolean(Menu.getApplicationMenu()) && !menuItem.checked;
					}
				},
			},
			{
				type: 'separator',
			},
			{
				id: 'dockMenu',
				label: 'Menu',
				visible: Boolean(appMenu) && !config.get('showDockIcon'),
				submenu: appMenu ?? undefined,
			},
		]
		: [];

	return Menu.buildFromTemplate([
		{
			label: 'Toggle',
			visible: !is.macos,
			click() {
				toggleWindow();
			},
		},
		...macosMenuItems,
		{
			type: 'separator',
		},
		{
			role: 'quit',
		},
	]);
}

function updateContextMenu(): void {
	if (!tray) {
		return;
	}

	contextMenu = buildContextMenu();

	if (!is.macos) {
		tray.setContextMenu(contextMenu);
	}
}

export default {
	create(win: BrowserWindow) {
		if (tray) {
			return;
		}

		window = win;
		contextMenu = buildContextMenu();

		tray = new Tray(getIconPath(false));

		// On macOS we leave the context menu unset so that left-click toggles the
		// window (as documented) and right-click opens the menu.
		if (!is.macos) {
			tray.setContextMenu(contextMenu);
		}

		updateToolTip(0);

		const trayClickHandler = (): void => {
			if (!win.isFullScreen()) {
				toggleWindow();
			}
		};

		tray.on('click', trayClickHandler);
		tray.on('double-click', trayClickHandler);
		tray.on('right-click', () => {
			// Refresh the label so it reflects the current window visibility.
			updateContextMenu();
			tray?.popUpContextMenu(contextMenu);
		});
	},

	updateContextMenu,

	destroy() {
		// Workaround for https://github.com/electron/electron/issues/14036
		setTimeout(() => {
			tray?.destroy();
			tray = undefined;
			window = undefined;
		}, 500);
	},

	update(messageCount: number) {
		if (!tray) {
			return;
		}

		const shouldShowUnread = messageCount > 0;

		const isCurrentHasUnread = previousMessageCount > 0;
		if (shouldShowUnread === isCurrentHasUnread && messageCount === previousMessageCount) {
			return;
		}

		previousMessageCount = messageCount;
		tray.setImage(getIconPath(shouldShowUnread));
		updateToolTip(messageCount);
	},

	setBadge(shouldDisplayUnread: boolean) {
		if (is.macos || !tray) {
			return;
		}

		tray.setImage(getIconPath(shouldDisplayUnread));
	},
};

function updateToolTip(counter: number): void {
	if (!tray) {
		return;
	}

	let tooltip = app.name;

	if (counter > 0) {
		tooltip += `- ${counter} unread ${counter === 1 ? 'message' : 'messages'}`;
	}

	tray.setToolTip(tooltip);
}

function getIconPath(hasUnreadMessages: boolean): string {
	const icon = is.macos
		? getMacOSIconName(hasUnreadMessages)
		: getNonMacOSIconName(hasUnreadMessages);

	return path.join(__dirname, '..', `static/${icon}`);
}

function getNonMacOSIconName(hasUnreadMessages: boolean): string {
	return hasUnreadMessages ? 'IconTrayUnread.png' : 'IconTray.png';
}

function getMacOSIconName(hasUnreadMessages: boolean): string {
	return hasUnreadMessages ? 'IconMenuBarUnreadTemplate.png' : 'IconMenuBarTemplate.png';
}
