/** Runs `operation` between two calls of `verify`, which throws once the engine or API
 * client the caller captured is no longer current. The second check rejects a result
 * that settled after the runtime replaced its connection. */
export async function guarded<T>(verify: () => void, operation: () => Promise<T>): Promise<T> {
	verify();
	const result = await operation();
	verify();
	return result;
}
