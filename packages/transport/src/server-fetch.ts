import { DEFAULT_TIMEOUT_MS, withTimeout } from './fetch-timeout.ts';

/** A Workbench server's address; read on every call, so a new token applies at once. */
export interface ServerEndpoint {
	baseUrl: string;
	token?: string | null;
}

/** A failed request: the server's `{ error }` message, and its HTTP status. */
export type ServerError = Error & { status: number };

/**
 * One JSON request to the server, under `withTimeout`. Answers `null` for a
 * 204; throws a {@link ServerError} for any other non-2xx.
 */
export async function serverJson<T>(
	server: ServerEndpoint,
	method: string,
	path: string,
	body?: unknown,
	timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<T | null> {
	const { baseUrl, token } = server;
	return withTimeout(`${method} ${path.split('?')[0]}`, timeoutMs, async (signal) => {
		const resp = await fetch(`${baseUrl}${path}`, {
			method,
			headers: {
				...(token ? { authorization: `Bearer ${token}` } : {}),
				...(body ? { 'content-type': 'application/json' } : {})
			},
			body: body ? JSON.stringify(body) : undefined,
			signal
		});
		if (!resp.ok) {
			const err = await resp
				.json()
				.then((j: { error?: string }) => j)
				.catch(() => undefined);
			throw Object.assign(new Error(err?.error || `${resp.status} ${resp.statusText}`), {
				status: resp.status
			});
		}
		return resp.status === 204 ? null : ((await resp.json()) as T);
	});
}
