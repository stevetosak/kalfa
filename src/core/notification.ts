/**
 * Whether the harness began this turn because a background task of the session
 * reported, and not because someone gave a prompt. The form is Claude Code's.
 */
export const isNotification = (prompt: string): boolean => prompt.trimStart().startsWith('<task-notification>');
