import { beginReminderOperation } from '../operations';
import { corsResponse } from '../../http/cors';
import type { Env } from '../../types';
import { parseJsonObject, parseStringArray } from '../../http/request-validation';
import { parseFolderPath, parseProjectPath } from '../requests';
import { commitReminderCommand } from '../command';
import { MAX_REMINDERS_PER_NOTE } from '@/protocol/reminder-operation';

export async function handleReorderReminders(request: Request, env: Env, arm?: () => Promise<void>): Promise<Response> {
	const parsedBody = await parseJsonObject(request);
	if (!parsedBody.ok) return parsedBody.response;

	const operation = await beginReminderOperation(env.DB, parsedBody.value, 'reorder', arm);
	if (operation instanceof Response) return operation;

	const folderPath = parseFolderPath(parsedBody.value.folderPath);
	const project = parseProjectPath(parsedBody.value.project);
	// Paging changes only mounted rows; reorder still submits the complete project
	// order. The shared JSON reader also bounds the entire request to 1 MiB.
	const orderedIds = parseStringArray(parsedBody.value.orderedIds, MAX_REMINDERS_PER_NOTE, 128);
	if (!folderPath || !project || !orderedIds) {
		return corsResponse({ error: 'folderPath, project, and orderedIds required' }, 400);
	}

	// An unreadable expected order never matches the note; the failure response
	// reports why from the original request.
	const expectedOrder = parseStringArray(parsedBody.value.expectedOrder, MAX_REMINDERS_PER_NOTE, 128);
	return commitReminderCommand(env, operation, 'reorder', { ...parsedBody.value, project, orderedIds, expectedOrder },
		folderPath, parsedBody.value);
}
