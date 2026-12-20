export class BooksError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "BooksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
