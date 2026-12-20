export class ShopError extends Error {
  constructor(code, message) { super(message); this.name = "ShopError"; this.code = code; }
}
export const fail = (code, message) => { throw new ShopError(code, message); };
