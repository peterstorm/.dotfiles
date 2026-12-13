The checkout code is in `src/` (`money.ts`, `cart.ts`, `promotions.ts`, `checkout.ts`). Read it before changing it. Two tickets:

**SHOP-112 (bug).** Totals are sometimes off by a cent, and finance saw `19.990000000000002` in an export. Money must be computed in whole cents (integers) end to end; `formatMoney` must print exactly two decimals. Percentage discounts round half away from zero to the cent *per line*, as finance specifies (a 15% discount on 3.33 is 0.50, on 0.10 is 0.02, on 0.30 is 0.05).

**SHOP-118 (feature).** Add a `buy-x-get-y` promotion: `{ kind: 'buy-x-get-y', sku, buy, free }`. For every complete group of `buy + free` units of that SKU in the cart, `free` units are free (the units are identical, so the free ones are the same price). It shows on the receipt as its own discount line labelled `Buy {buy} get {free} free: {sku}` with the negative amount, like the existing promotions. A promotion that gives nothing adds no line.

Constraints: keep the existing exports and their behaviour apart from the fixes; promotions apply in the order they are listed, each to the line prices **before** any discount (they do not compound); a cart total never goes below zero. The existing tests are in `src/checkout.test.ts`. Run them with `bun test`.
