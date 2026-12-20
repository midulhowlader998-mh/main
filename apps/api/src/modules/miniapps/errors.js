export class MiniAppError extends Error {
  constructor(code, message) { super(message); this.name = "MiniAppError"; this.code = code; }
}
