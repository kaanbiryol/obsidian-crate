import { readingImageFormat } from '@/reading/core/article-images';
import { corsHeaders } from '../http/cors';
import { ReadingError } from './common';
import { fetchImage, WORKER_IMAGE_LIMITS } from './extraction/images';
import type { ReadingPolicy } from '@/protocol/reading-policy';
import type { Env } from '../types';

const MAX_URL_LENGTH = 2048;

/** A web image an article links to, fetched for the web app's offline copy: websites rarely
 * allow the app to read their images, and the device never contacts them. Only supported
 * raster formats are returned, typed by their bytes, so the response cannot run as a page. */
export async function readRemoteReadingImage(env: Env, current: Pick<ReadingPolicy, 'enabled'>, url: URL): Promise<Response> {
	if (!current.enabled) throw new ReadingError('Allow article fetching in Reading settings to save web images.', 403, 'reading_fetching_off');
	const source = url.searchParams.get('url') ?? '';
	let target: URL;
	try { target = new URL(source); } catch { throw new ReadingError('Choose a web image.', 400); }
	if (source.length > MAX_URL_LENGTH || target.protocol !== 'https:' || target.username || target.password) throw new ReadingError('Choose a web image.', 400);
	const fetchPublic = env.READING_FETCH ? (request: Request) => env.READING_FETCH!.fetch(request) : fetch;
	const bytes = await fetchImage(target.href, WORKER_IMAGE_LIMITS.bytes, AbortSignal.timeout(15_000), fetchPublic, env.CRATE_PUBLIC_ORIGIN).catch(() => null);
	if (!bytes) throw new ReadingError('Image is unavailable.', 502, 'image_unavailable');
	const format = readingImageFormat(bytes);
	if (!format) throw new ReadingError('This is not a supported image.', 415, 'image_unsupported');
	return new Response(bytes.slice().buffer, { headers: {
		'Content-Type': format.type, 'Content-Length': String(bytes.byteLength), 'X-Content-Type-Options': 'nosniff',
		'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, no-store', ...corsHeaders(),
	} });
}
