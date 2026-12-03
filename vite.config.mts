import { readBuiltIdentity } from "./scripts/development-build.mjs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { resolve } from "node:path";
import { builtinModules } from "node:module";
import { testVaultDeployPlugin } from "./scripts/vite/test-vault-vite-plugin.mjs";
import { cloudflareArtifactsPlugin } from "./scripts/vite/cloudflare-artifacts-vite-plugin.mjs";
import { readingExtractionVitePlugin } from "./scripts/reading-extraction-build.mjs";

const root = import.meta.dirname;

/** Reads the Worker build identity only when Vite builds, so tools that just load
 * this config (knip) work before the Worker has been built. */
const developmentBuildDefine = () => ({
	name: "crate-development-build",
	config: () => ({ define: { __CRATE_DEVELOPMENT_BUILD__: JSON.stringify(readBuiltIdentity(root).development ?? null) } }),
});

export default defineConfig(({ mode }) => ({
	plugins: [
		developmentBuildDefine(),
		readingExtractionVitePlugin(),
		cloudflareArtifactsPlugin({ rootDir: root }),
		react(),
		...(mode === "development" ? [testVaultDeployPlugin({ rootDir: root })] : []),
	],
	define: {
		"process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV || "production"),
		__CRATE_CLOUDFLARE_OAUTH_CLIENT_ID__: JSON.stringify(
			process.env.CRATE_CLOUDFLARE_OAUTH_CLIENT_ID || "9c474af284e49ff0201106f3b42cca05",
		),
	},
	build: {
		minify: true,
		lib: {
			entry: resolve(root, "src/main.ts"),
			fileName: "main",
			formats: ["cjs"],
		},
		rollupOptions: {
			external: [
				"obsidian",
				"electron",
				"@codemirror/autocomplete",
				"@codemirror/collab",
				"@codemirror/commands",
				"@codemirror/language",
				"@codemirror/lint",
				"@codemirror/search",
				"@codemirror/state",
				"@codemirror/view",
				"@lezer/common",
				"@lezer/highlight",
				"@lezer/lr",
				"better-sqlite3",
				...builtinModules,
				...builtinModules.map((m) => `node:${m}`),
			],
			output: {
				comments: {
					legal: true,
				},
				globals: {
					obsidian: "obsidian",
				},
				entryFileNames: "main.js",
				assetFileNames: (assetInfo) => {
					if (assetInfo.name === "index.css" || assetInfo.name === "main.css") {
						return "styles.css";
					}
					return assetInfo.name ?? "asset";
				},
				codeSplitting: false,
				// Obsidian loads main.js as CommonJS, so `await import('electron')` must become require().
				dynamicImportInCjs: false,
			},
		},
		sourcemap: false,
		emptyOutDir: true,
		outDir: "dist",
	},
	resolve: {
		tsconfigPaths: true,
	},
}));
