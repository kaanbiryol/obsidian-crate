import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const releasePath = 'src/cloudflare/server-release.json';
const schemaPath = 'src/cloudflare/schema.sql';
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
const commit = (root, ref) => git(root, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`);

const publishedReleases = (root, env) => env.CRATE_PUBLISHED_RELEASES !== undefined ? JSON.parse(env.CRATE_PUBLISHED_RELEASES)
  : JSON.parse(execFileSync('gh', ['release', 'list', '--limit', '1000', '--json', 'tagName,isDraft,isPrerelease'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
function isReleaseRun(env) {
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : {};
  return Boolean(env.RELEASE_TAG) || event.ref?.startsWith('refs/tags/');
}

/** Published stable releases, rather than development commits, define the revision baseline.
 * Pre-releases are beta builds: until the first stable release the pinned pre-launch baseline
 * stays the baseline, so the server is still revision and schema 1. */
export function revisionBase(root, env = process.env, explicit) {
  if (explicit) return commit(root, explicit);
  const releaseRun = isReleaseRun(env);
  const head = commit(root, 'HEAD');
  let baseline;
  try {
    const policy = JSON.parse(readFileSync(resolve(root, 'scripts/server-release-policy.json'), 'utf8'));
    if (!/^[a-f0-9]{40}$/.test(policy.baselineCommit)) throw new Error('Invalid server release baseline');
    baseline = commit(root, policy.baselineCommit);
    if (git(root, 'merge-base', head, baseline) !== baseline) throw new Error('Server release baseline is not an ancestor of HEAD');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const releases = publishedReleases(root, env);
  const published = new Set(releases.filter(release => !release.isDraft && !release.isPrerelease).map(release => release.tagName));
  const tags = git(root, 'tag', '--merged', 'HEAD', '--sort=-version:refname').split('\n').filter(tag => published.has(tag) && (!baseline || commit(root, tag) !== baseline && git(root, 'merge-base', baseline, commit(root, tag)) === baseline));
  const previous = tags.find(tag => /^\d+\.\d+\.\d+$/.test(tag) && (!releaseRun || commit(root, tag) !== head));
  if (previous) return commit(root, previous);
  if (baseline) return baseline;
  // Before the first release, freeze the earliest manifest as the development baseline.
  const introductions = git(root, 'log', '--reverse', '--format=%H', '--diff-filter=A', 'HEAD', '--', releasePath).split('\n').filter(Boolean);
  return introductions[0] ?? head;
}

/** The newest published beta after the stable baseline. Installed beta servers only accept a
 * higher revision, so a beta that changed server inputs needs the next revision too. */
export function betaBase(root, base, env = process.env) {
  base = commit(root, base);
  const head = commit(root, 'HEAD');
  const releaseRun = isReleaseRun(env);
  const betas = new Set(publishedReleases(root, env).filter(release => !release.isDraft && release.isPrerelease).map(release => release.tagName));
  const tag = git(root, 'tag', '--merged', 'HEAD', '--sort=-version:refname').split('\n').find(tag => {
    if (!betas.has(tag) || !/^\d+\.\d+\.\d+$/.test(tag)) return false;
    const tagged = commit(root, tag);
    return tagged !== base && git(root, 'merge-base', base, tagged) === base && (!releaseRun || tagged !== head);
  });
  return tag === undefined ? undefined : { tag, commit: commit(root, tag) };
}

export function checkBetaRevision(root, beta, inputs) {
  const current = manifest(readFileSync(resolve(root, releasePath)));
  const before = manifest(git(root, 'show', `${beta}:${releasePath}`));
  if (current.revision < before.revision) throw new Error('Server revision cannot decrease below a published beta.');
  const changedPaths = changedServerInputs(root, beta, inputs);
  if (changedPaths.length && current.revision <= before.revision) {
    throw new Error(`Server inputs changed since the published beta at revision ${before.revision}; set revision ${before.revision + 1} in ${releasePath} (and initialRevision in scripts/server-release-policy.json while it is pinned):\n${changedPaths.map(path => `  ${path}`).join('\n')}`);
  }
  return { revision: current.revision, changed: changedPaths };
}

function manifest(text) {
	const value = JSON.parse(text);
	if (!['revision', 'schemaVersion', 'minimumSchemaVersion'].every(key => Number.isSafeInteger(value[key]) && value[key] > 0)
		|| !Array.isArray(value.migrations)) throw new Error('Invalid server release manifest');
	for (const migration of value.migrations) {
		if (!/^[a-z0-9-]+\.sql$/.test(migration.file)) throw new Error('Invalid migration filename');
	}
	return value;
}

function packageInputs(text, lock) {
	const value = JSON.parse(text);
	if (lock) {
		delete value.name;
		delete value.version;
		if (value.packages?.['']) {
			delete value.packages[''].name;
			delete value.packages[''].version;
		}
		return value;
	}
	// Package versions and descriptive metadata do not change server artifacts.
	const { type, engines, dependencies, devDependencies, overrides, scripts } = value;
	return { type, engines, dependencies, devDependencies, overrides,
		scripts: Object.fromEntries(Object.entries(scripts ?? {}).filter(([name]) => /^(build|version)(:|$)/.test(name))) };
}

const trackedFiles = (root, base) => new Map(git(root, 'ls-tree', '-r', '-z', base).split('\0').filter(Boolean).map(line => {
	const [entry, path] = line.split('\t');
	return [path, entry.split(' ')[2]];
}));

/** Compares a working-tree file with its blob in a commit's tree. */
function changedSince(root, previousFiles) {
	const algorithm = git(root, 'rev-parse', '--show-object-format');
	return path => {
		let contents;
		try { contents = readFileSync(resolve(root, path)); }
		catch (error) { if (error.code === 'ENOENT') return previousFiles.has(path); throw error; }
		const hash = createHash(algorithm).update(`blob ${contents.length}\0`).update(contents).digest('hex');
		return hash !== previousFiles.get(path);
	};
}

function changedServerInputs(root, base, inputs, previousFiles = trackedFiles(root, base)) {
	const changedPaths = inputs.filter(changedSince(root, previousFiles));
	for (const path of ['package.json', 'package-lock.json']) {
		if (!previousFiles.has(path) || JSON.stringify(packageInputs(readFileSync(resolve(root, path)), path.endsWith('-lock.json')))
			!== JSON.stringify(packageInputs(git(root, 'show', `${base}:${path}`), path.endsWith('-lock.json')))) changedPaths.push(path);
	}
	return changedPaths;
}

export function checkServerRevision(root, base, inputs) {
	base = commit(root, base);
	const previousFiles = trackedFiles(root, base);
	const read = path => readFileSync(resolve(root, path));
	const current = manifest(read(releasePath));
	if (!previousFiles.has(releasePath)) return { baseline: base, revision: current.revision, bootstrap: true, changed: [] };
	const before = manifest(git(root, 'show', `${base}:${releasePath}`));
  // The pinned pre-launch commit is a source/schema baseline, not a published release.
  let initialRevision;
  try {
    const policy = JSON.parse(readFileSync(resolve(root, 'scripts/server-release-policy.json'), 'utf8'));
    if (policy.baselineCommit === base && policy.initialRevision !== undefined) {
      if (!Number.isSafeInteger(policy.initialRevision) || policy.initialRevision < 1) throw new Error('The initial public server revision must be a positive integer.');
      initialRevision = policy.initialRevision;
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (initialRevision !== undefined) {
    if (current.revision !== initialRevision) throw new Error(`The first public server release must use revision ${initialRevision}.`);
    before.revision = initialRevision - 1;
  }
	if (current.revision < before.revision) throw new Error('Server revision cannot decrease.');
	if (initialRevision === undefined && current.schemaVersion < before.schemaVersion) throw new Error('Database schema version cannot decrease.');
	const changed = changedSince(root, previousFiles);
	if (initialRevision === undefined && changed(schemaPath) && current.schemaVersion <= before.schemaVersion) {
		throw new Error('schema.sql changed without a schemaVersion increase and migration plan.');
	}
	// A release freezes the schema fixtures it shipped; a new schema version adds its own.
	for (const path of initialRevision === undefined ? previousFiles.keys() : []) {
		if (/^src\/cloudflare\/deployment\/__fixtures__\/schema-\d+(-rows)?\.sql$/.test(path) && existsSync(resolve(root, path)) && changed(path)) {
			throw new Error(`${path} is frozen by a published release; add a fixture for a new schema version instead.`);
		}
	}
	for (const migration of initialRevision === undefined ? before.migrations : []) {
		const sqlPath = `src/cloudflare/migrations/${migration.file}`;
		// Entries are permanent; only SQL entirely below the support floor may be deleted.
		const retired = migration.to <= current.minimumSchemaVersion && !existsSync(resolve(root, sqlPath));
		if (JSON.stringify(migration) !== JSON.stringify(current.migrations.find(step => step.id === migration.id)) || (!retired && changed(sqlPath))) {
			throw new Error(`Released migration ${migration.id} cannot be edited or removed.`);
		}
	}
	const changedPaths = changedServerInputs(root, base, inputs, previousFiles);
	if (changedPaths.length && current.revision <= before.revision) {
		throw new Error(`Server inputs changed without increasing revision in ${releasePath}:\n${changedPaths.map(path => `  ${path}`).join('\n')}`);
	}
	if (current.revision > before.revision + 1) throw new Error('Public server revision must advance by exactly one from the release baseline.');
	return { baseline: base, revision: current.revision, bootstrap: false, changed: changedPaths };
}

if (import.meta.main) {
	try {
		const args = process.argv.slice(2);
		if (args.length && (args.length !== 2 || args[0] !== '--base')) throw new Error('Usage: npm run check:server-revision -- --base <git-ref>');
		const root = resolve(import.meta.dirname, '..');
		const base = revisionBase(root, process.env, args[1]);
		const inputs = JSON.parse(readFileSync(resolve(root, '.generated/cloudflare/server-inputs.json'), 'utf8'));
		const result = checkServerRevision(root, base, inputs);
		console.log(`Server revision ${result.revision} verified against ${base.slice(0, 12)} (${result.bootstrap ? 'first release manifest' : `${result.changed.length} changed server inputs`}).`);
		const beta = args.length ? undefined : betaBase(root, base);
		if (beta) {
			const betaResult = checkBetaRevision(root, beta.commit, inputs);
			console.log(`Server revision ${betaResult.revision} verified against beta ${beta.tag} (${betaResult.changed.length} changed server inputs).`);
		}
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
