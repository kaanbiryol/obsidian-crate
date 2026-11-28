import { hashReadingTerm } from '../../encryption/reading-search';
import { highlightTerms, MAX_QUERY_WORDS, normalizedTag, readingTerms, searchWords, wordTerm } from './search-terms';
import { readingUrlIdentity } from './model';

/** The hashed terms a device stores with a note's card. */
export async function hashedReadingTerms(key: CryptoKey, item: Parameters<typeof readingTerms>[0]): Promise<string[]> {
	return [...new Set(await Promise.all(readingTerms(item).map(term => hashReadingTerm(key, term))))];
}

/** The hashed terms a highlight search matches a note by; empty without highlights. */
export async function hashedHighlightTerms(key: CryptoKey, item: Parameters<typeof highlightTerms>[0]): Promise<string[]> {
	return [...new Set(await Promise.all(highlightTerms(item).map(term => hashReadingTerm(key, term))))];
}

/** A tag's hashed term, as `hashedReadingTerms` stores it. */
export const hashedTagTerm = (key: CryptoKey, tag: string) => hashReadingTerm(key, `t:${normalizedTag(tag)}`);

/** The hashed terms a query sends: a word of 3 or more letters matches by its first 3, a
 * shorter one exactly, so the device rechecks the titles it decrypts. The server starts from
 * whichever term has the fewest notes. */
export async function hashedQueryTerms(key: CryptoKey, query: { q?: string; tag?: string; url?: string }): Promise<string[]> {
	const words = searchWords(query.q ?? '', MAX_QUERY_WORDS).sort((a, b) => [...b].length - [...a].length);
	const terms = [...query.url ? [`u:${readingUrlIdentity(query.url)}`] : [], ...query.tag ? [`t:${normalizedTag(query.tag)}`] : [], ...words.map(wordTerm)];
	return [...new Set(await Promise.all(terms.map(term => hashReadingTerm(key, term))))];
}
