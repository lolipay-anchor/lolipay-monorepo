import { providerLostDispute } from '../reputation/dispute-outcome';
import { formatDeadline } from '../sep24/interactive-page';

export interface DecidedChain {
  status: string;
  disputeAtSecs: number | null;
  postSettleDeadline: number | null;
  slashDeadline: number | null;
}

export interface DecidedInput {
  caseNo: string;
  flow: string;
  arm: 'pre' | 'post';
  released: boolean;
  verdictAtSecs: number;
  nowSecs: number;
  settledStatus: string | null;
  chain: DecidedChain | null;
  signer: 'user' | 'lp' | 'resolver' | null;
}

export const PROVIDER_STAKE_SENTENCE =
  'If it is decided for them, up to the trade amount in total may be taken from your stake and paid to the user, so keep your bank records for this order.';

type Reader = 'user' | 'lp';

function holderOf(flow: string, settledStatus: string | null): Reader | null {
  if (settledStatus !== 'RELEASED' && settledStatus !== 'REFUNDED') return null;
  const userHolds = flow === 'TOP_UP' ? settledStatus === 'RELEASED' : settledStatus === 'REFUNDED';
  return userHolds ? 'user' : 'lp';
}

function movedSentence(flow: string, released: boolean, reader: Reader): string {
  const recipient: Reader = flow === 'TOP_UP' ? (released ? 'user' : 'lp') : released ? 'lp' : 'user';
  const to = recipient === reader ? 'your wallet' : recipient === 'user' ? 'the user' : 'the provider';
  return released
    ? `The escrow released the USDC to ${to}, minus any fees.`
    : `The escrow returned the USDC to ${to} in full.`;
}

const OLD_DISAGREE =
  'If you disagree, open the order at app.lolipay.app with the same wallet. While it shows a dispute deadline, you can open one more dispute.';
const ANOTHER_OPEN = 'Another dispute is already open on this order. It is decided separately.';

export function decidedMessage(i: DecidedInput, reader: Reader): { title: string; body: string } {
  const userWon = providerLostDispute(i.flow, i.released ? 'released' : 'refunded');
  const winner: 'user' | 'lp' = userWon ? 'user' : 'lp';
  const title =
    reader === winner
      ? 'Dispute decided for you'
      : reader === 'user'
        ? 'Dispute decided for the provider'
        : 'Dispute decided for the user';
  const head = `Case ${i.caseNo}: the dispute was decided for ${
    reader === winner ? 'you' : reader === 'user' ? 'the provider' : 'the user'
  }.`;

  const chainDisputed = i.chain?.status === 'DISPUTED';
  const anotherOpen =
    chainDisputed && i.chain!.disputeAtSecs !== null && i.chain!.disputeAtSecs > i.verdictAtSecs;
  const addLine = anotherOpen ? ` ${ANOTHER_OPEN}` : '';

  if (i.arm === 'pre') {
    const moved = movedSentence(i.flow, i.released, reader);
    let disagree = '';
    if (reader === 'user' && winner === 'lp' && !anotherOpen) {
      disagree =
        !chainDisputed && i.chain?.postSettleDeadline && i.chain.postSettleDeadline * 1000 <= i.nowSecs * 1000
          ? ` The time to open a dispute on this order ended on ${formatDeadline(i.chain.postSettleDeadline)}, so nobody can open another one.`
          : !chainDisputed && i.chain?.postSettleDeadline
          ? ` If you disagree, you can open one more dispute until ${formatDeadline(i.chain.postSettleDeadline)}. Open the order at app.lolipay.app with the same wallet.`
          : ` ${OLD_DISAGREE}`;
    }
    const pd = i.chain?.postSettleDeadline ?? null;
    const lpHolds = holderOf(i.flow, i.settledStatus) === 'lp';
    const providerTail =
      reader === 'lp' && lpHolds && !chainDisputed && pd && pd * 1000 > i.nowSecs * 1000
        ? ` The user may still open a dispute on this order until ${formatDeadline(pd)}. ${PROVIDER_STAKE_SENTENCE}`
        : '';
    return { title, body: `${head} ${moved}${disagree}${providerTail}${addLine}` };
  }

  const holder = holderOf(i.flow, i.settledStatus);
  const slashOver =
    i.chain?.slashDeadline != null && i.chain.slashDeadline > 0 && i.chain.slashDeadline * 1000 < i.nowSecs * 1000;
  let core: string;
  if (holder === null) {
    core = 'The decision moved no USDC.';
  } else if (holder === 'lp' && winner === 'user') {
    if (slashOver) {
      core =
        reader === 'user'
          ? "The decision moved no USDC. The time to pay you from the provider's stake is already over, so no payment can follow."
          : 'The decision moved no USDC, and the time to take anything from your stake is already over.';
    } else {
      core =
        reader === 'user'
          ? "The decision itself moved no USDC. You may be paid from the provider's stake, up to the trade amount in total, but a person has to sign that payment and the time for it is limited. If it is paid, the USDC goes to the wallet you used for this order. No notice is sent for that payment, so check your wallet."
          : 'The decision itself moved no USDC. For a limited time, up to the trade amount in total may be taken from your stake and paid to the user, if a person signs that payment.';
    }
  } else if (holder === 'user' && winner === 'lp' && reader === 'lp') {
    core = 'The decision moved no USDC: the user still has it, and lolipay has no step that takes it back for you.';
  } else {
    core = chainDisputed ? 'The decision moved no USDC.' : 'The decision moved no USDC, so the order stays as it was settled.';
  }

  let tail = '';
  const pd = i.chain?.postSettleDeadline ?? null;
  if (!chainDisputed && i.chain && pd && holder !== null) {
    const timeLeft = pd * 1000 > i.nowSecs * 1000;
    const when = formatDeadline(pd);
    if (reader === 'user' && holder === 'lp') {
      tail = !timeLeft
        ? ` The time to open a dispute on this order ended on ${when}, so nobody can open another one.`
        : i.signer === 'user'
          ? ' You have used your one dispute on this settled order, so you cannot open another.'
          : ` If you have not opened a dispute yourself since the order was settled, you can still open one until ${when}. Open the order at app.lolipay.app with the same wallet.`;
    } else if (reader === 'lp' && holder === 'user') {
      tail = !timeLeft
        ? ` The time to open a dispute on this order ended on ${when}, so nobody can open another one.`
        : i.signer === 'lp'
          ? ' You have used your one dispute on this settled order, so you cannot open another.'
          : ` If you have not opened a dispute yourself since the order was settled, you can still open one until ${when}, on Assignments in the provider app. It cannot bring the USDC back: lolipay has no step that does that.`;
    } else if (reader === 'lp' && holder === 'lp' && timeLeft) {
      tail = ` Another dispute may still be opened until ${when}, so keep your bank records for this order.`;
    }
  }
  return { title, body: `${head} ${core}${tail}${addLine}` };
}
