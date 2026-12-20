export class PortfolioError extends Error {
  constructor(code, message) { super(message); this.name = "PortfolioError"; this.code = code; }
}
export const fail = (code, message) => { throw new PortfolioError(code, message); };
