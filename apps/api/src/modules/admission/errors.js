export class AdmissionError extends Error {
  constructor(code, message, details = undefined) {
    super(message ?? code);
    this.name = "AdmissionError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, details) => { throw new AdmissionError(code, message, details); };
