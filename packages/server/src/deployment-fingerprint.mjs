import { createHash } from 'node:crypto';

/** @param {string | Uint8Array} value */
const sha256 = value => createHash('sha256').update(value).digest('hex');

/** Identifies a Worker build: its bundle, fresh schema and release manifest. The plugin
 * embeds the fingerprints of both of its bundles (scripts/vite/cloudflare-artifacts-vite-plugin.mjs)
 * and the local server binds its own, so a connected plugin can tell whether a server runs
 * the build it bundles. The server package ships this module, so it imports only Node.
 * @param {{ worker: string | Uint8Array, schema: string | Uint8Array, release: unknown }} build */
export function deploymentFingerprint({ worker, schema, release }) {
	return sha256(JSON.stringify({ workerBundleSha256: sha256(worker), d1SchemaSha256: sha256(schema), serverRelease: release }));
}
