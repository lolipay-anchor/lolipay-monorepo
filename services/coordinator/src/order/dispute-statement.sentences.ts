import { caseOf } from '../notification/notification.service';

export const STATEMENT_UNCONFIRMED = (id: string) =>
  `Your side was not saved. We could not confirm the current state of this dispute. Keep this page open, wait a minute, then press "Send my side" again. If this message comes back, write to support@lolipay.app and name case ${caseOf(id)}.`;
export const STATEMENT_FILE_NOT_STORED =
  'Your side was not saved, because your file could not be stored. Keep this page open, wait a minute, then press "Send my side" again.';
export const STATEMENT_EMPTY_TEXT = 'Your text is empty, so nothing was saved. Write your side, then press "Send my side" again.';
export const STATEMENT_TOO_LONG =
  'Your text is longer than 500 characters, so nothing was saved. Shorten it, then press "Send my side" again.';
export const STATEMENT_HIDDEN_CHAR =
  'Your text contains a hidden character that we cannot accept, so nothing was saved. Type your text again instead of pasting it, then press "Send my side" again.';
export const STATEMENT_ANOTHER_ROUND =
  'Your side was not saved, because the record of this dispute changed while you were sending it and there may be a new dispute now. Copy your text, reload the page, and if it still shows a form for your side, send the text again only if it still fits.';
export const STATEMENT_ALREADY_SAVED = (id: string) =>
  `Your side of this dispute is already saved and cannot be changed. If something is missing, write to support@lolipay.app and name case ${caseOf(id)}.`;
export const STATEMENT_NO_LONGER = 'This order is no longer in dispute, so your text was not saved. Reload the page to see its status.';
export const DISPUTE_HOLDER = (id: string) =>
  `You cannot open a dispute on this order, because it was settled with the USDC going to your wallet. A dispute would bring you nothing more. If the other side opens one, you get a notice and can add your side in writing. If something else is wrong, write to support@lolipay.app and name case ${caseOf(id)}.`;
export const DISPUTE_CANNOT_OPEN = (id: string) =>
  `A dispute cannot be opened on this order now. One may already be open on it, or the time for it may be over. Reload the page to check. If you do not find the order there, write to support@lolipay.app and name case ${caseOf(id)}.`;
