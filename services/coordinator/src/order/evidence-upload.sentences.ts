import { caseOf } from '../notification/notification.service';

export const EVIDENCE_NOT_NOW = (orderId: string): string =>
  `Your file was not sent, and no dispute was opened, because this order cannot take a dispute now. Reload the page to see its status. If the page still offers you a dispute after you reload, write to support@lolipay.app and name case ${caseOf(orderId)}.`;

export const EVIDENCE_NEEDS_SUPPORT = (orderId: string): string =>
  `Your file was not sent, and no dispute was opened, because this order cannot take a dispute now. Write to support@lolipay.app and name case ${caseOf(orderId)}.`;
