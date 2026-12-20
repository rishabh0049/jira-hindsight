import { appError } from '../shared/result';
import type { AppError } from '../shared/result';
import type { JiraFailure } from './ports/jira';

/**
 * Maps an upstream Jira failure to a user-facing AppError. Messages never include upstream bodies
 * (they can contain ticket text). Permission-ish failures collapse to FORBIDDEN so we never reveal
 * whether a project/issue exists to someone who cannot browse it.
 */
export function jiraFailureToAppError(f: JiraFailure): AppError {
  switch (f.kind) {
    case 'RATE_LIMIT_QUOTA':
    case 'RATE_LIMIT_BURST':
      return appError('RATE_LIMITED', 'Jira is rate limiting requests. Please retry shortly.', {
        retryable: true,
        details: f.retryAfterSec === undefined ? {} : { retryAfterSec: f.retryAfterSec },
      });
    case 'TRANSIENT':
      return appError('UPSTREAM', 'Jira is temporarily unavailable. Please retry.', {
        retryable: true,
      });
    case 'PERMANENT_ITEM':
    case 'PROJECT_INACCESSIBLE':
      return appError('FORBIDDEN', 'You do not have access to this project or work item.');
    case 'CONTRACT':
      return appError('UPSTREAM', 'Unexpected response from Jira.', { retryable: false });
  }
}
