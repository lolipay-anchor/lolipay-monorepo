import { caseOf } from '../notification/notification.service';

export const PROOF_UNCHECKED = (orderId: string): string =>
  `lolipay could not check this order on the network just now, so your proof was not saved and nothing on this order was changed. Already sent the rupiah? Do not send it again, and keep your receipt. Try once more now, because the time to mark this order as paid may be short. If you see this message again, write to support@lolipay.app right away and name case ${caseOf(orderId)}.`;

export const PROOF_NOT_WAITING = (orderId: string): string =>
  `This order is not waiting for a rupiah transfer now, so a payment proof cannot be added or changed, and nothing on this order was changed. Already sent the rupiah? Do not send it again, and keep your receipt. If this order does not show as paid when you reload the page, write to support@lolipay.app and name case ${caseOf(orderId)}.`;

export const PROOF_NOT_RECORDED = (orderId: string): string =>
  `This order has moved on the network, but lolipay could not record that yet, so this step stopped before anything was saved or sent to your wallet to sign. Already sent the rupiah? Do not send it again, and keep your receipt. Wait a minute, then try again. If you see this message again, write to support@lolipay.app and name case ${caseOf(orderId)}.`;

export const PROOF_TIME_OVER = (orderId: string): string =>
  `The time to mark this order as paid is over, so a payment proof cannot be added now, and nothing on this order was changed. The USDC can now go back to the seller, so do not send rupiah for this order. Already sent it? Keep your receipt and write to support@lolipay.app right away, naming case ${caseOf(orderId)}.`;
