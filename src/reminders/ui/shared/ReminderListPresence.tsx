import type { ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';

/**
 * Rows keep their space during exits; their height animation closes the gap.
 * `presenceAffectsLayout` would hand every row a new presence context on each
 * list render, re-rendering every card; rows that move already re-render on index.
 */
export function ReminderListPresence({ children }: { children: ReactNode }) {
	return (
		<div className="reminder-list-presence" style={{ display: 'flow-root' }}>
			<AnimatePresence initial={false} presenceAffectsLayout={false}>
				{children}
			</AnimatePresence>
		</div>
	);
}
