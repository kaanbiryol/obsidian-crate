import { Annotation, EditorState, Transaction } from '@codemirror/state';
import { invertedEffects, undo } from '@codemirror/commands';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { extractReminderId } from '../core/reminderIdentity';
import { createReminderDateChip, reminderLineDisplays, type ReminderDateDisplay } from './reminder-date-display';
import { DescriptionBreakWidget, DescriptionMarkerWidget } from './description-widgets';
import { datePhraseField, editDateChip, leavePhrase, openDateChip, reminderDateRanges, setDatePhrase } from './date-phrase-editing';

// Kept for `reminder-date-phrase.property.test.ts`, a guardrail test that imports these from here.
export { datePhraseField, leavePhrase, openDateChip } from './date-phrase-editing';

/** Puts the cursor back after taking the opening off the undo history, which is not a move by the user. */
const keepCursor = Annotation.define<true>();

/**
 * A saved date that opens its reminder for editing, or selects its text on a
 * reminder with no ID yet. A typed date not saved yet always selects its text.
 */
class DateChipWidget extends WidgetType {
	constructor(readonly label: string, readonly overdue: boolean, readonly typed: boolean, readonly length: number, readonly open: (reminderId: string) => void) { super(); }

	eq(other: DateChipWidget) {
		return other.label === this.label && other.overdue === this.overdue && other.typed === this.typed && other.length === this.length;
	}

	toDOM(view: EditorView) {
		return createReminderDateChip(this.label, this.overdue, element => {
			const position = view.posAtDOM(element), id = extractReminderId(view.state.doc.lineAt(position).text);
			if (id && !this.typed) this.open(id);
			else {
				// The chip keeps presses from focusing the editor, so typing would go nowhere.
				view.focus();
				view.dispatch({ selection: { anchor: position, head: position + this.length } });
			}
		});
	}

	// The chip handles its own presses, so the editor never places a cursor under it.
	ignoreEvent() { return true; }
}

/** The date a typed phrase will be saved as, after the line's text. */
class DateHintWidget extends WidgetType {
	constructor(readonly label: string) { super(); }

	eq(other: DateHintWidget) { return other.label === this.label; }

	toDOM() {
		return createSpan({ cls: 'crate-reminder-date-hint', text: this.label, attr: { 'aria-hidden': 'true' } });
	}
}

const phraseMark = Decoration.mark({ class: 'crate-reminder-date-phrase' });
// Styled, not replaced: the `!` reads as itself, so the cursor and deletes stay native.
const importantMark = Decoration.mark({ class: 'crate-reminder-important' });
const descriptionMarker = Decoration.replace({ widget: new DescriptionMarkerWidget() });
const SEPARATOR_LENGTH = ' //'.length;
const descriptionMark = Decoration.mark({ class: 'crate-reminder-description-phrase' });

/** What the decorations show, to redraw only when passing time changes a label. */
const displayKey = (displays: ReminderDateDisplay[]) => displays.map(display =>
	display.kind === 'chip' ? `${display.label}${display.overdue ? '!' : ''}` : display.kind === 'phrase' ? display.label : display.kind === 'error' ? display.message : '').join('\n');

const descriptionBreak = Decoration.replace({ widget: new DescriptionBreakWidget() });

/**
 * Shows saved reminder dates as chips that open their reminder, underlines typed
 * date phrases with the date they will be saved as, marks phrases that cannot
 * become a date and typed descriptions, in editors `isReminderEditor` accepts.
 * Labels follow the clock.
 */
export function createReminderDateChips(isReminderEditor: (state: EditorState) => boolean, openReminder: (reminderId: string) => void) {
	// Moving the cursor redraws the chips, so parsed lines are kept until the minute changes the labels.
	let cache = new Map<string, readonly ReminderDateDisplay[]>(), minute = 0;
	const displayFor = (text: string) => {
		const now = new Date(), current = Math.floor(now.getTime() / 60_000);
		if (current !== minute || cache.size > 2000) { cache = new Map(); minute = current; }
		if (!cache.has(text)) cache.set(text, reminderLineDisplays(text, now));
		return cache.get(text)!;
	};
	const decorate = (view: EditorView): { decorations: DecorationSet; chips: DecorationSet; key: string } => {
		if (!isReminderEditor(view.state)) return { decorations: Decoration.none, chips: Decoration.none, key: '' };
		const { doc } = view.state, displays = reminderDateRanges(view.state, view.visibleRanges, displayFor);
		const decorations = Decoration.set(displays.flatMap(display => {
			const { from, to } = display;
			if (display.kind === 'chip') {
				return [Decoration.replace({ widget: new DateChipWidget(display.label, display.overdue, Boolean(display.typed), to - from, openReminder) }).range(from, to)];
			}
			if (display.kind === 'description') {
				const { start, breaks } = display;
				return [
					descriptionMarker.range(from, start),
					...start < to ? [descriptionMark.range(start, to)] : [],
					...breaks.map(position => descriptionBreak.range(position, position + SEPARATOR_LENGTH)),
				];
			}
			if (display.kind === 'important') return [importantMark.range(from, to)];
			if (display.kind === 'error') {
				return [Decoration.mark({ class: 'crate-reminder-date-error', attributes: { title: display.message, 'aria-invalid': 'true' } }).range(from, to)];
			}
			return [
				phraseMark.range(from, to),
				// At the line's end, so typing never moves around it.
				Decoration.widget({ widget: new DateHintWidget(display.label), side: 1 }).range(doc.lineAt(from).to),
			];
		}), true);
		const chips = Decoration.set(displays.flatMap(display => {
			const { kind, from, to } = display;
			if (kind === 'description') {
				return [from, ...display.breaks].map((position, index) => Decoration.mark({}).range(position, index ? position + SEPARATOR_LENGTH : display.start));
			}
			return kind === 'chip' ? [Decoration.mark({}).range(from, to)] : [];
		}));
		return { decorations, chips, key: displayKey(displays) };
	};
	const plugin = ViewPlugin.define(view => {
		let { decorations, chips, key } = decorate(view);
		// "Today", "Tomorrow" and overdue change with the clock, not only with edits.
		const timer = window.setInterval(() => {
			const next = decorate(view);
			if (next.key === key) return;
			({ decorations, chips, key } = next);
			view.dispatch({});
		}, 60_000);
		return {
			get decorations() { return decorations; },
			get chips() { return chips; },
			update(update: ViewUpdate) {
				// Switching to source mode changes only the editor's state.
				const toggled = isReminderEditor(update.startState) !== isReminderEditor(update.state);
				if (toggled || update.docChanged || update.viewportChanged || update.selectionSet) ({ decorations, chips, key } = decorate(update.view));
			},
			destroy() { window.clearInterval(timer); },
		};
	}, { decorations: value => value.decorations });
	// Chips and description markers move and delete as one, like the text they stand for.
	return [
		plugin,
		EditorView.atomicRanges.of(view => view.plugin(plugin)?.chips ?? Decoration.none),
		EditorState.transactionFilter.of(transaction => isReminderEditor(transaction.startState)
			? editDateChip(transaction) ?? transaction : transaction),
		datePhraseField,
		// Undoing an opening or a save brings back the phrase as it was edited, and redo the reverse.
		invertedEffects.of(transaction => transaction.docChanged && transaction.effects.some(effect => effect.is(setDatePhrase))
			? [setDatePhrase.of(transaction.startState.field(datePhraseField, false) ?? null)] : []),
		EditorView.updateListener.of(update => {
			// Undo and redo set the phrase themselves; leaving or opening here would undo them again.
			if (update.transactions.some(transaction => transaction.isUserEvent('undo') || transaction.isUserEvent('redo'))) return;
			const phrase = update.state.field(datePhraseField, false), { doc } = update.state;
			// Deleting the line break below a reminder, as Backspace on the empty line after it does, brings the cursor next to its chip too.
			const joined = update.docChanged && update.state.doc.lines < update.startState.doc.lines
				&& update.transactions.some(transaction => transaction.isUserEvent('delete'));
			// Obsidian's line start and end keys, Home, End and Cmd+arrows, move the cursor without a user event.
			const keyed = (transaction: Transaction) => transaction.isUserEvent('select')
				|| (!transaction.annotation(Transaction.userEvent) && !transaction.annotation(keepCursor));
			const moved = update.selectionSet && update.view.hasFocus && isReminderEditor(update.state)
				&& (joined || (!update.docChanged && update.transactions.some(keyed)));
			// Leaving the editor saves the line under the cursor, which stays next to the date's chip when focus returns.
			const refocused = update.focusChanged && update.view.hasFocus && !update.docChanged && isReminderEditor(update.state);
			if (!phrase) {
				const open = moved ? openDateChip(update.state, update.startState.selection) : refocused ? openDateChip(update.state, null) : null;
				// A click can send more updates that change nothing; skip only if the text or cursor moved on.
				if (open) queueMicrotask(() => {
					const { state } = update.view;
					if (state.doc === update.state.doc && state.selection.eq(update.state.selection)) update.view.dispatch(open);
				});
				return;
			}
			const line = doc.lineAt(Math.min(phrase.from, doc.length)).number;
			if (update.view.hasFocus && update.state.selection.ranges.some(range => doc.lineAt(range.head).number === line)) return;
			const { changes, restored } = leavePhrase(update.state, phrase);
			// A view cannot dispatch during its own update; skip if the text moved on meanwhile.
			queueMicrotask(() => {
				const { view } = update;
				if (view.state.doc !== update.state.doc) return;
				let left: Transaction | null = null;
				// Unchanged with nothing since: undo takes the opening back off the history, which keeps it as it was.
				if (restored && phrase.clean) undo({ state: view.state, dispatch: transaction => { left = transaction; view.dispatch(transaction); } });
				if (left) {
					view.dispatch({ selection: update.state.selection.map((left as Transaction).changes), annotations: [keepCursor.of(true), Transaction.addToHistory.of(false)] });
				} else {
					// Its own undo step, which brings the phrase back; typing rules would treat a save as typing at the line's end.
					left = view.state.update({ changes, effects: setDatePhrase.of(null), filter: false, userEvent: 'input.date' });
					view.dispatch(left);
				}
				// Moving from one date's phrase straight next to another date's chip opens that one.
				const open = moved ? openDateChip(view.state, update.startState.selection.map(update.changes).map(left.changes)) : null;
				if (open) view.dispatch(open);
			});
		}),
	];
}
