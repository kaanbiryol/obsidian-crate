/** Collects a page's uncaught errors. WebKit also reports a request the app starts while its
 * page unloads as "<url> due to access control checks." Requests to the app's own origin cannot
 * fail access control, so only those reports are dropped; other origins still count. */
export function collectPageErrors(page, origin, errors = []) {
	const unloading = `/${new URL(origin).host}/`;
	page.on('pageerror', ({ message }) => {
		if (message.startsWith(unloading) && message.endsWith(' due to access control checks.')) return;
		errors.push(message);
	});
	return errors;
}
