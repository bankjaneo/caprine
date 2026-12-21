import {
	Notification,
	nativeImage,
	type MenuItemConstructorOptions,
} from 'electron';
import {ipcMain as ipc} from 'electron-better-ipc';
import {is} from 'electron-util';
import config from './config';
import {getWindow, sendAction, showAndFocusWindow} from './util';

export type PresenceContact = {
	href: string;
	label: string;
	online: boolean;
	icon: string;
};

let contacts: PresenceContact[] = [];
let online = new Set<string>();
let hasFirstReading = false;
const notifications = new Map<string, Notification>();

export function getContacts(): PresenceContact[] {
	return contacts;
}

export function openConversation(href: string): void {
	showAndFocusWindow(getWindow());
	sendAction('open-conversation', href);
}

function isWatched(href: string): boolean {
	return config.get('notifyWhenOnline').some(contact => contact.href === href);
}

function toggleWatch(contact: PresenceContact): void {
	const watched = config.get('notifyWhenOnline');
	config.set('notifyWhenOnline', isWatched(contact.href)
		? watched.filter(({href}) => href !== contact.href)
		: [...watched, {href: contact.href, label: contact.label}]);
}

function notifyOnline(contact: PresenceContact): void {
	if (config.get('notificationsMuted')) {
		return;
	}

	notifications.get(contact.href)?.close();

	const notification = new Notification({
		title: contact.label,
		body: 'is online now',
		...(contact.icon.startsWith('data:') && {icon: nativeImage.createFromDataURL(contact.icon)}),
		silent: is.linux || is.macos,
	});

	notification.on('click', () => {
		openConversation(contact.href);
	});

	notification.on('close', () => {
		if (notifications.get(contact.href) === notification) {
			notifications.delete(contact.href);
		}
	});

	notifications.set(contact.href, notification);
	notification.show();
}

// `onChange` runs when the set of online contacts changes, so the menus can be rebuilt
export function startPresence(onChange: () => void): void {
	ipc.answerRenderer('presence', (list: PresenceContact[]) => {
		contacts = list;
		const nowOnline = new Set(list.filter(contact => contact.online).map(({href}) => href));

		// Contacts already online when Caprine starts are not news
		if (hasFirstReading) {
			for (const contact of list) {
				if (contact.online && !online.has(contact.href) && isWatched(contact.href)) {
					notifyOnline(contact);
				}
			}
		}

		const changed = nowOnline.size !== online.size || !nowOnline.isSubsetOf(online);
		online = nowOnline;
		hasFirstReading = true;

		if (changed) {
			onChange();
		}
	});
}

export function presenceMenuItems(): MenuItemConstructorOptions[] {
	const onlineContacts = contacts.filter(contact => contact.online);
	const watched = config.get('notifyWhenOnline');
	// Watched contacts that scrolled out of the chat list stay in the menu, so they can be turned off
	const offList = watched
		.filter(({href}) => contacts.every(contact => contact.href !== href))
		.map(({href, label}) => ({
			href, label, online: false, icon: '',
		}));

	return [
		{
			label: `Online Now (${onlineContacts.length})`,
			submenu: onlineContacts.length > 0
				? onlineContacts.map(contact => ({
					label: `🟢 ${contact.label}`,
					click() {
						openConversation(contact.href);
					},
				}))
				: [{label: 'Nobody online (Active Status must be on)', enabled: false}],
		},
		{
			label: 'Notify When Online',
			submenu: [...contacts, ...offList].map(contact => ({
				label: contact.label,
				type: 'checkbox' as const,
				checked: isWatched(contact.href),
				click() {
					toggleWatch(contact);
				},
			})),
		},
	];
}
