import { useCallback, useEffect, useRef, useState } from 'react';

/** How long typing must pause before values parsed from the text are shown. */
const TYPING_SETTLE_MS = 250;

/**
 * Holds a value parsed from typed text until typing pauses. Each keystroke of a
 * half-typed token ("#Pe", "tomorrow 1") would otherwise restyle and animate the
 * chips that show it. Changes made while not typing show at once.
 */
export function useSettledWhileTyping<T>(value: T, settleMs = TYPING_SETTLE_MS) {
	const [typing, setTyping] = useState(false);
	const [settled, setSettled] = useState(value);
	const timer = useRef<number | undefined>(undefined);

	if (!typing && settled !== value) setSettled(value);

	const markTyping = useCallback(() => {
		setTyping(true);
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setTyping(false), settleMs);
	}, [settleMs]);

	/** Show the latest value now, for a change that is not typing. */
	const settle = useCallback(() => {
		window.clearTimeout(timer.current);
		setTyping(false);
	}, []);

	useEffect(() => () => window.clearTimeout(timer.current), []);

	return { value: typing ? settled : value, markTyping, settle };
}
