import type { SentryBoard } from '@workbench/control-plane-ui/sentry';

type Read = Pick<SentryBoard, 'fetchedAt' | 'error' | 'failures' | 'problemCount' | 'unresolved'>;

/** Home's line for Sentry. What couldn't be read is said: "nothing got worse" alone would mislead. */
export function sentrySummary(sentry: Read): string {
	if (!sentry.fetchedAt) return sentry.error ? "Couldn't read Sentry" : 'Reading…';
	const { problemCount, unresolved, failures, error } = sentry;
	return [
		problemCount > 0 ? `${problemCount} got worse` : 'Nothing got worse',
		`${unresolved.length} unresolved`,
		...(error || failures.length > 0 ? ["some couldn't be read"] : [])
	].join(' · ');
}
