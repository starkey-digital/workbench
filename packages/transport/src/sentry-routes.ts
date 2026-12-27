import { SLOW_TIMEOUT_MS } from './fetch-timeout.ts';
import type { Req } from './http.ts';

/** Several requests to Sentry for each organization of each account. */
const OVERVIEW_TIMEOUT_MS = 120_000;

/** The Sentry page's commands, or `undefined` for any other. */
export function sentryRequest(name: string, a: Record<string, unknown>): Req | undefined {
	switch (name) {
		case 'sentry_accounts':
			return { method: 'GET', path: '/sentry/accounts' };
		case 'sentry_overview':
			return {
				method: 'GET',
				path: '/sentry/overview',
				query: {
					period: String(a.period),
					...(a.environment ? { environment: String(a.environment) } : {})
				},
				timeoutMs: OVERVIEW_TIMEOUT_MS
			};
		case 'sentry_issue':
			return {
				method: 'GET',
				path: '/sentry/issue',
				query: a as Record<string, string>,
				timeoutMs: SLOW_TIMEOUT_MS
			};
		case 'sentry_set_status':
			return { method: 'PUT', path: '/sentry/status', body: a, timeoutMs: SLOW_TIMEOUT_MS };
		case 'sentry_fix_prompt':
			return { method: 'POST', path: '/sentry/fix-prompt', body: a, timeoutMs: SLOW_TIMEOUT_MS };
		case 'link_sentry_project':
			return { method: 'PUT', path: '/projects/sentry-link', body: a };
		default:
			return undefined;
	}
}
