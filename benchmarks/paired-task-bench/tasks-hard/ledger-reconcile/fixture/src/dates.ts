// Dates are ISO calendar days, "YYYY-MM-DD". As strings of that exact shape they compare in
// calendar order with < and >, which the rest of the ledger relies on.
export type IsoDate = string;

const SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;

// isIsoDate: TEXT is a real calendar day in the YYYY-MM-DD shape ("2026-02-30" is not).
export const isIsoDate = (text: string): text is IsoDate => {
  const m = SHAPE.exec(text);
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return false;
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d <= days;
};
