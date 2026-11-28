import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const packageRoot = resolve(import.meta.dirname, '..');
const metadata = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
// Only the packager sets this marker. Source modules use repository assets;
// installed modules must use the shipped assets and never fall back to a checkout.
export const packaged = metadata.crateServerAssets === true;
export const runtimeRoot = packaged ? packageRoot : resolve(packageRoot, '../..');
const runtimePackage = packaged ? metadata : JSON.parse(await readFile(join(runtimeRoot, 'package.json'), 'utf8'));
/** The installed package's version, or the repository's for a source checkout. */
export const packageVersion = /** @type {string} */ (runtimePackage.version);
/** @type {string} */
export const runtimeVersion = runtimePackage.crateServerRuntime ?? runtimePackage.devDependencies.miniflare;
/** @param {string} name */
export const serverAssetPath = name => join(runtimeRoot, packaged ? 'assets' : 'src/cloudflare', name);
/** The self-hosted Worker bundle, which a package ships as `assets/worker.mjs`. */
export const workerPath = packaged ? serverAssetPath('worker.mjs') : join(runtimeRoot, '.generated/cloudflare/worker-self-hosted.mjs');
// Source runs shared TypeScript modules through Node type stripping; the package ships them
// transpiled. scripts/package-server.mjs bundles each source into its asset.
export const sharedModules = /** @type {const} */ ({
	upgradeRules: { source: 'src/cloudflare/deployment/database-upgrade-rules.ts', asset: 'database-upgrade-rules.mjs' },
	revocation: { source: 'src/cloudflare/worker/auth/revocation.ts', asset: 'credential-revocation.mjs' },
	coordinator: { source: 'src/cloudflare/worker/coordinator/coordinator.ts', asset: 'coordinator.mjs' },
	// The plugin's QR encoder: a repository dependency for source, bundled into the package.
	qrcode: { source: 'node_modules/qrcode-generator/dist/qrcode.mjs', asset: 'qrcode.mjs' },
});
/** @param {{ source: string, asset: string }} module */
const sharedModulePath = ({ source, asset }) => packaged ? serverAssetPath(asset) : join(runtimeRoot, source);
export const upgradeRulesPath = sharedModulePath(sharedModules.upgradeRules);
export const revocationPath = sharedModulePath(sharedModules.revocation);
export const coordinatorPath = sharedModulePath(sharedModules.coordinator);
export const qrcodeModule = sharedModulePath(sharedModules.qrcode);
