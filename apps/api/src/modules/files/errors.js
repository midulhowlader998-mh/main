export class FilesError extends Error {
  constructor(code, message, extra = {}) {
    super(message); this.name = "FilesError"; this.code = code;
    Object.assign(this, extra); // e.g. { statusCode, fileId, details }
  }
}
export const fail = (code, message, extra) => { throw new FilesError(code, message, extra); };
