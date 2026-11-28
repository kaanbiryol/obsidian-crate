import { loadReading, readingRequest, reloadReadingAfterWrites, type ReadingWrite } from './api';
import { connectReadingFromReminders } from './session/reminders-session';
import type { ReadingSession } from './session/session';
import type { ReadingCache } from './storage/storage';

/** The Reading network calls that refreshes and the outbox drain make, so tests can pass a fake. */
export interface ReadingClient {
	request<T>(path: string, session: ReadingSession | null, body?: string, signal?: AbortSignal): Promise<T>;
	loadLibrary(session: ReadingSession): Promise<ReadingCache>;
	reloadAfterWrites(session: ReadingSession, writes: ReadingWrite[]): Promise<ReadingCache>;
	/** Signs into Reading with the Reminders credential; see `connectReadingFromReminders`. */
	connect(): Promise<{ session: ReadingSession; day?: number } | null>;
}

export const readingClient: ReadingClient = {
	request: readingRequest,
	loadLibrary: loadReading,
	reloadAfterWrites: reloadReadingAfterWrites,
	connect: connectReadingFromReminders,
};
