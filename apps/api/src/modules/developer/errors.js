export class DeveloperError extends Error {
  constructor(code, message) { super(message); this.name = "DeveloperError"; this.code = code; }
}
