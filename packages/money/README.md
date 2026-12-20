# @main/money

The single money implementation for the repo (QA W8 P2-9: previously 7
separate `money.*` files in billing, creator, earning, fees, freelance,
payments, wallet).

- Integer minor units only; floats never touch money; arithmetic is
  exact (BigInt) so splits/tax/fees always sum back to the gross amount.
- This package exposes predicates (`isPositiveMinor`, `isCurrencyCode`,
  `isBps`, …) and pure calculations (`computeTaxCore`,
  `computeSplitCore`, `feeSplitCore`, `splitAmountCore`, …). It does not
  know any module's error type.
- Each module keeps its `money.ts`/`money.js` as a thin adapter that
  maps a failed predicate / `MoneyCoreError` onto that module's own
  error code, bn/en messages and details — public behaviour unchanged.
- New money math goes here, never in a module. A new module that needs
  money adds an adapter, not a copy.
