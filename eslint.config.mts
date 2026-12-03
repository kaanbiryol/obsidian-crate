import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { defineConfig, globalIgnores } from "eslint/config";
import workerImportBoundary from './scripts/worker-import-boundary.mjs';
import tabIndentation from './scripts/tab-indentation.mjs';

const crate = { rules: { 'worker-import-boundary': workerImportBoundary, 'tab-indentation': tabIndentation } };

const pluginAdapterImports = {
	regex: '^(?:@/ui/plugin|(?:\\.\\./)+(?:ui/)?plugin|(?:@/|(?:\\.\\./)+)reminders/ui/plugin)(?:/|$)',
	message: 'Obsidian adapters belong to the plugin host; use portable components from ui/shared.',
};
// Plugin-only modules the PWA cannot run: plugin wiring, plugin UI and the Reading adapters.
const pluginHostImports = {
	regex: '^(?:@/|(?:\\.\\./)+)(?:plugin|ui/(?:settings|activity|cloudflare|sync-status|obsidian-icon)|reading/ui/plugin)(?:/|$)',
	message: 'This module belongs to the Obsidian plugin host; the PWA uses shared modules instead.',
};

export default defineConfig(
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: [
						'eslint.config.mts',
						'manifest.json',
						'postcss.config.js',
						'vite.config.mts',
						'vitest.cloudflare.config.ts',
						'vitest.cloudflare-bundle.config.ts',
						'vitest.config.ts',
					]
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: ['.json']
			},
		},
	},
	{
		// Worker runtime tests outside worker/ and the deletion Worker type-check with the Worker project.
		files: ['src/cloudflare/**/*.integration.ts', 'src/cloudflare/server-reset/server-delete-worker.js'],
		ignores: ['src/cloudflare/worker/**'],
		languageOptions: {
			parserOptions: { projectService: false, project: './src/cloudflare/worker/tsconfig.json' },
		},
	},
	...obsidianmd.configs.recommended,
	{
		files: ['**/*.{ts,tsx,js,mjs,mts}'],
		plugins: { 'react-hooks': reactHooks },
		rules: {
			'react-hooks/rules-of-hooks': 'error',
			'react-hooks/exhaustive-deps': 'error',
		},
	},
	{
		files: ['scripts/**/*.mjs', 'tests/**/*.mjs', 'packages/server/{src,test}/**/*.mjs', 'vite.visual.config.mts', 'playwright.config.ts', 'vite.config.mts', 'vitest.cloudflare.config.ts', 'vitest.cloudflare-bundle.config.ts', 'vitest.config.ts'],
		extends: [tseslint.configs.disableTypeChecked],
		languageOptions: {
			globals: {
				...globals.node,
			},
			parserOptions: {
				projectService: false,
			},
		},
		// These obsidianmd rules need type information, which these files do not load.
		rules: {
			'obsidianmd/no-await-chainable': 'off',
			'obsidianmd/no-misused-promises': 'off',
		},
	},
	{
		files: ['eslint.config.mts'],
		rules: {
			'@typescript-eslint/no-unsafe-argument': 'off',
		},
	},
	{
		files: ['**/*.{ts,tsx,mts}'],
		plugins: { obsidianmd },
		rules: {
			'no-undef': 'off',
			'obsidianmd/ui/sentence-case': [2, { ignoreWords: [
				'Cloudflare',
				'Crate',
				'D1',
				'Durable',
				'GitHub',
				'HTTPS',
				'Obsidian',
				'OAuth',
				'Objects',
				'QR',
				'R2',
				'UTC',
				'Worker',
			] }],
		},
	},
	{
		files: [
			'src/cloudflare/callback-page.test.ts',
			'src/cloudflare/worker/pwa/index.test.ts',
		],
		rules: {
			'obsidianmd/no-nodejs-modules': 'off',
		},
	},
	{
		files: [
			'scripts/**/*.{js,mjs}',
			'tests/**/*.mjs',
			'packages/server/{src,test}/**/*.mjs',
			'site/**/*.js',
			'src/cloudflare/worker/**/*.{ts,tsx}',
			'src/pwa/**/*.{ts,tsx}',
			'src/test/**/*.{ts,tsx}',
			'src/**/*.test.{ts,tsx}',
			'tests/**/*.{ts,tsx,mts}',
			'vite.visual.config.mts',
			'playwright.config.ts',
			'vite.config.mts',
			'vitest.cloudflare.config.ts',
			'vitest.cloudflare-bundle.config.ts',
			'vitest.config.ts',
		],
		rules: {
			'no-restricted-globals': 'off',
			'no-unsanitized/method': 'off',
			'obsidianmd/hardcoded-config-path': 'off',
			'obsidianmd/no-global-this': 'off',
				'obsidianmd/no-nodejs-modules': 'off',
				'obsidianmd/no-plugin-as-component': 'off',
				'obsidianmd/no-unsupported-api': 'off',
				'obsidianmd/no-view-references-in-plugin': 'off',
			'obsidianmd/platform': 'off',
			'obsidianmd/prefer-active-doc': 'off',
			'obsidianmd/prefer-create-el': 'off',
			'obsidianmd/prefer-file-manager-trash-file': 'off',
			'obsidianmd/prefer-instanceof': 'off',
			'obsidianmd/prefer-window-timers': 'off',
			'obsidianmd/rule-custom-message': 'off',
			'obsidianmd/settings-tab/no-deprecated-display': 'off',
			'obsidianmd/settings-tab/no-manual-html-headings': 'off',
			'obsidianmd/settings-tab/no-problematic-settings-headings': 'off',
			'obsidianmd/settings-tab/prefer-setting-definitions': 'off',
			'obsidianmd/settings-tab/prefer-update-over-display': 'off',
			'obsidianmd/settings-tab/require-display': 'off',
			'obsidianmd/ui/sentence-case': 'off',
		},
	},
	{
		files: [
			'src/pwa/**/*.{ts,tsx}',
			'src/cloudflare/worker/setup-client.js',
		],
		rules: {
			'no-restricted-globals': 'off',
			'@typescript-eslint/no-restricted-imports': ['error', {
				paths: [{
					name: '@/reminders/ui/plugin/PluginRemindersAppShell',
					message: 'The PWA owns its application shell; share panels, cards, and view-model logic instead.',
				}, {
					name: '@base-ui/react/button',
					message: 'Use ui/shared/Button or PwaButton so PWA actions share control behavior and styling.',
				}, {
					name: 'obsidian',
					message: 'The PWA runs outside Obsidian; use browser APIs and shared modules.',
				}],
				patterns: [pluginAdapterImports, pluginHostImports],
			}],
			'obsidianmd/platform': 'off',
			'@typescript-eslint/no-deprecated': 'off',
			'@typescript-eslint/no-misused-promises': 'off',
			'obsidianmd/no-misused-promises': 'off',
		},
	},
	{
		files: ['src/ui/shared/**/*.{ts,tsx}', 'src/reminders/ui/{shared,reminder-editor,views,format}/**/*.{ts,tsx}', 'src/reading/ui/**/*.{ts,tsx}'],
		ignores: ['src/reading/ui/plugin/**'],
		rules: {
			'@typescript-eslint/no-restricted-imports': ['error', {
				paths: [{ name: 'obsidian', message: 'Shared UI must work in both the plugin and PWA; keep Obsidian APIs in ui/plugin.' }],
				patterns: [pluginAdapterImports],
			}],
			// The PWA has no activeDocument or Node.instanceOf; those are Obsidian globals.
			'obsidianmd/prefer-active-doc': 'off',
			'obsidianmd/prefer-instanceof': 'off',
		},
	},
	{
		// Bundled dependencies such as Defuddle already ship lookbehind regex literals, so the
		// plugin needs lookbehind support (iOS 16.4 or later) regardless of Crate's own patterns.
		files: ['src/reminders/core/**/*.ts'],
		rules: { 'obsidianmd/regex-lookbehind': 'off' },
	},
	{
		// Indent with tabs, as .editorconfig sets.
		files: ['src/**/*.{ts,tsx}'],
		plugins: { crate },
		rules: {
			'crate/tab-indentation': 'error',
		},
	},
	{
		files: ['src/cloudflare/worker/**/*.{ts,tsx}'],
		ignores: ['**/*.test.ts', '**/*.integration.ts', '**/*-test-harness.ts'],
		plugins: { crate },
		rules: {
			'crate/worker-import-boundary': 'error',
		},
	},
	{
		// This shared capture deadline also runs in workerd, which has no window.
		files: ['src/reading/extraction/youtube-transcript.ts'],
		rules: { 'obsidianmd/prefer-window-timers': 'off' },
	},
	{
		// Shared by the plugin, PWA and Worker.
		files: [
			'src/reminders/core/**/*.{ts,tsx}',
			'src/reading/{core,extraction}/**/*.{ts,tsx}',
			'src/{protocol,encryption,platform}/**/*.{ts,tsx}',
		],
		rules: {
			'@typescript-eslint/no-restricted-imports': ['error', {
				paths: [{
					name: 'obsidian',
					message: 'Shared domain modules must stay platform-neutral so the plugin, PWA and Worker can use them.',
				}],
			}],
		},
	},
	{
		// Shared and inert document adapters cannot use Obsidian's element helpers.
		files: ['src/reading/ui/reader-highlights.ts', 'src/reading/extraction/**/*.ts'],
		rules: {
			'obsidianmd/prefer-create-el': 'off',
		},
	},
	{
		// The standalone visual fixture loads the selected host stylesheet explicitly.
		files: ['tests/visual/gallery/main.tsx', 'tests/editor-contract/fixture.tsx'],
		rules: { 'obsidianmd/no-forbidden-elements': 'off' },
	},
	{
		// Remote deletions and replaced vault contents must remain recoverable even when
		// the user's host preference is permanent deletion. Vault.trash(file, false) forces .trash.
		files: ['src/sync/local/local-delete.ts', 'src/sync/local/vault-replacement.ts'],
		rules: { 'obsidianmd/prefer-file-manager-trash-file': 'off' },
	},
	{
		// Sync timers and the Reading list's release, refresh and image cleanup timers also run in Node-based unit tests.
		files: ['src/sync/**/*.{ts,tsx}', 'src/reading/data/library.ts', 'src/reading/data/refresh-batch.ts', 'src/reading/data/image-cleanup.ts'],
		rules: {
			'obsidianmd/prefer-window-timers': 'off',
		},
	},
	{
		// Sync stays feature-neutral and host-agnostic; features plug in through callbacks the plugin wires.
		// No earlier no-restricted-imports block covers src/sync, so none is replaced here.
		files: ['src/sync/**/*.{ts,tsx}'],
		ignores: ['**/*.test.ts', '**/*.integration.ts', '**/*-test-harness.ts'],
		rules: {
			'@typescript-eslint/no-restricted-imports': ['error', {
				patterns: [{
					regex: '^(?:@/|(?:\\.\\./)+)(?:reminders|reading|plugin)(?:/|$)',
					message: 'Sync must not import feature or plugin code; inject it from src/plugin instead.',
				}],
			}],
		},
	},
	{
		// Crate's settings tab is a dynamic workflow with section-specific cleanup
		// and OAuth/device actions that are not representable as static controls.
		files: ['src/ui/settings/settings-tab.ts'],
		rules: {
			'obsidianmd/settings-tab/prefer-setting-definitions': 'off',
		},
	},
	globalIgnores([
		"node_modules",
		"node_modules/**",
		"dist",
		"dist/**",
		".generated",
		".generated/**",
		"site/assets/*.generated.js",
		"site/shortcuts/help/**",
		// Starlight is a separate project, validated by npm run check:docs.
		"docs-site/**",
		"site/docs/**",
		"test-vault",
		"test-vault/**",
		// Agent worktrees are full repository copies with their own node_modules.
		".claude/**",
		"test-results/**",
		"playwright-report/**",
		"coverage/**",
		"esbuild.config.mjs",
		"eslint.config.js",
		"deploy.yml",
		"version-bump.mjs",
		"versions.json",
		"main.js",
	]),
);
