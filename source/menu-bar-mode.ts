import {
	app,
	globalShortcut,
	BrowserWindow,
	Menu,
} from 'electron';
import {is} from 'electron-util';
import config from './config';
import tray from './tray';

const menuBarShortcut = 'Command+Shift+y';

export function toggleMenuBarMode(window: BrowserWindow): void {
	const isEnabled = config.get('menuBarMode');
	const menuItem = Menu.getApplicationMenu()!.getMenuItemById('menuBarMode')!;

	menuItem.checked = isEnabled;

	if (isEnabled) {
		const showDockIcon = config.get('showDockIcon');

		// `setVisibleOnAllWorkspaces` transforms the process type by default, which
		// makes `app.dock.hide()` ineffective. Hide the dock first and skip the
		// transform so menu bar mode can stay dock-less.
		if (!showDockIcon) {
			app.dock?.hide();
		}

		window.setVisibleOnAllWorkspaces(true, {
			skipTransformProcessType: !showDockIcon,
		});

		if (showDockIcon) {
			app.dock?.show();
		}

		globalShortcut.register(menuBarShortcut, () => {
			if (window.isVisible() && !(is.macos && app.isHidden())) {
				window.hide();
			} else {
				window.show();
				window.focus();
			}
		});

		tray.create(window);
	} else {
		window.setVisibleOnAllWorkspaces(false);

		globalShortcut.unregister(menuBarShortcut);

		tray.destroy();
		app.dock?.show();
		window.show();
	}
}

export function setUpMenuBarMode(window: BrowserWindow): void {
	if (is.macos) {
		toggleMenuBarMode(window);
	} else if (config.get('showTrayIcon') && !config.get('quitOnWindowClose')) {
		tray.create(window);
	}
}
