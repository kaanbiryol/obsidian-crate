import { EditorSelection, EditorState, StateEffect, StateField, Transaction, type ChangeSpec, type TransactionSpec } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { normalizeReminderScheduleLine } from '../core/normalizeReminderSchedule';
import { editableDatePhrase, reminderLineDisplays, type ReminderDateDisplay } from './reminder-date-display';
import { endMarker } from './reminder-hidden-ranges';

/**
 * Schedules on visible lines, relative to the document. A saved date always
 * shows as a chip; a cursor next to it or deleting into it turns it into a
 * phrase to edit until the cursor leaves its line. A typed
 * phrase shows with the date it will save as while the line's title is being
 * written, and as a chip once the cursor moves on, including to a description
 * typed after it. Invalid phrases and typed descriptions show on every line.
 */
export function reminderDateRanges(
	state: EditorState,
	visible: readonly { from: number; to: number }[],
	displayFor: (text: string) => readonly ReminderDateDisplay[] = text => reminderLineDisplays(text),
): ReminderDateDisplay[] {
	const { doc } = state;
	const touches = (from: number, to: number) => state.selection.ranges.some(range => range.from <= to && range.to >= from);
	// A past date's only phrase is its stored text, which would read as a chip again; while open it shows as text.
	const open = state.field(datePhraseField, false);
	const found: ReminderDateDisplay[] = [];
	let last = 0;
	for (const { from, to } of visible) {
		// Adjacent visible ranges can share a line.
		for (let number = Math.max(doc.lineAt(from).number, last + 1); number <= doc.lineAt(to).number; number++) {
			last = number;
			const line = doc.line(number), displays = displayFor(line.text);
			const description = displays.find(display => display.kind === 'description');
			const title = touches(line.from, line.from + (description?.from ?? line.length));
			for (const display of displays) {
				const at = {
					from: line.from + display.from,
					to: line.from + display.to,
					...display.kind === 'description' ? { start: line.from + display.start, breaks: display.breaks.map(position => line.from + position) } : {},
				};
				if (display.kind === 'chip' && open && at.from === open.from && at.to === open.to) continue;
				found.push(display.kind === 'phrase' && !title ? { ...display, ...at, kind: 'chip', typed: true } : { ...display, ...at });
			}
		}
	}
	return found;
}

/**
 * Backspace at the end of a saved date's chip, or forward delete at its start,
 * turns the date into a phrase to edit, such as `tomorrow 12:00`, which saving
 * turns back into the date. A date no phrase reproduces is deleted whole.
 */
export function editDateChip(transaction: Transaction, now = new Date()): TransactionSpec | null {
	const backward = transaction.isUserEvent('delete.backward'), forward = transaction.isUserEvent('delete.forward');
	if (!transaction.docChanged || !(backward || forward)) return null;
	let only: { from: number; to: number } | null = null, count = 0;
	transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => { count++; only = inserted.length ? null : { from, to }; });
	const change = count === 1 ? only as { from: number; to: number } | null : null;
	if (!change) return null;
	const line = transaction.startState.doc.lineAt(change.from);
	if (change.to > line.to) return null;
	const chip = reminderLineDisplays(line.text, now).find(display => display.kind === 'chip');
	if (chip?.kind !== 'chip') return null;
	const from = line.from + chip.from, to = line.from + chip.to;
	// Already open as its phrase: deletes edit the text.
	const open = transaction.startState.field(datePhraseField, false);
	if (open && open.from === from && open.to === to) return null;
	if (!(backward ? change.to === to && change.from >= from : change.from === from && change.to <= to)) return null;
	const editable = editableDatePhrase(line.text, now), userEvent = transaction.annotation(Transaction.userEvent);
	if (editable) return showPhrase(from, to, line.text.slice(chip.from, chip.to), editable.phrase, backward, userEvent);
	return { changes: { from, to }, selection: { anchor: from }, ...userEvent ? { userEvent } : {} };
}

/** A saved date shown as a phrase while its line is edited, to restore or save when the cursor leaves. */
export interface DatePhrase {
	from: number;
	to: number;
	phrase: string;
	stored: string;
	/** No change undo records has followed the opening, so undoing it takes back exactly the opening. */
	clean: boolean;
}

export const setDatePhrase = StateEffect.define<DatePhrase | null>({
	map: (value, mapping) => value && { ...value, from: mapping.mapPos(value.from, -1), to: mapping.mapPos(value.to, 1) },
});

export const datePhraseField = StateField.define<DatePhrase | null>({
	create: () => null,
	update(value, transaction) {
		for (const effect of transaction.effects) if (effect.is(setDatePhrase)) return effect.value;
		// Typing at either end of the phrase extends it.
		return value && transaction.docChanged ? {
			...value,
			from: transaction.changes.mapPos(value.from, -1),
			to: transaction.changes.mapPos(value.to, 1),
			clean: value.clean && transaction.annotation(Transaction.addToHistory) === false,
		} : value;
	},
});

/** Replaces a saved date with its phrase and remembers it; the cursor goes to the phrase's start or end. */
function showPhrase(from: number, to: number, stored: string, phrase: string, atEnd: boolean, userEvent?: string): TransactionSpec {
	return {
		changes: { from, to, insert: phrase },
		selection: { anchor: atEnd ? from + phrase.length : from },
		effects: setDatePhrase.of({ from, to: from + phrase.length, phrase, stored, clean: true }),
		// Its own undo step: a change undo never saw would lose the stored date's place in the history, so undoing
		// an earlier save would leave the date behind. Leaving the line unchanged takes the step back off.
		annotations: isolateHistory.of('full'),
		...userEvent ? { userEvent } : {},
	};
}

/**
 * A cursor the user moved next to a saved date's chip, by click or key, turns
 * the date into a phrase to edit. Called with the settled selection, after
 * other filters moved it, and the one before the move, or null when the editor regains focus with the cursor
 * already there. Arriving from after the chip keeps the cursor at the
 * phrase's end; arriving at its start from before keeps it at the start.
 * Selections leave chips alone, and a date no phrase reproduces stays a chip.
 */
export function openDateChip(state: EditorState, previous: EditorSelection | null, now = new Date()): TransactionSpec | null {
	const after = state.selection;
	if (after.ranges.length !== 1 || !after.main.empty) return null;
	const head = after.main.head, start = previous?.main.head ?? head, line = state.doc.lineAt(head);
	const editable = editableDatePhrase(line.text, now);
	if (!editable) return null;
	const from = line.from + editable.from, to = line.from + editable.to;
	// The line's end, past the hidden ID that follows the date, shows right after the chip too.
	const atEnd = (position: number) => position === to || (position === line.to && endMarker(line)?.from === to);
	if ((head !== from && !atEnd(head)) || (previous?.ranges.length === 1 && previous.main.empty && start === head)) return null;
	return showPhrase(from, to, line.text.slice(editable.from, editable.to), editable.phrase, atEnd(head) || atEnd(start));
}

/**
 * What leaving a date phrase's line writes: the stored date back when the phrase
 * is unchanged, so the note is as it was, or the line saved with the edited
 * phrase, which the scan would otherwise save later.
 */
export function leavePhrase(state: EditorState, { from, to, phrase, stored }: DatePhrase): { changes: ChangeSpec[]; restored: boolean } {
	const { doc } = state;
	if (from > to || to > doc.length) return { changes: [], restored: false };
	if (doc.sliceString(from, to) === phrase) return { changes: [{ from, to, insert: stored }], restored: true };
	const line = doc.lineAt(from);
	let saved: string;
	try { saved = normalizeReminderScheduleLine(line.text); } catch { return { changes: [], restored: false }; }
	if (saved === line.text) return { changes: [], restored: false };
	// Only the span that differs, so the line's hidden markers stay as they are.
	let start = 0, end = 0;
	while (start < line.text.length && start < saved.length && line.text[start] === saved[start]) start++;
	while (end < line.text.length - start && end < saved.length - start && line.text[line.text.length - 1 - end] === saved[saved.length - 1 - end]) end++;
	return { changes: [{ from: line.from + start, to: line.to - end, insert: saved.slice(start, saved.length - end) }], restored: false };
}
