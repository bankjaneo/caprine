import process from 'node:process';
import {webFrame, contextBridge} from 'electron';
import {ipcRenderer as ipc} from 'electron-better-ipc';
import {is} from 'electron-util';
import elementReady from 'element-ready';
import {nativeTheme, BrowserWindow} from '@electron/remote';
import selectors from './browser/selectors';
import {toggleVideoAutoplay} from './autoplay';
import {sendConversationList} from './browser/conversation-list';
import {IToggleSounds, IToggleMuteNotifications} from './types';

type ThemeSource = typeof nativeTheme.themeSource;

// Inject scrollbar-hiding CSS immediately in preload to prevent white flash
webFrame.insertCSS('html::-webkit-scrollbar { display: none !important; }');

// Electron cannot complete a passkey (WebAuthn) sign-in, so Facebook's
// "Use face scan, fingerprint or screen lock" step spins forever. Hide WebAuthn
// from the page before its scripts run, so "Try another way" leads to a method
// that works here (approve from another device, or a code).
// contextBridge.executeInMainWorld is Electron 35+ (and still experimental). The x64
// mac build runs Electron 29, where calling it would throw here and stop the rest of
// this preload, so it is only used where it exists; on 29 the passkey step keeps
// spinning as before.
const {executeInMainWorld} = contextBridge as typeof contextBridge & {
	executeInMainWorld?: (executionScript: {func: () => void}) => unknown;
};

if (executeInMainWorld) {
	executeInMainWorld({
		// Must stay an arrow function: Electron serializes `func` with toString(), and
		// method shorthand (`func() {}`) is not a valid expression on its own, which
		// throws "Unexpected token '{'" and stops this whole preload from loading.
		// eslint-disable-next-line object-shorthand
		func: () => {
			try {
				// Delete rather than define as undefined, so `'PublicKeyCredential' in window`
				// is false too, not only `typeof`.
				Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
				const unsupported = async () => {
					throw new DOMException('Passkeys are not supported in this app', 'NotSupportedError');
				};

				Object.defineProperties(navigator.credentials, {
					get: {value: unsupported, configurable: true},
					create: {value: unsupported, configurable: true},
				});
			} catch (error) {
				console.warn('Caprine: could not hide WebAuthn from the page', error);
			}
		},
	});
}

async function withMenu(
	menuButtonElement: HTMLElement,
	callback: () => Promise<void> | void,
): Promise<void> {
	// Click the menu button
	menuButtonElement.click();

	// Wait for menu items to actually render
	await elementReady(`${selectors.conversationMenuSelectorNewDesign} [role=menuitem]`, {
		stopOnDomReady: false,
	});

	// Additional wait to ensure all menu items are fully rendered and positioned
	await new Promise(resolve => {
		setTimeout(resolve, 100);
	});

	// Execute callback to click the desired menu item
	await callback();
}

ipc.answerMain('show-preferences', async () => {
	if (isPreferencesOpen()) {
		return;
	}

	await openPreferences();
});

ipc.answerMain('new-conversation', async () => {
	document.querySelector<HTMLElement>('a[href="/messages/new/"]')!.click();
});

ipc.answerMain('create-channel', async () => {
	// Click "New message" button to open the dialog
	document.querySelector<HTMLElement>('a[href="/messages/new/"]')!.click();

	// Wait for the "Create channel" element to appear
	const createChannelElement = await elementReady<HTMLElement>('#newBroadcastChannel div', {
		stopOnDomReady: false,
	});

	if (createChannelElement) {
		createChannelElement.click();
	}
});

ipc.answerMain('log-out', async () => {
	const isUseWorkChat = await ipc.callMain<undefined, boolean>('get-config-useWorkChat');
	if (isUseWorkChat) {
		document.querySelector<HTMLElement>('._5lxs._3qct._p')!.click();

		// Menu creation is slow
		setTimeout(() => {
			const nodes = document.querySelectorAll<HTMLElement>(
				'._54nq._9jo._558b._2n_z li:last-child a',
			);

			nodes[nodes.length - 1].click();
		}, 250);
	} else {
		const banner = document.querySelector<HTMLElement>('[role="banner"]');

		// Temporarily show the banner so the profile button is interactive
		if (banner) {
			banner.style.setProperty('display', 'block', 'important');
		}

		// Click the profile button (last [aria-expanded] button in banner)
		const profileButtons = [...document.querySelectorAll<HTMLElement>(selectors.userProfileButton)];
		profileButtons[profileButtons.length - 1]?.click();

		// Wait for the profile dropdown to render
		await new Promise(resolve => {
			setTimeout(resolve, 300);
		});

		// Find the logout button inside the profile dialog.
		// The dialog contains: [...items..., Log out, More (aria-haspopup=menu)]
		// Logout is always the button immediately before the "More" expand button.
		const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
		if (dialog) {
			const dialogButtons = [...dialog.querySelectorAll<HTMLElement>('[role="button"]')]
				.filter(b => b.offsetParent !== null);
			const moreIndex = dialogButtons.findIndex(b => b.getAttribute('aria-haspopup') === 'menu');
			if (moreIndex > 0) {
				dialogButtons[moreIndex - 1]?.click();
			} else {
				// Fallback: last button in dialog
				dialogButtons[dialogButtons.length - 1]?.click();
			}
		}

		// Restore banner to hidden state
		if (banner) {
			banner.style.removeProperty('display');
		}
	}
});

ipc.answerMain('find', () => {
	// Scope to the Messenger nav (which contains [role=grid]) to avoid focusing
	// the main Facebook site search bar (index 0 on the page)
	document.querySelector<HTMLElement>('[role="navigation"]:has([role=grid]) input[type="search"]')!.focus();
});

async function openSearchInConversation() {
	const chatInfoButton = document.querySelector<HTMLElement>('[role=button]:has(path[d^="M18,10 C16.6195"])');
	const isPanelExpanded = chatInfoButton?.getAttribute('aria-expanded') === 'true';

	// Expand the right panel if it's collapsed
	if (!isPanelExpanded) {
		chatInfoButton?.click();
		// Wait for panel to expand and search button to appear
		await new Promise(resolve => {
			setTimeout(resolve, 300);
		});
	}

	// Click the Search button in the right panel (SVG path, language-independent)
	document.querySelector<HTMLElement>('[role=button]:has(path[d^="M7.5 1"])')?.click();
}

ipc.answerMain('search', () => {
	openSearchInConversation();
});

ipc.answerMain('insert-gif', () => {
	document.querySelector<HTMLElement>('[role=button]:has(path[d^="M7.695"])')!.click();
});

ipc.answerMain('insert-emoji', async () => {
	document.querySelector<HTMLElement>('[role=button]:has(path[d^="M210.5,405"])')!.click();
});

ipc.answerMain('insert-sticker', () => {
	document.querySelector<HTMLElement>('[role=button]:has(path[d^="M8.305"])')!.click();
});

ipc.answerMain('attach-files', () => {
	document.querySelector<HTMLElement>('[role=button]:has(path[d^="M7 4.25"])')!.click();
});

ipc.answerMain('focus-text-input', () => {
	document.querySelector<HTMLElement>('[role=textbox][contenteditable=true]')!.focus();
});

ipc.answerMain('next-conversation', nextConversation);

ipc.answerMain('previous-conversation', previousConversation);

ipc.answerMain('mute-conversation', async () => {
	await openMuteModal();
});

ipc.answerMain('delete-conversation', async () => {
	const index = selectedConversationIndex();

	if (index !== -1) {
		await deleteSelectedConversation();

		const key = index + 1;
		await jumpToConversation(key);
	}
});

ipc.answerMain('archive-conversation', async () => {
	const index = selectedConversationIndex();

	if (index !== -1) {
		await archiveSelectedConversation();

		const key = index + 1;
		await jumpToConversation(key);
	}
});

async function openHiddenPreferences(): Promise<boolean> {
	if (!isPreferencesOpen()) {
		document.documentElement.classList.add('hide-preferences-window');

		await openPreferences();

		return true;
	}

	return false;
}

async function toggleSounds({checked}: IToggleSounds): Promise<void> {
	const shouldClosePreferences = await openHiddenPreferences();

	const soundsCheckbox = document.querySelector<HTMLInputElement>(selectors.notificationCheckbox)!;
	if (checked === undefined || checked !== soundsCheckbox.checked) {
		soundsCheckbox.click();
	}

	if (shouldClosePreferences) {
		await closePreferences();
	}
}

ipc.answerMain('toggle-sounds', toggleSounds);

// Opens preferences in the background, runs the callback with the
// notification switch, and closes preferences again.
// Returns false if the switch could not be found.
async function withNotificationSwitch(callback: (notificationSwitch: HTMLInputElement) => boolean): Promise<boolean> {
	const shouldClosePreferences = await openHiddenPreferences();

	const notificationSwitch = document.querySelector<HTMLInputElement>(
		selectors.notificationCheckbox,
	);

	if (!notificationSwitch) {
		if (shouldClosePreferences) {
			await closePreferences();
		}

		return false;
	}

	const isResult = callback(notificationSwitch);

	if (shouldClosePreferences) {
		await closePreferences();
	}

	return isResult;
}

// Get current mute state without opening preferences (for startup sync)
ipc.answerMain('get-mute-notifications-state', async () =>
	withNotificationSwitch(notificationSwitch => notificationSwitch.getAttribute('aria-checked') !== 'true'),
);

ipc.answerMain('toggle-mute-notifications', async ({checked}: IToggleMuteNotifications) =>
	withNotificationSwitch(notificationSwitch => {
		// Check current state
		const isCurrentlyMuted = notificationSwitch.getAttribute('aria-checked') !== 'true';

		// Only toggle if current state doesn't match desired state
		// checked=true means user wants to MUTE (turn switch OFF)
		// checked=false means user wants to UNMUTE (turn switch ON)
		if (isCurrentlyMuted !== checked) {
			notificationSwitch.click();
		}

		// Return the muted state
		return checked;
	}),
);

ipc.answerMain('toggle-message-buttons', async () => {
	const isShowMessageButtons = await ipc.callMain<undefined, boolean>('get-config-showMessageButtons');
	document.body.classList.toggle('show-message-buttons', !isShowMessageButtons);
});

async function openSettingsMenuAndClickItem(
	identifier: {svgPathPrefix: string},
	options?: {waitForSelector?: string},
): Promise<void> {
	// Click the Settings button
	const settingsButton = document.querySelector<HTMLElement>(selectors.userMenuNewSidebar);
	if (!settingsButton) {
		return;
	}

	settingsButton.click();

	// Wait for the menu to appear
	await elementReady(selectors.conversationMenuSelectorNewDesign, {stopOnDomReady: false});

	// Find and click the menu item by SVG icon path (language-independent)
	const menuItems = document.querySelectorAll<HTMLElement>(
		`${selectors.conversationMenuSelectorNewDesign} [role="menuitem"]`,
	);

	for (const item of menuItems) {
		if (item.querySelector(`path[d^="${CSS.escape(identifier.svgPathPrefix)}"]`)) {
			item.click();
			break;
		}
	}

	// Optionally wait for something to appear after clicking
	if (options?.waitForSelector) {
		await elementReady(options.waitForSelector, {stopOnDomReady: false});
	}
}

ipc.answerMain('show-chats-view', async () => {
	// Use the existing Chats folder link so Facebook handles the navigation
	// client-side instead of reloading the whole page.
	const chatsLink = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].find(link => {
		const {pathname} = new URL(link.href);
		return pathname === '/messages/t/' || pathname === '/messages/t';
	});

	// The link is off-screen while a settings view such as Message Requests is
	// open, so fall back to a full navigation to close that view.
	if (chatsLink && chatsLink.getBoundingClientRect().left >= 0) {
		chatsLink.click();
		return;
	}

	await ipc.callMain('navigate-to-chats');
});

ipc.answerMain('show-requests-view', async () => {
	await openSettingsMenuAndClickItem({svgPathPrefix: 'M8 .5'});
});

ipc.answerMain('show-archive-view', async () => {
	await openSettingsMenuAndClickItem({svgPathPrefix: 'M8.75 10'});
});

ipc.answerMain('show-restricted-view', async () => {
	await openSettingsMenuAndClickItem({svgPathPrefix: 'M2.89 16.3'});
});

ipc.answerMain('toggle-video-autoplay', () => {
	toggleVideoAutoplay();
});

ipc.answerMain('reload', () => {
	location.reload();
});

async function setTheme(): Promise<void> {
	const theme = await ipc.callMain<undefined, ThemeSource>('get-config-theme');

	if (nativeTheme.themeSource !== theme) {
		nativeTheme.themeSource = theme;
	}

	setThemeElement(document.documentElement);
	updateVibrancy();
}

function setThemeElement(element: HTMLElement): void {
	const isUseDarkColors = nativeTheme.shouldUseDarkColors;
	element.classList.toggle('dark-mode', isUseDarkColors);
	element.classList.toggle('light-mode', !isUseDarkColors);
	element.classList.toggle('__fb-dark-mode', isUseDarkColors);
	element.classList.toggle('__fb-light-mode', !isUseDarkColors);
	removeThemeClasses(isUseDarkColors);
}

function removeThemeClasses(useDarkColors: boolean): void {
	// TODO: Workaround for Facebooks buggy frontend
	// The ui sometimes hardcodes ligth mode classes in the ui. This removes them so the class
	// in the root element would be used.
	const className = useDarkColors ? '__fb-light-mode' : '__fb-dark-mode';
	for (const element of document.querySelectorAll(`.${className}`)) {
		element.classList.remove(className);
	}
}

async function observeTheme(): Promise<void> {
	/*
	Listen for native theme changes (e.g., OS theme change when themeSource is 'system')
	*/
	nativeTheme.on('updated', setTheme);

	/*
	Main document's class list
	*/
	const observer = new MutationObserver((records: MutationRecord[]) => {
		// Find records that had class attribute changed
		const classRecords = records.filter(record => record.type === 'attributes' && record.attributeName === 'class');
		// Check if dark mode classes exists
		const isDark = classRecords.some(record => {
			const {classList} = (record.target as HTMLElement);
			return classList.contains('dark-mode') && classList.contains('__fb-dark-mode');
		});
		// If config and class list don't match, update class list
		if (nativeTheme.shouldUseDarkColors !== isDark) {
			setTheme();
		}
	});

	observer.observe(document.documentElement, {attributes: true, attributeFilter: ['class']});

	/*
	Added nodes (dialogs, etc.)
	*/
	const observerNew = new MutationObserver((records: MutationRecord[]) => {
		const nodeRecords = records.filter(record => record.addedNodes.length > 0);
		for (const nodeRecord of nodeRecords) {
			for (const newNode of nodeRecord.addedNodes) {
				if (newNode.nodeType !== Node.ELEMENT_NODE) {
					continue;
				}

				const element = newNode as HTMLElement;
				const {classList} = element;
				const isLight = classList.contains('light-mode') || classList.contains('__fb-light-mode');
				const isDark = classList.contains('dark-mode') || classList.contains('__fb-dark-mode');
				// Only convert nodes that explicitly declare the opposite mode. Neutral
				// nodes inherit the theme; tagging them with a mode class makes Facebook's
				// mode-scoped variables override values inherited from the themed
				// conversation (for example, custom chat bubble colors).
				if (nativeTheme.shouldUseDarkColors ? isLight : isDark) {
					setThemeElement(element);
				}
			}
		}

		// Menus are re-created in a portal every time they open, so they cannot
		// be observed directly. Catch new ones as they are added.
		if (nodeRecords.length > 0) {
			for (const menu of document.querySelectorAll<HTMLElement>('[role=menu].light-mode, [role=menu].__fb-light-mode')) {
				setThemeElement(menu);
			}
		}
	});

	/*
	Observe only elements where new nodes may need dark mode
	*/
	observerNew.observe(document.documentElement, {childList: true, subtree: true});

	const modalElements = await elementReady(selectors.preferencesSelector, {stopOnDomReady: false});
	if (modalElements) {
		observerNew.observe(modalElements, {childList: true});
	}
}

async function setPrivateMode(): Promise<void> {
	const isPrivateMode = await ipc.callMain<undefined, boolean>('get-config-privateMode');
	document.documentElement.classList.toggle('private-mode', isPrivateMode);

	if (is.macos) {
		sendConversationList();
	}
}

async function updateVibrancy(): Promise<void> {
	const {classList} = document.documentElement;

	classList.remove('sidebar-vibrancy', 'full-vibrancy');

	const vibrancy = await ipc.callMain<undefined, 'sidebar' | 'none' | 'full'>('get-config-vibrancy');

	switch (vibrancy) {
		case 'sidebar': {
			classList.add('sidebar-vibrancy');
			break;
		}

		case 'full': {
			classList.add('full-vibrancy');
			break;
		}

		default:
	}

	ipc.callMain('set-vibrancy');
}

async function updateSidebar(): Promise<void> {
	const {classList} = document.documentElement;

	classList.remove('sidebar-hidden', 'sidebar-force-narrow', 'sidebar-force-wide');

	const sidebar = await ipc.callMain<undefined, 'default' | 'hidden' | 'narrow' | 'wide'>('get-config-sidebar');

	switch (sidebar) {
		case 'hidden': {
			classList.add('sidebar-hidden');
			break;
		}

		case 'narrow': {
			classList.add('sidebar-force-narrow');
			break;
		}

		case 'wide': {
			classList.add('sidebar-force-wide');
			break;
		}

		default:
	}
}

async function updateDoNotDisturb(): Promise<void> {
	/* TODO: Implement this function
	const shouldClosePreferences = await openHiddenPreferences();

	if (shouldClosePreferences) {
		await closePreferences();
	}
	*/
}

function renderOverlayIcon(messageCount: number): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.height = 128;
	canvas.width = 128;
	canvas.style.letterSpacing = '-5px';

	const context = canvas.getContext('2d')!;
	context.fillStyle = '#f42020';
	context.beginPath();
	context.ellipse(64, 64, 64, 64, 0, 0, 2 * Math.PI);
	context.fill();
	context.textAlign = 'center';
	context.fillStyle = 'white';
	context.font = '90px sans-serif';
	context.fillText(String(Math.min(99, messageCount)), 64, 96);

	return canvas;
}

ipc.answerMain('update-sidebar', () => {
	updateSidebar();
});

ipc.answerMain('set-theme', setTheme);

ipc.answerMain('set-private-mode', setPrivateMode);

ipc.answerMain('update-vibrancy', () => {
	updateVibrancy();
});

ipc.answerMain('render-overlay-icon', (messageCount: number): {data: string; text: string} => ({
	data: renderOverlayIcon(messageCount).toDataURL(),
	text: String(messageCount),
}));

ipc.answerMain('render-native-emoji', (emoji: string): string => {
	const canvas = document.createElement('canvas');
	const context = canvas.getContext('2d')!;
	const systemFont = is.linux ? 'emoji, system-ui' : 'system-ui';
	canvas.width = 256;
	canvas.height = 256;
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	if (is.macos) {
		context.font = `256px ${systemFont}`;
		context.fillText(emoji, 128, 154);
	} else {
		context.textBaseline = 'bottom';
		context.font = `225px ${systemFont}`;
		context.fillText(emoji, 128, 256);
	}

	const dataUrl = canvas.toDataURL();
	return dataUrl;
});

ipc.answerMain('zoom-reset', async () => {
	await setZoom(1);
});

ipc.answerMain('zoom-in', async () => {
	let zoomFactor = await ipc.callMain<undefined, number>('get-config-zoomFactor');
	zoomFactor += 0.1;

	if (zoomFactor < 1.6) {
		await setZoom(zoomFactor);
	}
});

ipc.answerMain('zoom-out', async () => {
	let zoomFactor = await ipc.callMain<undefined, number>('get-config-zoomFactor');
	zoomFactor -= 0.1;

	if (zoomFactor >= 0.8) {
		await setZoom(zoomFactor);
	}
});

ipc.answerMain('jump-to-conversation', async (key: number) => {
	await jumpToConversation(key);
});

ipc.answerMain('open-conversation', async (href: string) => {
	await openConversation(href);
});

async function nextConversation(): Promise<void> {
	const index = selectedConversationIndex(1);

	if (index !== -1) {
		await selectConversation(index, 1);
	}
}

async function previousConversation(): Promise<void> {
	const index = selectedConversationIndex(-1);

	if (index !== -1) {
		await selectConversation(index, -1);
	}
}

async function jumpToConversation(key: number): Promise<void> {
	const index = key - 1;
	await selectConversation(index);
}

// Focus on the conversation with the given index
async function selectConversation(index: number, direction = 0): Promise<void> {
	await elementReady(selectors.conversationList, {stopOnDomReady: false});

	const rows = document.querySelectorAll<HTMLElement>(`${selectors.conversationList} [role="row"]`);
	const totalRows = rows.length;

	if (totalRows === 0) {
		return;
	}

	let currentIndex = ((index % totalRows) + totalRows) % totalRows;

	for (let attempt = 0; attempt < totalRows; attempt++) {
		const conversation = rows[currentIndex];

		if (conversation) {
			const link = conversation.querySelector<HTMLElement>('[role="link"]');
			if (link) {
				link.click();
				return;
			}
		}

		// Skip non-link rows (e.g. ads, "show more") by advancing in the direction
		if (direction === 0) {
			break;
		}

		const wrappedIndex = (currentIndex + direction) % totalRows;
		currentIndex = (wrappedIndex + totalRows) % totalRows;
	}
}

function selectedConversationIndex(offset = 0): number {
	const selected = document.querySelector<HTMLElement>(selectors.selectedConversation);

	if (!selected) {
		return -1;
	}

	const rows = document.querySelectorAll<HTMLElement>(`${selectors.conversationList} [role="row"]`);
	const list = [...rows];
	const newSelected = selected.closest<HTMLElement>('[role="row"]')!;
	const index = list.indexOf(newSelected) + offset;

	return ((index % list.length) + list.length) % list.length;
}

// The list reorders when a message arrives, so an index captured before sending a
// reply can point at a different conversation afterwards.
function selectedConversationHref(): string | undefined {
	return document.querySelector<HTMLAnchorElement>(selectors.selectedConversation)?.getAttribute('href') ?? undefined;
}

async function setZoom(zoomFactor: number): Promise<void> {
	const node = document.querySelector<HTMLElement>('#zoomFactor')!;
	node.textContent = `
		${selectors.conversationList} {zoom: ${zoomFactor} !important;}
		${selectors.conversationContent} {zoom: ${zoomFactor} !important;}
	`;
	await ipc.callMain<number, void>('set-config-zoomFactor', zoomFactor);
}

/**
Finds a menu item in [role=menu] by its icon SVG path prefix (language-independent).
*/
function findMenuItemByIconPath(svgPathPrefix: string): HTMLElement | undefined {
	const items = document.querySelectorAll<HTMLElement>(
		`${selectors.conversationMenuSelectorNewDesign} [role=menuitem]`,
	);
	for (const item of items) {
		if (item.querySelector(`path[d^="${CSS.escape(svgPathPrefix)}"]`)) {
			return item;
		}
	}

	return undefined;
}

/**
Returns all [role=menuitem] elements in the currently open conversation menu.
*/
function getConversationMenuItems(): HTMLElement[] {
	return [...document.querySelectorAll<HTMLElement>(
		`${selectors.conversationMenuSelectorNewDesign} [role=menuitem]`,
	)];
}

/**
Finds the Mute menu item: SVG path first, positional fallback (always index 1).
*/
function findMuteMenuItem(): HTMLElement | undefined {
	return findMenuItemByIconPath('M6.535 16.5') ?? getConversationMenuItems()[1] ?? undefined;
}

/**
Finds the Delete menu item: SVG path first, fallback via Report item anchor.
*/
function findDeleteMenuItem(): HTMLElement | undefined {
	const byPath = findMenuItemByIconPath('M8.75');
	if (byPath) {
		return byPath;
	}

	// Fallback: Delete is always right before Report (warning-triangle icon)
	const reportItem = findMenuItemByIconPath('M7.188 2.606');
	return (reportItem?.previousElementSibling as HTMLElement | undefined) ?? undefined;
}

async function withConversationMenu(callback: () => void): Promise<void> {
	const conversation = document.querySelector<HTMLElement>(selectors.selectedConversation)!.closest('[role=row]');

	// Find the menu button: the [role=button] whose parent has 'html-div' class (language-independent)
	// The conversation row may have multiple [role=button] elements (e.g., "View profile" + "More options")
	const buttons = conversation?.querySelectorAll<HTMLElement>('[role=button]');
	const menuButton = [...(buttons ?? [])].find(button => button.parentElement?.classList.contains('html-div')) ?? undefined;

	if (menuButton) {
		await withMenu(menuButton, callback);
	}
}

async function openMuteModal(): Promise<void> {
	await withConversationMenu(() => {
		findMuteMenuItem()?.click();
	});
}

/*
These functions assume:
- There is a selected conversation.
- That the conversation already has its conversation menu open.

In other words, you should only use this function within a callback that is provided to `withConversationMenu()`, because `withConversationMenu()` makes sure to have the conversation menu open before executing the callback and closes the conversation menu afterwards.
*/

async function archiveSelectedConversation(): Promise<void> {
	await withConversationMenu(() => {
		// Archive has no unique SVG icon; find it as the sibling immediately before Delete
		const archiveItem = findDeleteMenuItem()?.previousElementSibling as HTMLElement | undefined;
		archiveItem?.click();
	});
}

async function deleteSelectedConversation(): Promise<void> {
	await withConversationMenu(() => {
		findDeleteMenuItem()?.click();
	});
}

async function openPreferences(): Promise<void> {
	await openSettingsMenuAndClickItem(
		{svgPathPrefix: 'M10 5.75'},
		{waitForSelector: selectors.preferencesSelector},
	);
}

function isPreferencesOpen(): boolean {
	return Boolean(document.querySelector<HTMLElement>(selectors.preferencesSelector));
}

async function closePreferences(): Promise<void> {
	// Wait for the preferences window to be closed, then remove the class from the document
	const preferencesOverlayObserver = new MutationObserver(() => {
		if (document.querySelector(selectors.preferencesSelector)) {
			return;
		}

		document.documentElement.classList.remove('hide-preferences-window');
		preferencesOverlayObserver.disconnect();
	});

	const preferencesOverlay = document.querySelector(selectors.preferencesSelector)!;

	preferencesOverlayObserver.observe(document.documentElement, {childList: true, subtree: true});

	const closeButton = preferencesOverlay.querySelector(selectors.closePreferencesButton)!;
	(closeButton as HTMLElement)?.click();
}

function insertionListener(event: AnimationEvent): void {
	if (event.animationName === 'nodeInserted' && event.target) {
		event.target.dispatchEvent(new Event('mouseover', {bubbles: true}));
	}
}

async function observeAutoscroll(): Promise<void> {
	const mainElement = await elementReady('[role=main]', {stopOnDomReady: false});
	if (!mainElement) {
		return;
	}

	// Tolerance for "the viewport is at the bottom". Anything above it means the
	// user scrolled away, and their position must be left alone.
	const bottomTolerance = 4;

	let logElement: HTMLElement | undefined;
	let chatElement: HTMLElement | undefined;
	let conversationPath = location.pathname;
	let messageObserver: MutationObserver | undefined;
	let unhookScroll: (() => void) | undefined;
	let lastScrollTop = 0;
	let userScrolledUp = false;

	const isAtBottom = (element: HTMLElement): boolean =>
		element.scrollHeight - element.scrollTop - element.clientHeight <= bottomTolerance;

	const scrollToBottom = (scrollableElement: HTMLElement): void => {
		scrollableElement.scroll({
			top: Number.MAX_SAFE_INTEGER,
			behavior: 'smooth',
		});
	};

	const hookMessageObserver = async (): Promise<void> => {
		const log = await elementReady<HTMLElement>('[role=log]', {stopOnDomReady: false});

		if (!log) {
			return;
		}

		// The log itself is not scrollable; its first scrollable descendant is.
		const scroller = [...log.querySelectorAll<HTMLElement>('*')].find(element => {
			const {overflowY} = getComputedStyle(element);
			return overflowY === 'auto' || overflowY === 'scroll';
		}) ?? log;

		// Already hooked to this conversation. Re-hooking on every change would
		// stack up observers that all fight over the scroll position.
		if (log === logElement && scroller === chatElement) {
			// Opening another conversation can reuse the same nodes, so follow the
			// URL to still land at the bottom of the new one.
			if (location.pathname !== conversationPath) {
				conversationPath = location.pathname;
				userScrolledUp = false;
				lastScrollTop = scroller.scrollTop;
				scrollToBottom(scroller);
			}

			return;
		}

		messageObserver?.disconnect();
		unhookScroll?.();

		logElement = log;
		chatElement = scroller;
		conversationPath = location.pathname;

		// Follow new messages only until the user scrolls up. Distance alone is not
		// enough: after "Jump to bottom" a light scroll stays close to the bottom,
		// and the log mutates constantly (older history, typing, seen states), so
		// each mutation would pull the viewport back down.
		const handleScroll = (): void => {
			const {scrollTop} = scroller;

			if (scrollTop < lastScrollTop - 2) {
				userScrolledUp = true;
			} else if (isAtBottom(scroller)) {
				userScrolledUp = false;
			}

			lastScrollTop = scrollTop;
		};

		scroller.addEventListener('scroll', handleScroll, {passive: true});
		unhookScroll = () => {
			scroller.removeEventListener('scroll', handleScroll);
		};

		// Scroll to the bottom when opening different conversation
		userScrolledUp = false;
		lastScrollTop = scroller.scrollTop;
		scrollToBottom(scroller);

		messageObserver = new MutationObserver((records: MutationRecord[]) => {
			// Only follow new messages while the user is still at the bottom.
			// Loading older history mutates the log too, so deciding this from where
			// the mutation landed pulls the viewport back down on every scroll up.
			if (userScrolledUp) {
				return;
			}

			const newMessages: MutationRecord[] = records.filter(record =>
				// The mutation is an addition
				record.addedNodes.length > 0
				// ... of a div       (skip the "seen" status change)
				&& (record.addedNodes[0] as HTMLElement).tagName === 'DIV',
			);

			if (newMessages.length > 0) {
				// Scroll to the bottom when there are new messages
				scrollToBottom(scroller);
			}
		});

		messageObserver.observe(scroller, {childList: true, subtree: true});
	};

	hookMessageObserver();

	// Hook it again if conversation changes
	const conversationObserver = new MutationObserver(hookMessageObserver);
	conversationObserver.observe(mainElement, {childList: true});
}

async function observeThemeBugs(): Promise<void> {
	const rootObserver = new MutationObserver((record: MutationRecord[]) => {
		const newNodes: MutationRecord[] = record
			.filter(record => record.addedNodes.length > 0 || record.removedNodes.length > 0);

		if (newNodes) {
			removeThemeClasses(nativeTheme.shouldUseDarkColors);
		}
	});

	rootObserver.observe(document.documentElement, {childList: true, subtree: true});
}

// Listen for emoji element dom insertion
document.addEventListener('animationstart', insertionListener, {capture: false});

// Inject a CSS class on the messenger layout container to enable proper styling
function injectMessengerLayoutClass(): void {
	const threadListNavigation = document.querySelector('[role="navigation"]:has([role="grid"])');
	threadListNavigation?.parentElement?.classList.add('caprine-thread-list-container');
}

// Observe for navigation changes and re-inject the class when needed
function observeMessengerLayout(): void {
	const observer = new MutationObserver(() => {
		// Check if the class is missing but the navigation exists
		const threadListNavigation = document.querySelector('[role="navigation"]:has([role="grid"])');
		if (threadListNavigation?.parentElement && !threadListNavigation.parentElement.classList.contains('caprine-thread-list-container')) {
			threadListNavigation.parentElement.classList.add('caprine-thread-list-container');
		}
	});

	observer.observe(document.body, {childList: true, subtree: true});
}

// Inject a global style node to maintain custom appearance after conversation change or startup
document.addEventListener('DOMContentLoaded', async () => {
	const style = document.createElement('style');
	style.id = 'zoomFactor';
	document.body.append(style);

	// Inject messenger layout class for proper padding and spacing
	injectMessengerLayoutClass();
	observeMessengerLayout();

	// Set the zoom factor if it was set before quitting
	const zoomFactor = await ipc.callMain<undefined, number>('get-config-zoomFactor');
	setZoom(zoomFactor);

	// Enable OS specific styles
	document.documentElement.classList.add(`os-${process.platform}`);

	// Restore sidebar view state to what is was set before quitting
	updateSidebar();

	// Activate Dark Mode if it was set before quitting
	setTheme();
	// Observe for dark mode changes
	observeTheme();

	// Activate Private Mode if it was set before quitting
	setPrivateMode();

	// Configure do not disturb
	if (is.macos) {
		await updateDoNotDisturb();
	}

	// Disable autoplay if set in settings
	toggleVideoAutoplay();

	// Hook auto-scroll observer
	observeAutoscroll();

	// Hook broken dark mode observer
	observeThemeBugs();

	// Inject a transparent drag bar at the top of the window on macOS.
	// This is needed because Facebook's JS event handlers on child elements
	// prevent -webkit-app-region: drag from working when the window is focused.
	// The drag bar sits above all web content and handles window dragging.
	// On mousemove, we toggle pointer-events to allow clicking interactive
	// elements (buttons, links) underneath while keeping empty space draggable.
	if (is.macos) {
		const dragBarHeight = 24;
		const dragBar = document.createElement('div');
		dragBar.id = 'caprine-drag-bar';
		dragBar.style.position = 'fixed';
		dragBar.style.top = '0';
		dragBar.style.left = '0';
		dragBar.style.right = '0';
		dragBar.style.height = `${dragBarHeight}px`;
		dragBar.style.zIndex = '99999';
		dragBar.style.setProperty('-webkit-app-region', 'drag');
		document.body.append(dragBar);

		const interactiveSelector = 'button, a[href], input, select, textarea, [role="button"], [role="link"], [role="search"], [contenteditable="true"]';

		// Debounce mousemove to reduce CPU usage - only process every 100ms
		let debounceTimer: ReturnType<typeof setTimeout> | undefined;
		let lastMouseX = 0;
		let lastMouseY = 0;
		document.addEventListener('mousemove', (event: MouseEvent) => {
			lastMouseX = event.clientX;
			lastMouseY = event.clientY;

			if (debounceTimer) {
				return;
			}

			debounceTimer = setTimeout(() => {
				debounceTimer = undefined;

				if (lastMouseY >= dragBarHeight) {
					dragBar.style.pointerEvents = '';
					return;
				}

				// Temporarily hide drag bar to find what's underneath
				dragBar.style.pointerEvents = 'none';
				const target = document.elementFromPoint(lastMouseX, lastMouseY);

				if (target?.closest(interactiveSelector)) {
					// Over an interactive element - keep drag bar transparent for clicks
					return;
				}

				// Over empty space - re-enable drag bar for window dragging
				dragBar.style.pointerEvents = '';
			}, 100);
		}, {passive: true});

		// Hit-test immediately when the pointer enters the drag bar. The
		// debounced mousemove check above can trail a fast click by up to
		// 100ms, which makes controls near the top edge (e.g. media viewer
		// buttons) unresponsive.
		dragBar.addEventListener('pointerover', (event: PointerEvent) => {
			dragBar.style.pointerEvents = 'none';
			const target = document.elementFromPoint(event.clientX, event.clientY);

			if (!target?.closest(interactiveSelector)) {
				dragBar.style.pointerEvents = '';
			}
		});

		// Fallback dragging for when the native draggable-region gesture never
		// consumes the mousedown (issue #41: on some macOS versions and
		// window-management setups the window only moves for a moment or not
		// at all, while the page receives the full mouse sequence). In that
		// state we track the mouse here and move the window ourselves. When
		// the gesture works, the mousedown is consumed before it reaches the
		// page and this stays dormant.
		let dragStartWindow: {x: number; y: number} | undefined;
		let dragStartScreen: {x: number; y: number} | undefined;
		let isFallbackDragging = false;

		const endFallbackDrag = () => {
			dragStartWindow = undefined;
			dragStartScreen = undefined;
			isFallbackDragging = false;
		};

		globalThis.addEventListener('mousedown', (event: MouseEvent) => {
			if (event.button !== 0 || event.clientY >= dragBarHeight) {
				return;
			}

			// Don't steal the press from controls that sit under the strip.
			dragBar.style.pointerEvents = 'none';
			const target = document.elementFromPoint(event.clientX, event.clientY);
			dragBar.style.pointerEvents = '';

			if (target?.closest(interactiveSelector)) {
				return;
			}

			const bounds = BrowserWindow.getAllWindows()[0].getBounds();
			dragStartWindow = {x: bounds.x, y: bounds.y};
			dragStartScreen = {x: event.screenX, y: event.screenY};
		}, {capture: true, passive: true});

		globalThis.addEventListener('mousemove', (event: MouseEvent) => {
			if (!dragStartWindow || !dragStartScreen) {
				return;
			}

			const deltaX = event.screenX - dragStartScreen.x;
			const deltaY = event.screenY - dragStartScreen.y;

			if (!isFallbackDragging && Math.hypot(deltaX, deltaY) < 3) {
				return;
			}

			const bounds = BrowserWindow.getAllWindows()[0].getBounds();

			if (!isFallbackDragging) {
				// If the window is already following the cursor, the native
				// drag is alive and we must not fight it.
				if (Math.hypot(bounds.x - dragStartWindow.x, bounds.y - dragStartWindow.y) > 6) {
					endFallbackDrag();
					return;
				}

				isFallbackDragging = true;
			}

			BrowserWindow.getAllWindows()[0].setPosition(
				dragStartWindow.x + deltaX,
				dragStartWindow.y + deltaY,
			);
		}, {capture: true, passive: true});

		globalThis.addEventListener('mouseup', endFallbackDrag, {capture: true, passive: true});
	}
});

// Handle title bar double-click.
globalThis.addEventListener('dblclick', (event: Event) => {
	const target = event.target as HTMLElement;
	const titleBar = target.closest('#caprine-drag-bar, ._36ic._5l-3, ._5742, ._6-xk, ._673w');

	if (!titleBar) {
		return;
	}

	ipc.callMain('titlebar-doubleclick');
}, {
	passive: true,
});

function filenameFromMimeType(mimeType: string): string {
	const extension: Record<string, string> = {
		'application/pdf': 'file.pdf',
		'image/jpeg': 'image.jpg',
		'image/png': 'image.png',
		'image/gif': 'image.gif',
		'video/mp4': 'video.mp4',
		'audio/mpeg': 'audio.mp3',
		'application/zip': 'archive.zip',
	};
	const base = mimeType.split(';', 1)[0]?.trim() ?? '';
	return extension[base] ?? 'download';
}

function handleLinkClick(event: MouseEvent, target: HTMLElement): boolean {
	const link = target.closest<HTMLAnchorElement>('a[href]');
	if (!link) {
		return false;
	}

	const href = link.getAttribute('href');
	if (!href || href.startsWith('#') || href.toLowerCase().startsWith('javascript')) {
		return false;
	}

	const fullUrl = href.startsWith('http') ? href : new URL(href, location.href).href;
	const url = new URL(fullUrl);

	if (isInternalUrl(url)) {
		return false;
	}

	if (href.startsWith('blob:')) {
		event.preventDefault();
		event.stopPropagation();
		event.stopImmediatePropagation();

		void (async () => {
			try {
				const response = await fetch(href);
				const arrayBuffer = await response.arrayBuffer();
				const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
				// Facebook renders the download control with an empty `download` attribute in
				// some viewers, and `getAttribute` reports it as `''` — so `||` (not `??`) is
				// required to fall through empty strings to the MIME-type fallback
				// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
				const filename = link.getAttribute('download') || link.textContent?.trim() || filenameFromMimeType(contentType);
				await ipc.callMain('save-blob-file', {data: arrayBuffer, filename});
			} catch {}
		})();

		return true;
	}

	event.preventDefault();
	event.stopPropagation();
	event.stopImmediatePropagation();

	ipc.callMain('open-external', fullUrl);

	return true;
}

function isInternalUrl(url: URL): boolean {
	const isFacebookDomain = url.hostname === 'www.facebook.com'
		|| url.hostname === 'web.facebook.com'
		|| url.hostname.endsWith('.facebook.com');

	if (!isFacebookDomain) {
		return false;
	}

	const internalPaths = [
		'/messages',
		'/login',
		'/checkpoint',
		'/two_step_verification',
		'/two_factor',
	];

	return internalPaths.some(path => url.pathname.startsWith(path))
		|| url.pathname === '/'
		|| url.pathname === '';
}

document.addEventListener('click', (event: MouseEvent) => {
	const target = event.target as HTMLElement;

	const currentUrl = new URL(location.href);
	const isFacebookDomain = currentUrl.hostname.endsWith('.facebook.com') || currentUrl.hostname === 'www.facebook.com' || currentUrl.hostname === 'web.facebook.com';
	const isMessagesPage = isFacebookDomain && currentUrl.pathname.startsWith('/messages');
	const isLoginPage = isFacebookDomain && (
		currentUrl.pathname.startsWith('/login')
		|| currentUrl.pathname.startsWith('/checkpoint')
		|| currentUrl.pathname.startsWith('/two_step_verification')
		|| currentUrl.pathname.startsWith('/two_factor')
		|| currentUrl.pathname === '/'
	);

	if ((!isMessagesPage && !isLoginPage) || (target.tagName === 'IMG')) {
		return;
	}

	handleLinkClick(event, target);
}, {
	capture: true,
});

window.addEventListener('load', async () => {
	if (!location.pathname.startsWith('/login')) {
		return;
	}

	const keepMeSignedInCheckbox = document.querySelector<HTMLInputElement>('[id^="u_0_0"]');
	if (!keepMeSignedInCheckbox) {
		return;
	}

	const isKeepMeSignedInConfig = await ipc.callMain<undefined, boolean>('get-config-keepMeSignedIn');
	keepMeSignedInCheckbox.checked = isKeepMeSignedInConfig;
	keepMeSignedInCheckbox.addEventListener('change', async () => {
		// Save what the box now says. Reading the config back and writing the
		// same value meant the setting could never change.
		await ipc.callMain('set-config-keepMeSignedIn', keepMeSignedInCheckbox.checked);
	});
});

// Toggles styles for inactive window
window.addEventListener('blur', () => {
	document.documentElement?.classList.add('is-window-inactive');
});
window.addEventListener('focus', () => {
	document.documentElement?.classList.remove('is-window-inactive');
});

// It's not possible to add multiple accelerators
// so this needs to be done the old-school way
document.addEventListener('keydown', async event => {
	// The `!event.altKey` part is a workaround for https://github.com/electron/electron/issues/13895
	const isCombineKey = is.macos ? event.metaKey : event.ctrlKey && !event.altKey;

	if (!isCombineKey) {
		return;
	}

	if (event.key === 'Tab') {
		event.preventDefault();
		await (event.shiftKey ? previousConversation() : nextConversation());

		return;
	}

	if (event.key === ']') {
		event.preventDefault();
		await nextConversation();
	}

	if (event.key === '[') {
		event.preventDefault();
		await previousConversation();
	}

	const number = Number.parseInt(event.code.slice(-1), 10);

	if (number >= 1 && number <= 9) {
		await jumpToConversation(number);
	}
});

// Pass events sent via `window.postMessage` on to the main process
window.addEventListener('message', async ({data: {type, data}}) => {
	if (type === 'notification') {
		showNotification(data as NotificationEvent);
	}
});

function showNotification({id, href, title, body, icon, silent}: NotificationEvent): void {
	const image = new Image();
	image.crossOrigin = 'anonymous';
	image.src = icon;

	image.addEventListener('load', () => {
		const canvas = document.createElement('canvas');
		const context = canvas.getContext('2d')!;

		canvas.width = image.width;
		canvas.height = image.height;

		context.drawImage(image, 0, 0, image.width, image.height);

		ipc.callMain('notification', {
			id,
			href,
			title,
			body,
			icon: canvas.toDataURL(),
			silent,
		});
	});
}

const poll = async (predicate: () => boolean, timeout: number): Promise<boolean> => {
	const deadline = Date.now() + timeout;
	const retry = async (): Promise<boolean> => {
		if (predicate()) {
			return true;
		}

		if (Date.now() > deadline) {
			return false;
		}

		await new Promise(resolve => {
			setTimeout(resolve, 50);
		});
		return retry();
	};

	return retry();
};

async function openConversation(href: string): Promise<boolean> {
	await elementReady(selectors.conversationList, {stopOnDomReady: false});
	const link = document.querySelector<HTMLElement>(
		`${selectors.conversationList} [role="row"] [role="link"][href="${CSS.escape(href)}"]`,
	);
	link?.click();
	return Boolean(link);
}

const stripTrailingSlash = (value: string): string => (value.endsWith('/') ? value.slice(0, -1) : value);

function isOnConversation(href: string | undefined): boolean {
	if (!href) {
		return true;
	}

	const target = stripTrailingSlash(new URL(href, location.href).pathname);
	return stripTrailingSlash(location.pathname) === target;
}

async function waitForConversation(href: string | undefined): Promise<boolean> {
	if (!href) {
		return true;
	}

	// Messenger navigates from its own `onclick`, but only when the notification went
	// through the injected script, so fall back to opening the conversation ourselves
	const onTarget = (): boolean => isOnConversation(href);
	const wasOnTarget = onTarget();
	const composerBefore = findComposer();

	if (!wasOnTarget) {
		await poll(onTarget, 600);

		if (!onTarget()) {
			await openConversation(href);
			await poll(onTarget, 2000);
		}

		// Never insert the reply when the navigation did not happen: that is what
		// puts the text into the conversation that was open before.
		if (!onTarget()) {
			return false;
		}
	}

	// The URL updates before the thread view does, sometimes synchronously, so this has
	// to wait for the composer even when the URL already matches: text inserted into the
	// outgoing composer is dropped when the new conversation renders
	await poll(() => {
		const composer = findComposer();
		return Boolean(composer) && composer !== composerBefore;
	}, 1000);

	return onTarget();
}

function findComposer(): HTMLElement | undefined {
	return document.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]')
		?? document.querySelector<HTMLElement>('[contenteditable="true"]')
		?? undefined;
}

// The last button in the composer region is the send control when there is text,
// and the like/emoji control when the composer is empty.
function findComposerButton(): HTMLElement | undefined {
	const composer = findComposer()?.closest<HTMLElement>('[role="region"]');
	return composer ? [...composer.querySelectorAll<HTMLElement>('[role="button"]')].at(-1) : undefined;
}

// The empty composer holds an emoji image, while the send control is an SVG. That
// distinguishes them without relying on the localized label (which also contains a
// randomly picked emoji).
function isSendButton(button: HTMLElement | undefined): boolean {
	return Boolean(button?.querySelector(':scope svg path'));
}

function composerText(): string {
	return (findComposer()?.textContent ?? '').replaceAll('\u{200B}', '').trim();
}

// The empty composer shows an emoji-like button, and only swaps in the send
// control once the editor has processed the insertion. Inserting while the window
// is still activating is dropped on a later render, so retry instead of clicking
// whatever control happens to be in the slot.
async function sendReply(message: string, href: string | undefined): Promise<boolean> {
	const draftBefore = findComposer()?.textContent ?? '';
	const maxAttempts = 3;

	const attemptSend = async (attempt: number): Promise<boolean> => {
		// A reply can be delivered twice (for example a repeated Enter in the banner).
		// Never insert it into whatever conversation happens to be open after the
		// first one already switched back.
		if (!isOnConversation(href)) {
			return false;
		}

		const inputField = findComposer();
		if (!inputField) {
			return false;
		}

		// The editor only fires the input events that update its state while the document
		// has focus, so text inserted into a background window is dropped on the next render
		await poll(() => document.hasFocus(), 1000);

		if (!isOnConversation(href) || !inputField.isConnected) {
			return false;
		}

		inputField.focus();
		if (!inputField.contains(document.activeElement)) {
			return attempt + 1 < maxAttempts ? attemptSend(attempt + 1) : false;
		}

		insertMessageText(message, inputField);

		// Wait for the editor to swap the like control for the send control. Clicking
		// the slot while it still shows the like control sends a like instead.
		await poll(() => isSendButton(findComposerButton()), 1000);
		const sendButton = findComposerButton();
		if (!isOnConversation(href) || !inputField.isConnected || !sendButton || !isSendButton(sendButton)) {
			// The insertion was dropped or the conversation changed under us.
			return attempt + 1 < maxAttempts ? attemptSend(attempt + 1) : false;
		}

		sendButton.click();

		// The composer clears when the editor accepts the send. Restoring the draft or
		// switching conversations before that leaves the reply behind or lets the next
		// conversation's empty composer turn the click into a like.
		const sent = await poll(() => composerText() === '', 1500);
		if (!sent) {
			return attempt + 1 < maxAttempts ? attemptSend(attempt + 1) : false;
		}

		if (draftBefore) {
			const composer = findComposer();
			if (composer) {
				composer.focus();
				insertMessageText(draftBefore, composer);
			}
		}

		return true;
	};

	const sent = await attemptSend(0);
	if (!sent) {
		console.error('Could not send the notification reply');
	}

	return sent;
}

function insertMessageText(text: string, inputField: HTMLElement): void {
	// Workaround: insert placeholder value to get execCommand working
	if (!inputField.textContent) {
		const event = new InputEvent('textInput', {
			bubbles: true,
			cancelable: true,
			data: '_',
			view: globalThis as unknown as Window,
		});
		inputField.dispatchEvent(event);
	}

	document.execCommand('selectAll', false, undefined);
	document.execCommand('insertText', false, text);
}

ipc.answerMain('notification-callback', async (data: any) => {
	window.postMessage({type: 'notification-callback', data}, '*');

	if (data.href) {
		await openConversation(data.href as string);
	}
});

let lastReply: {id: number; reply: string; time: number} | undefined;

// A repeated Enter in the banner can deliver the same reply twice. The second one
// would run after the first already switched back to the previous conversation.
function isDuplicateReply(id: number, reply: string): boolean {
	const now = Date.now();

	if (!lastReply) {
		lastReply = {id, reply, time: now};
		return false;
	}

	const duplicate = lastReply.id === id
		&& lastReply.reply === reply
		&& now - lastReply.time < 1000;

	lastReply = {id, reply, time: now};
	return duplicate;
}

let replyQueue = Promise.resolve();

async function handleNotificationReply(data: any): Promise<void> {
	const previousConversation = selectedConversationIndex();
	const previousConversationHref = selectedConversationHref();
	const href = data.href as string | undefined;

	// Still hand the callback to the page so Messenger's own `onclick` runs where the
	// notification did come from the injected script
	window.postMessage(
		{
			type: 'notification-reply-callback',
			data,
		},
		'*',
	);

	const onTarget = await waitForConversation(href);
	if (!onTarget) {
		console.error('Could not open the conversation for the notification reply');
		return;
	}

	const sent = await sendReply(data.reply as string, href);
	if (!sent) {
		return;
	}

	if (previousConversationHref) {
		const restored = await openConversation(previousConversationHref);
		if (restored) {
			return;
		}
	}

	if (previousConversation >= 0) {
		await selectConversation(previousConversation);
	}
}

ipc.answerMain('notification-reply-callback', async (data: any) => {
	if (isDuplicateReply(data.id as number, data.reply as string)) {
		console.warn('Ignored duplicate notification reply');
		return;
	}

	// Run replies one at a time so two banners cannot navigate and send at once.
	const task = replyQueue
		.then(async () => handleNotificationReply(data))
		.catch((error: unknown) => {
			console.error('Notification reply failed', error);
		});
	replyQueue = task;
	return task;
});
