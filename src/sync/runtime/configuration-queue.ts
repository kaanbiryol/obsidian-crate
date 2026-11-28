import { createAbortError } from '../abort';

/** Transition authority stays with the runtime across stopping and initialization. */
export interface RuntimeConfigurationTransition {
	verify: () => void;
	stop: () => void;
	waitForIdle: () => Promise<void>;
	initialize: (resumeEncryptionReset?: boolean) => Promise<void>;
}

interface ConfigurationQueueDependencies {
	/** The runtime's initialization revision; initialize() and destroy() advance it. */
	getRevision: () => number;
	destroy: () => void;
	/** Must advance the revision synchronously, before it first yields. */
	initialize: (options: { skipStartupSync: true; resumeEncryptionReset: boolean }) => Promise<void>;
	/** Settles once engines stopped so far have drained their work. */
	stoppingWork: () => Promise<void>;
}

/** Runs configuration changes one at a time, each fenced to the initialization revision
 * that accepted it. */
export class ConfigurationQueue {
	private chain: Promise<void> = Promise.resolve();

	constructor(private readonly dependencies: ConfigurationQueueDependencies) {}

	run(operation: (transition: RuntimeConfigurationTransition) => Promise<void>, signal?: AbortSignal): Promise<void> {
		// Every queued operation belongs to the runtime that accepted it, even
		// when its caller has no signal or shutdown happens before dispatch.
		const transition = this.transition(signal);
		const task = this.chain.then(() => {
			transition.verify();
			return operation(transition);
		});
		this.chain = task.catch(() => {});
		return task;
	}

	assertActive(revision: number, signal?: AbortSignal): void {
		signal?.throwIfAborted();
		if (this.dependencies.getRevision() !== revision) throw createAbortError('Sync configuration changed during reset');
	}

	private transition(signal?: AbortSignal): RuntimeConfigurationTransition {
		const d = this.dependencies;
		let revision = d.getRevision();
		const verify = () => this.assertActive(revision, signal);
		return {
			verify,
			stop: () => { d.destroy(); revision = d.getRevision(); },
			waitForIdle: () => d.stoppingWork(),
			initialize: async (resumeEncryptionReset = false) => {
				verify();
				const initializing = d.initialize({ skipStartupSync: true, resumeEncryptionReset });
				// initialize establishes its generation synchronously before yielding.
				// Capture that authority here; workflows never predict its revision.
				revision = d.getRevision();
				await initializing;
				verify();
			},
		};
	}
}
