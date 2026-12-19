import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, type Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { hiddenDescriptionRanges, updatedDescriptionRanges } from './reminder-hidden-ranges';
import { createReminderMarkerHiding } from './reminder-marker-hiding';

// Lines that make, break, close and detach description blocks, mixed with ordinary text.
const line = fc.constantFrom(
	'- [ ] Buy milk <!-- crate-id:a -->', '- [ ] Call Sam', '- [x] Done', 'Plain text', '', '  - [ ] Nested <!-- crate-id:b -->',
	'<!-- crate-desc:Oat milk -->', '<!-- crate-desc:First line', 'middle line', 'last line -->', '<!-- crate-desc:v1:a%2Db -->',
	'<!-- crate-desc:v1:open', '<!-- other comment -->', 'stray -->', 'Plain <!-- crate-id:c -->',
);
const insert = fc.constantFrom('x', '\n', ' -->', '-->', '<!--', '<!-- crate-desc:', '\n<!-- crate-desc:New -->', '- [ ] ', 'middle\n', '');
const edit = fc.record({ at: fc.nat(), length: fc.nat({ max: 40 }), text: insert, cursor: fc.nat() });

const ranges = (doc: Text) => hiddenDescriptionRanges(doc);

/** What the description field draws, as comparable rows. */
function drawn(state: EditorState): string[] {
	const rows: string[] = [];
	for (const source of state.facet(EditorView.decorations)) {
		if (typeof source === 'function') continue;
		source.between(0, state.doc.length, (from, to, value) => {
			const spec = value.spec as { class?: string; block?: boolean; widget?: { description?: string } };
			rows.push(`${from}-${to}:${spec.class ?? ''}:${spec.block ? 'block' : ''}:${spec.widget?.description ?? ''}`);
		});
	}
	return rows;
}

describe('description blocks after an edit', () => {
	it('match a full rescan of the note', () => {
		fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 30 }), fc.array(edit, { minLength: 1, maxLength: 12 }), (lines, edits) => {
			let state = EditorState.create({ doc: lines.join('\n') });
			let current = ranges(state.doc);
			for (const { at, length, text } of edits) {
				const from = at % (state.doc.length + 1), to = Math.min(state.doc.length, from + length);
				const transaction = state.update({ changes: { from, to, insert: text } });
				current = updatedDescriptionRanges(current, transaction.changes, state.doc, transaction.newDoc).ranges;
				state = transaction.state;
				expect(current).toEqual(ranges(state.doc));
			}
		}), { numRuns: 3000 });
	});

	it('reopen a block when the ID marker that closed it is deleted, and close it again when it comes back', () => {
		const marker = ' <!-- crate-id:a -->';
		let state = EditorState.create({ doc: ['- [ ] Call Sam', '<!-- crate-desc:First line', 'middle line', `- [ ] Buy milk${marker}`, '', 'stray -->'].join('\n') });
		let current = ranges(state.doc);
		const at = state.doc.toString().indexOf(marker), counts: number[] = [];
		for (const changes of [{ from: at, to: at + marker.length }, { from: at, insert: marker }]) {
			const transaction = state.update({ changes });
			current = updatedDescriptionRanges(current, transaction.changes, state.doc, transaction.newDoc).ranges;
			state = transaction.state;
			expect(current).toEqual(ranges(state.doc));
			counts.push(current.length);
		}
		// Without the ID marker the block runs on to `stray -->`.
		expect(counts[0]).toBe(1);
	});

	it('match a full rescan after edits in several places at once', () => {
		fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 30 }), fc.array(fc.array(edit, { minLength: 2, maxLength: 4 }), { minLength: 1, maxLength: 6 }), (lines, steps) => {
			let state = EditorState.create({ doc: lines.join('\n') });
			let current = ranges(state.doc);
			for (const edits of steps) {
				// As multiple cursors type: separate changes, in document order, applied at once.
				const changes: { from: number; to: number; insert: string }[] = [];
				for (const at of [...new Set(edits.map(({ at }) => at % (state.doc.length + 1)))].sort((a, b) => a - b)) {
					const { length, text } = edits.find(edit => edit.at % (state.doc.length + 1) === at)!;
					const from = Math.max(at, changes.at(-1)?.to ?? 0);
					changes.push({ from, to: Math.min(state.doc.length, from + length), insert: text });
				}
				const transaction = state.update({ changes });
				current = updatedDescriptionRanges(current, transaction.changes, state.doc, transaction.newDoc).ranges;
				state = transaction.state;
				expect(current).toEqual(ranges(state.doc));
			}
		}), { numRuns: 2000 });
	});

	it('are drawn as a fresh editor draws them, through edits and cursor moves', () => {
		const extensions = createReminderMarkerHiding(() => true, () => false);
		fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 20 }), fc.array(edit, { minLength: 1, maxLength: 10 }), (lines, edits) => {
			let state = EditorState.create({ doc: lines.join('\n'), extensions });
			for (const { at, length, text, cursor } of edits) {
				const from = at % (state.doc.length + 1), to = Math.min(state.doc.length, from + length);
				// Transaction filters may move the change; the cursor goes where the edit put it, then somewhere else.
				state = state.update({ changes: { from, to, insert: text } }).state;
				expect(drawn(state)).toEqual(drawn(EditorState.create({ doc: state.doc, selection: state.selection, extensions })));
				state = state.update({ selection: EditorSelection.cursor(cursor % (state.doc.length + 1)) }).state;
				expect(drawn(state)).toEqual(drawn(EditorState.create({ doc: state.doc, selection: state.selection, extensions })));
			}
		}), { numRuns: 1500 });
	});
});
