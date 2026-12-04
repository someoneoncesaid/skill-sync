export class SkillSyncError extends Error {
  constructor(code, message, { details = {}, cause, status } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "SkillSyncError";
    this.code = code;
    this.details = details;
    if (status !== undefined) this.status = status;
  }
}

export function fail(code, message, details) {
  throw new SkillSyncError(code, message, details === undefined ? undefined : { details });
}

export function isNotFound(error) {
  return error instanceof SkillSyncError && error.status === 404;
}
