// A settled debt keeps a paid historical row on its original shift. Only
// the payment row belongs in cash totals, as in AnalyticsApp.countsInRollup.
export function withRollup<T extends { shift_id: string; paid_shift_id: string | null; is_paid: boolean }>(row: T) {
  return {
    ...row,
    counts_in_rollup: row.is_paid !== false && (!row.paid_shift_id || row.paid_shift_id === row.shift_id),
  }
}
