import { expect, it } from 'vitest';
import { normalizeReadingSettings } from './settings';

it.each([true, false])('keeps Reading enabled: %s when its saved folder is invalid', enabled => {
	expect(normalizeReadingSettings({ enabled, folderPath: '.hidden', confirmed: true })).toEqual({ enabled, confirmed: true, folderPath: 'Reading' });
});

it('loads article images from the website unless saving them was chosen', () => {
	expect(normalizeReadingSettings({ folderPath: 'Reading' })).not.toHaveProperty('images');
	expect(normalizeReadingSettings({ folderPath: 'Reading', images: 'remote' })).not.toHaveProperty('images');
	expect(normalizeReadingSettings({ folderPath: 'Reading', images: 'save' })).toMatchObject({ images: 'save' });
});
