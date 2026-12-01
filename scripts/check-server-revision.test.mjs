import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { betaBase, checkBetaRevision, checkServerRevision, revisionBase } from './check-server-revision.mjs';
import { collectServerInputs } from './server-build-inputs.mjs';

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'crate-server-revision-'));
	roots.push(root);
	const write = (path, value) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), typeof value === 'string' ? value : JSON.stringify(value));
	};
	const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
	git('init', '-b', 'main');
	git('config', 'user.name', 'Test');
	git('config', 'user.email', 'test@example.invalid');
	const commit = () => { git('add', '.'); git('-c', 'commit.gpgsign=false', 'commit', '-m', 'chore: fixture'); return git('rev-parse', 'HEAD'); };
	const release = (overrides = {}) => write('src/cloudflare/server-release.json', { revision: 1, schemaVersion: 1, minimumSchemaVersion: 1, migrations: [], ...overrides });
	release();
	write('src/cloudflare/schema.sql', 'CREATE TABLE example(id TEXT);');
	write('src/shared.ts', 'export const value = 1;');
	write('package.json', { name: 'crate', version: '0.1.0' });
	write('package-lock.json', { name: 'crate', version: '0.1.0', packages: { '': { name: 'crate', version: '0.1.0' } } });
	const base = commit();
	const inputs = ['src/shared.ts', 'src/cloudflare/server-release.json', 'src/cloudflare/schema.sql'];
	const check = () => checkServerRevision(root, base, inputs);
	const ci = (name, event, extra = {}) => {
		write('.event.json', event);
		return revisionBase(root, { CRATE_PUBLISHED_RELEASES: JSON.stringify(git('tag').split('\n').filter(Boolean).map(tagName => ({ tagName, isDraft: false }))), GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: join(root, '.event.json'), ...extra });
	};
	return { root, write, git, commit, release, base, inputs, check, ci };
}

test('requires a revision for reachable shared code, including untracked additions', () => {
	const h = fixture();
	h.write('src/shared.ts', 'export const value = 2;');
	assert.throws(h.check, /without increasing revision/);
	h.release({ revision: 2 });
	assert.ok(h.check().changed.includes('src/shared.ts'));
	h.commit();
	h.write('src/new.ts', 'export const enabled = true;');
	assert.throws(() => checkServerRevision(h.root, 'HEAD', [...h.inputs, 'src/new.ts']), /src\/new.ts/);
});

test('allows unrelated plugin, test, docs and package version changes', () => {
	const h = fixture();
	h.write('src/plugin/example.ts', 'export const version = 2;');
	h.write('src/shared.test.ts', 'test');
	h.write('docs/example.md', 'documentation');
	h.write('package.json', { name: 'crate', version: '0.2.0' });
	h.write('package-lock.json', { name: 'crate', version: '0.2.0', packages: { '': { name: 'crate', version: '0.2.0' } } });
	assert.deepEqual(h.check().changed, []);
});

test('catches dependency and build configuration changes even outside the source graph', () => {
	const h = fixture();
	h.write('package-lock.json', { packages: { 'node_modules/example': { version: '2.0.0' } } });
	assert.throws(h.check, /package-lock.json/);
	h.write('package.json', { scripts: { 'build:worker': 'node replacement.mjs' } });
	assert.throws(h.check, /package.json/);
});

test('rejects downgraded revisions and schema edits without a new schema version', () => {
	const h = fixture();
	h.release({ revision: 3 });
	const base = h.commit();
	h.release({ revision: 2 });
	assert.throws(() => checkServerRevision(h.root, base, h.inputs), /cannot decrease/);
	h.write('src/cloudflare/schema.sql', 'CREATE TABLE example(id TEXT, title TEXT);');
	assert.throws(h.check, /schemaVersion increase/);
});

test('never permits editing or deleting an already released migration', () => {
	const h = fixture();
	const migrations = [{ id: 'example', file: 'example.sql', from: 1, to: 2, checksum: 'a'.repeat(64) }];
	h.write('src/cloudflare/migrations/example.sql', 'ALTER TABLE example ADD title TEXT;');
	h.release({ revision: 2, schemaVersion: 2, migrations });
	const base = h.commit();
	h.release({ revision: 3, schemaVersion: 2, migrations });
	h.write('src/cloudflare/migrations/example.sql', 'ALTER TABLE example ADD name TEXT;');
	assert.throws(() => checkServerRevision(h.root, base, h.inputs), /cannot be edited or removed/);
	h.release({ revision: 3, schemaVersion: 2 });
	assert.throws(() => checkServerRevision(h.root, base, h.inputs), /cannot be edited or removed/);
});

test('lets a raised support floor delete retired migration SQL but never its manifest entry', () => {
	const h = fixture();
	const migrations = [{ id: 'example', file: 'example.sql', from: 1, to: 2, checksum: 'a'.repeat(64) }];
	h.write('src/cloudflare/migrations/example.sql', 'ALTER TABLE example ADD title TEXT;');
	h.release({ revision: 2, schemaVersion: 2, migrations });
	const base = h.commit();
	rmSync(join(h.root, 'src/cloudflare/migrations/example.sql'));
	h.release({ revision: 3, schemaVersion: 2, migrations });
	assert.throws(() => checkServerRevision(h.root, base, h.inputs), /cannot be edited or removed/);
	h.release({ revision: 3, schemaVersion: 2, minimumSchemaVersion: 2, migrations });
	assert.equal(checkServerRevision(h.root, base, h.inputs).revision, 3);
	h.write('src/cloudflare/migrations/example.sql', 'ALTER TABLE example ADD name TEXT;');
	assert.throws(() => checkServerRevision(h.root, base, h.inputs), /cannot be edited or removed/);
	rmSync(join(h.root, 'src/cloudflare/migrations/example.sql'));
	h.release({ revision: 3, schemaVersion: 2, minimumSchemaVersion: 2 });
	assert.throws(() => checkServerRevision(h.root, base, h.inputs), /cannot be edited or removed/);
});

test('recognizes the initial manifest without silently accepting a missing Git baseline', () => {
	const h = fixture();
	h.git('rm', 'src/cloudflare/server-release.json');
	const base = h.commit();
	h.release();
	assert.equal(checkServerRevision(h.root, base, h.inputs).bootstrap, true);
	assert.throws(() => revisionBase(h.root, { CRATE_PUBLISHED_RELEASES: '[]' }, 'missing-ref'));
	assert.equal(revisionBase(h.root, { CRATE_PUBLISHED_RELEASES: '[]' }), h.base);
});

test('checks an entire multi-commit PR and push, including when the last commit changes only docs', () => {
	const h = fixture();
	h.write('src/shared.ts', 'export const value = 2;');
	h.commit();
	h.write('docs/readme.md', 'docs');
	h.commit();
	assert.equal(h.ci('pull_request', { pull_request: { base: { sha: h.base } } }), h.base);
	assert.equal(h.ci('push', { ref: 'refs/heads/main', before: h.base }), h.base);
	assert.throws(() => checkServerRevision(h.root, h.ci('pull_request', { pull_request: { base: { sha: h.base } } }), h.inputs), /without increasing revision/);
});

test('uses the default branch for a first branch push and previous release for tags and manual releases', () => {
	const h = fixture();
	h.git('tag', '0.1.0');
	h.git('update-ref', 'refs/remotes/origin/main', h.base);
	h.write('src/shared.ts', 'export const value = 2;');
	h.commit();
	h.write('docs/readme.md', 'docs');
	h.commit();
	assert.equal(h.ci('push', { ref: 'refs/heads/feature', before: '0'.repeat(40), repository: { default_branch: 'main' } }), h.base);
	assert.equal(h.ci('push', { ref: 'refs/tags/0.2.0' }), h.base);
	assert.equal(h.ci('workflow_dispatch', {}, { RELEASE_TAG: '0.2.0' }), h.base);
	assert.equal(h.ci('unknown', {}), h.base);
});

test('collects transitive deployment/build imports plus runtime graph and raw Sass files', async () => {
	const h = fixture();
	h.write('src/cloudflare/deployment/provisioner.ts', 'import "../../shared.ts";');
	h.write('src/cloudflare/deployment/update-recovery.ts', 'export const recovery = true;');
	h.write('src/cloudflare/server-reset/delete.ts', 'export const deletion = true;');
	h.write('scripts/build-worker.mjs', 'import "./helper.mjs";');
	h.write('scripts/helper.mjs', 'export const config = true;');
	h.write('scripts/vite/cloudflare-artifacts-vite-plugin.mjs', 'export const artifacts = true;');
	const inputs = await collectServerInputs(h.root, [{ inputs: { 'src/pwa/main.tsx': {}, 'src/reminders/shared.ts': {}, 'node_modules/dependency/index.js': {}, '<define:assets>': {} } }], new Set([join(h.root, 'src/styles/shared.scss')]));
	for (const file of ['src/shared.ts', 'scripts/helper.mjs', 'src/pwa/main.tsx', 'src/reminders/shared.ts', 'src/styles/shared.scss']) assert.ok(inputs.includes(file), file);
	assert.ok(!inputs.some(path => path.startsWith('node_modules/') || path.startsWith('<')));
});

test('keeps one public revision across development commits and rejects skipped release numbers', () => {
  const h = fixture();
  h.git('tag', '0.1.0');
  h.release({ revision: 2 });
  h.write('src/shared.ts', 'first development change');
  h.commit();
  h.write('src/shared.ts', 'tenth development change');
  h.commit();
  const baseline = h.ci('push', { ref: 'refs/heads/main', before: h.git('rev-parse', 'HEAD^') });
  assert.equal(baseline, h.base);
  assert.doesNotThrow(() => checkServerRevision(h.root, baseline, h.inputs));
  h.release({ revision: 3 });
  assert.throws(() => checkServerRevision(h.root, baseline, h.inputs), /exactly one/);
});

test('ignores draft release tags when selecting the published baseline', () => {
  const h = fixture();
  h.git('tag', '0.1.0');
  h.release({ revision: 2 }); h.commit(); h.git('tag', '0.2.0');
  assert.equal(revisionBase(h.root, { CRATE_PUBLISHED_RELEASES: JSON.stringify([
    { tagName: '0.1.0', isDraft: false }, { tagName: '0.2.0', isDraft: true },
  ]) }), h.base);
});


test('ignores pre-release tags, so beta releases leave the pre-launch baseline in place', () => {
  const h = fixture();
  h.git('tag', '0.1.0');
  h.release({ revision: 2 }); h.commit(); h.git('tag', '0.2.0');
  assert.equal(revisionBase(h.root, { CRATE_PUBLISHED_RELEASES: JSON.stringify([
    { tagName: '0.1.0', isDraft: false }, { tagName: '0.2.0', isDraft: false, isPrerelease: true },
  ]) }), h.base);
});

test('requires the next revision when server inputs change after a published beta', () => {
  const h = fixture();
  h.release({ revision: 2 }); const beta = h.commit(); h.git('tag', '0.2.0');
  h.git('tag', '0.1.9', h.base);
  const releases = JSON.stringify([{ tagName: '0.1.9', isDraft: false, isPrerelease: true }, { tagName: '0.2.0', isDraft: false, isPrerelease: true }, { tagName: '0.3.0', isDraft: true, isPrerelease: true }]);
  assert.deepEqual(betaBase(h.root, h.base, { CRATE_PUBLISHED_RELEASES: releases }), { tag: '0.2.0', commit: beta });
  assert.deepEqual(checkBetaRevision(h.root, beta, h.inputs).changed, []);
  h.write('src/shared.ts', 'export const value = 2;');
  assert.throws(() => checkBetaRevision(h.root, beta, h.inputs), /published beta at revision 2; set revision 3/);
  h.write('package-lock.json', { packages: { 'node_modules/example': { version: '2.0.0' } } });
  h.release({ revision: 3 });
  assert.deepEqual(checkBetaRevision(h.root, beta, h.inputs).changed, ['src/shared.ts', 'src/cloudflare/server-release.json', 'package-lock.json']);
  h.release({ revision: 1 });
  assert.throws(() => checkBetaRevision(h.root, beta, h.inputs), /cannot decrease below a published beta/);
});

test('ignores betas at or before the stable baseline, unpublished betas and the tag being released', () => {
  const h = fixture();
  h.git('tag', '0.1.0');
  const releases = tags => JSON.stringify(tags.map(([tagName, isPrerelease]) => ({ tagName, isDraft: false, isPrerelease })));
  assert.equal(betaBase(h.root, h.base, { CRATE_PUBLISHED_RELEASES: releases([['0.1.0', true]]) }), undefined);
  h.release({ revision: 2 }); h.commit(); h.git('tag', '0.2.0');
  assert.equal(betaBase(h.root, h.base, { CRATE_PUBLISHED_RELEASES: releases([]) }), undefined);
  assert.equal(betaBase(h.root, h.base, { CRATE_PUBLISHED_RELEASES: releases([['0.2.0', true]]), RELEASE_TAG: '0.2.0' }), undefined);
  assert.equal(betaBase(h.root, h.base, { CRATE_PUBLISHED_RELEASES: releases([['0.2.0', true]]) }).tag, '0.2.0');
});

test('refuses edits to a schema fixture a published release froze', () => {
  const h = fixture();
  h.write('src/cloudflare/deployment/__fixtures__/schema-1.sql', 'CREATE TABLE example(id TEXT);');
  const base = h.commit();
  h.write('src/cloudflare/deployment/__fixtures__/schema-1.sql', 'CREATE TABLE example(id TEXT, name TEXT);');
  assert.throws(() => checkServerRevision(h.root, base, h.inputs), /schema-1\.sql is frozen/);
  h.write('src/cloudflare/deployment/__fixtures__/schema-1.sql', 'CREATE TABLE example(id TEXT);');
  h.write('src/cloudflare/deployment/__fixtures__/schema-2.sql', 'CREATE TABLE example(id TEXT, name TEXT);');
  assert.doesNotThrow(() => checkServerRevision(h.root, base, h.inputs));
});

test('pins an explicit post-reset baseline until a new release is published', () => {
  const h = fixture();
  h.git('tag', '0.1.0');
  h.release({ revision: 2 });
  const baseline = h.commit();
  h.write('scripts/server-release-policy.json', { baselineCommit: baseline });
  h.release({ revision: 3 });
  h.commit();
  assert.equal(h.ci('push', {}), baseline);
  h.git('tag', '0.2.0');
  assert.equal(h.ci('push', {}), h.git('rev-parse', 'HEAD'));
  h.write('scripts/server-release-policy.json', { baselineCommit: 'missing' });
  assert.throws(() => h.ci('push', {}), /Invalid server release baseline/);
});


test('starts an explicit pre-launch reset at one and enforces increments after publication', () => {
  const h = fixture();
  h.release({ revision: 3 });
  const baseline = h.commit();
  h.write('scripts/server-release-policy.json', { baselineCommit: baseline, initialRevision: 1 });
  h.release({ revision: 1 });
  h.write('src/shared.ts', 'new launch implementation');
  assert.doesNotThrow(() => checkServerRevision(h.root, baseline, h.inputs));
  h.release({ revision: 2 });
  assert.throws(() => checkServerRevision(h.root, baseline, h.inputs), /first public server release/);
  h.release({ revision: 1 });
  const published = h.commit();
  h.write('src/shared.ts', 'next release implementation');
  assert.throws(() => checkServerRevision(h.root, published, h.inputs), /without increasing revision/);
  h.release({ revision: 2 });
  assert.doesNotThrow(() => checkServerRevision(h.root, published, h.inputs));
});


test('reserves deployed pre-launch revisions before the first public candidate', () => {
  const h = fixture();
  const baseline = h.git('rev-parse', 'HEAD');
  h.write('scripts/server-release-policy.json', { baselineCommit: baseline, initialRevision: 2 });
  h.write('src/shared.ts', 'next implementation');
  h.release({ revision: 1 });
  assert.throws(() => checkServerRevision(h.root, baseline, h.inputs), /must use revision 2/);
  h.release({ revision: 2 });
  assert.doesNotThrow(() => checkServerRevision(h.root, baseline, h.inputs));
  h.release({ revision: 3 });
  assert.throws(() => checkServerRevision(h.root, baseline, h.inputs), /must use revision 2/);
  h.release({ revision: 2 });
  const published = h.commit();
  h.write('src/shared.ts', 'subsequent implementation');
  assert.throws(() => checkServerRevision(h.root, published, h.inputs), /without increasing revision/);
  h.release({ revision: 3 });
  assert.doesNotThrow(() => checkServerRevision(h.root, published, h.inputs));
});


test('retires development migration history only at the explicit unpublished baseline', () => {
  const h = fixture();
  const step = { id: 'development-step', from: 1, to: 2, file: 'development-step.sql', checksum: 'a'.repeat(64) };
  h.release({ revision: 8, schemaVersion: 2, migrations: [step] });
  h.write('src/cloudflare/migrations/development-step.sql', 'CREATE TABLE development(id TEXT);');
  const baseline = h.commit();
  h.git('tag', '0.5.0');
  h.write('scripts/server-release-policy.json', { baselineCommit: baseline, initialRevision: 8 });
  h.release({ revision: 8, schemaVersion: 2, minimumSchemaVersion: 2 });
  assert.equal(h.ci('push', {}), baseline);
  assert.doesNotThrow(() => checkServerRevision(h.root, baseline, h.inputs));
  const published = h.commit();
  h.write('src/cloudflare/schema.sql', 'CREATE TABLE changed(id TEXT);');
  h.release({ revision: 9, schemaVersion: 2, minimumSchemaVersion: 2 });
  assert.throws(() => checkServerRevision(h.root, published, h.inputs), /schemaVersion increase/);
});
