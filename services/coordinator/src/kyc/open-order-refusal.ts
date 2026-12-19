const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function afterThisMinute(deadlineSecs: bigint): string {
  const d = new Date((Number(deadlineSecs / 60n) + 1) * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

export function openOrderRefusalSentence(latestConfirmDeadlineSecs: bigint): string {
  return (
    'Nothing was deleted. You have an open order, and a payment for it may be under way. ' +
    `Ask again after ${afterThisMinute(latestConfirmDeadlineSecs)}, because this does not happen by itself. ` +
    'If you open another order before then, it can take longer. ' +
    'After the deletion your orders stay, with any payout account you gave for them. ' +
    'If an identity check was refused, that fact stays too.'
  );
}
