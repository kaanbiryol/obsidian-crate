import { corsResponse } from '../http/cors';
import { HOST_STATUS_KEY, parseHostStatus } from '../../../protocol/host-status';

/** A self-hosted server's host process writes its status; a Cloudflare deployment has none. */
export async function handleHostStatus(db: D1Database): Promise<Response> {
	const row = await db.prepare('SELECT value FROM maintenance_state WHERE key = ?').bind(HOST_STATUS_KEY).first<{ value: string }>();
	let host = null;
	try { host = row ? parseHostStatus(JSON.parse(row.value)) : null; } catch { /* A malformed record reads as none. */ }
	return corsResponse({ host });
}
