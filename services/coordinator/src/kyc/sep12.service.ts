import { ConflictException, ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { IDENTITY_REFUSED_SENTENCE, withInteractiveSentence } from '../sep24/interactive-sentence';
import { FINAL_DECLINE, HIT_REFUSAL } from './screening-requirement';
import { providerPageOrNull } from './provider-page';
import { awaitingProvider, popupMayOfferVendor, staleAcceptance, SESSION_LIFETIME_MS } from './screening-requirement';
import { PrismaService } from '../prisma/prisma.service';
import { PersonService } from '../person/person.service';
import { AppConfigService } from '../config/app-config.service';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';
import { DiditConclusion } from './didit-decision';
import { accountOf } from '../sep10/account-signers.service';
import { customerTagKey, customerTagMatches } from './didit-signature';

import {
  KYC_FIELD_DESCRIPTORS,
  KYC_PROVIDER,
  KycProvider,
  REQUIRED_KYC_FIELDS,
} from './kyc-provider';
import { isStorableEmailAddress } from './email-address';
import { openOrderRefusalSentence } from './open-order-refusal';

export function stillInFlight(
  row: { status: string; providerRef: string | null; updatedAt: Date | null } | null | undefined,
): boolean {
  if (row?.status !== 'PROCESSING' || !row.providerRef) return false;
  return row.updatedAt == null || row.updatedAt.getTime() > Date.now() - SESSION_LIFETIME_MS;
}

export function needsNewSession(
  row:
    | {
        status: string;
        providerRef: string | null;
        updatedAt: Date | null;
        screenedAt: Date | null;
        deliveredAt: Date | null;
        verifiedAt: Date | null;
      }
    | null
    | undefined,
  requireAml: boolean,
): boolean {
  return (row?.status === 'PROCESSING' && !stillInFlight(row)) || staleAcceptance(row, requireAml);
}

function strongerThan(incoming: string | undefined, stored: string | null | undefined): boolean {
  if (!stored || stored === HIT_REFUSAL) return false;
  if (incoming === HIT_REFUSAL) return true;
  return incoming === FINAL_DECLINE && stored !== FINAL_DECLINE;
}

export const IDENTITY_CHECK_STUCK_SENTENCE =
  'Your identity check cannot continue right now. The problem is with us or our verification partner, not with the details you sent, and we have no refusal of your identity on record. ' +
  'There is nothing you need to do for this identity check now. Check again later. When there is a next step, you see it in place of this message, for example a link to go on with the check, or the form to send your details again. ' +
  'If you need help, write to support@lolipay.app.';

export const IDENTITY_TRY_AGAIN_SENTENCE =
  'Your last identity check does not count at the moment. Send your details again to start a new one. ' +
  'Enter your name the way it is on the document. Do the face check in good light, with nothing covering your face.';

const sessionLabel = (ref: unknown) => Buffer.from(String(ref ?? 'none').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)).toString();

const PROVIDED = Object.fromEntries(
  REQUIRED_KYC_FIELDS.map((f) => [f, KYC_FIELD_DESCRIPTORS[f]]),
);

@Injectable()
export class Sep12Service {
  constructor(
    private prisma: PrismaService,
    private people: PersonService,
    @Inject(KYC_PROVIDER) private provider: KycProvider,
    private cfg: AppConfigService,
    private refusals: DiditRefusalsService,
  ) {}

  private readonly log = new Logger('Sep12');
  private readonly opening = new Set<string>();

  private async recordIncomplete(customerRef: string, personId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${personId}))`;
      const refused = await tx.kycVerification.findFirst({
        where: { status: 'REJECTED', OR: [{ customerRef }, { personId }] },
      });
      if (refused)
        throw withInteractiveSentence(
          new ForbiddenException('this identity was refused and cannot be resubmitted here'),
          IDENTITY_REFUSED_SENTENCE,
        );
      const settled = await tx.kycVerification.findUnique({ where: { customerRef } });
      if ((settled?.status === 'ACCEPTED' && !staleAcceptance(settled, this.cfg.kycRequireAml)) || stillInFlight(settled)) return;
      await tx.kycVerification.upsert({
        where: { customerRef },
        create: { customerRef, personId, status: 'NEEDS_INFO' },
        update: {
          personId,
          status: 'NEEDS_INFO',
          providerRef: null,
          verificationUrl: null,
          rejectionReason: null,
          verifiedAt: null,
        },
      });
    });
    return { id: customerRef };
  }

  async applyDelivery(conclusion: DiditConclusion, deliveredAt: Date): Promise<void> {
    const customerRef = conclusion.customerRef;
    if (typeof customerRef !== 'string' || customerRef.length === 0) {
      return this.refusals.record('a delivery named no customer this anchor can read');
    }
    if (conclusion.unrecognisedStatus !== undefined) {
      return this.refusals.record('a delivery reported a status this anchor does not recognise');
    }
    if (!this.cfg.diditEnvironment || conclusion.environment !== this.cfg.diditEnvironment) {
      return this.refusals.record('a delivery came from an environment this deployment is not configured for');
    }

    try {
      accountOf(customerRef);
    } catch {
      return this.refusals.droppedOutOfSession(
        'a delivery named a customer this anchor cannot read',
        conclusion.status === 'REJECTED',
        sessionLabel(conclusion.providerRef),
      );
    }

    const person = await this.people.lookupPerson(customerRef);
    if (!person) {
      return this.refusals.record(
        'a delivery named a customer with no wallet this anchor currently accepts, which is either a revoked link or a misdirected integration',
      );
    }

    const refusing = conclusion.status === 'REJECTED';

    const written = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${person.id}))`;

      const elsewhere = await tx.kycVerification.findFirst({
        where: { status: 'REJECTED', personId: person.id, NOT: { customerRef } },
      });
      if (elsewhere && !refusing) {
        this.log.warn('a delivery for a wallet whose person stands refused under another wallet was dropped');
        return;
      }

      const standing = await tx.kycVerification.findUnique({ where: { customerRef } });
      const followed = !!standing?.providerRef && standing.providerRef === conclusion.providerRef;
      const tagged = customerTagMatches(customerTagKey(this.cfg), customerRef, conclusion.customerTag);
      if (standing?.status === 'REJECTED') {
        if (!strongerThan(conclusion.rejectionReason, standing.rejectionReason)) return;
        if (!followed && !(refusing && tagged)) {
          this.log.warn(
            `dropped a stronger refusal for session ${JSON.stringify(sessionLabel(conclusion.providerRef))}: the row does not follow that session and the delivery carries no valid tag`,
          );
          this.refusals.droppedOutOfSession(
            'a delivery named a session this anchor cannot show it opened',
            true,
            sessionLabel(conclusion.providerRef),
          );
          return;
        }
        await tx.kycVerification.update({ where: { customerRef }, data: { rejectionReason: conclusion.rejectionReason } });
        return 'strengthened' as const;
      }
      if (!followed && !(refusing && tagged)) {
        this.log.warn(
          `dropped a delivery for session ${JSON.stringify(String(conclusion.providerRef ?? 'none').slice(0, 40))}: the row does not follow that session and the delivery is not a signed refusal`,
        );
        if (!tagged) {
          this.refusals.droppedOutOfSession(
            'a delivery named a session this anchor cannot show it opened',
            refusing,
            sessionLabel(conclusion.providerRef),
          );
        }
        return;
      }
      if (!refusing && standing?.deliveredAt && standing.deliveredAt > deliveredAt) return;
      await this.writeDelivery(tx, customerRef, person.id, conclusion, deliveredAt, standing);
      return 'written';
    });
    if (written === 'written') this.refusals.applied();
  }

  private async writeDelivery(
    tx: any,
    customerRef: string,
    personId: string,
    conclusion: DiditConclusion,
    deliveredAt: Date,
    standing: { deliveredAt: Date | null } | null,
  ): Promise<void> {
    const person = { id: personId };
    const screened = conclusion.screened;
    const state = {
      personId: person.id,
      status: conclusion.status,
      providerRef: conclusion.providerRef ?? null,
      environment: conclusion.environment ?? null,
      rejectionReason: conclusion.rejectionReason ?? null,
      deliveredAt: conclusion.notStarted ? (standing?.deliveredAt ?? null) : deliveredAt,
      screenedAt: screened ? deliveredAt : null,
      verifiedAt: conclusion.status === 'ACCEPTED' ? deliveredAt : null,
    };

    if (standing) {
      await tx.kycVerification.update({ where: { customerRef }, data: state });
    } else {
      await tx.kycVerification.create({ data: { customerRef, ...state } });
    }
  }

  private async standingRefusal(customerRef: string) {
    const person = await this.people.lookupPerson(customerRef);
    if (!person) return null;
    return this.prisma.kycVerification.findFirst({
      where: { status: 'REJECTED', OR: [{ customerRef }, { personId: person.id }] },
    });
  }

  async get(customerRef: string) {
    const row = await this.prisma.kycVerification.findUnique({ where: { customerRef } });
    if (!row) {
      const refusal = await this.standingRefusal(customerRef);
      if (refusal) {
        return {
          id: customerRef,
          status: refusal.status,
          message: IDENTITY_REFUSED_SENTENCE,
        };
      }
      return { status: 'NEEDS_INFO', fields: KYC_FIELD_DESCRIPTORS };
    }
    if (row.status === 'REJECTED') {
      return {
        id: row.customerRef,
        status: row.status,
        message: IDENTITY_REFUSED_SENTENCE,
      };
    }
    const refusedElsewhere = await this.prisma.kycVerification.findFirst({
      where: { personId: row.personId, status: 'REJECTED' },
      select: { customerRef: true },
    });
    if (refusedElsewhere) {
      return { id: row.customerRef, status: 'REJECTED', message: IDENTITY_REFUSED_SENTENCE };
    }
    if (row.status === 'NEEDS_INFO') {
      return {
        id: row.customerRef,
        status: row.status,
        fields: KYC_FIELD_DESCRIPTORS,
        ...(row.deliveredAt !== null ? { message: IDENTITY_TRY_AGAIN_SENTENCE } : {}),
      };
    }
    if (needsNewSession(row, this.cfg.kycRequireAml)) {
      return {
        id: row.customerRef,
        status: 'NEEDS_INFO',
        fields: KYC_FIELD_DESCRIPTORS,
        message:
          'this verification did not complete, so no trade can be opened yet; submit your details again and a new one will be opened',
      };
    }
    if (awaitingProvider(row, this.cfg.kycRequireAml)) {
      return {
        id: row.customerRef,
        status: 'PROCESSING',
        provided_fields: PROVIDED,
        message:
          this.cfg.kycRequireAml
            ? 'identity checks passed, but the sanctions screening this anchor requires has not been completed, so no trade can be opened yet'
            : 'identity checks passed, but this anchor has not yet received the verification result from its provider, so no trade can be opened yet',
      };
    }
    if (row.status === 'PROCESSING') {
      const providerPage = popupMayOfferVendor(row) && stillInFlight(row) ? providerPageOrNull(row.verificationUrl) : null;
      if (popupMayOfferVendor(row) && !providerPageOrNull(row.verificationUrl)) {
        return {
          id: row.customerRef,
          status: row.status,
          provided_fields: PROVIDED,
          message: IDENTITY_CHECK_STUCK_SENTENCE,
        };
      }
      return {
        id: row.customerRef,
        status: row.status,
        provided_fields: PROVIDED,
        message: providerPage
          ? `this verification is open at the provider — complete it at ${providerPage}; if it has expired, submit your details again after a day and a new one will be opened`
          : 'this verification is still open at the provider; if it has expired, submit your details again after a day and a new one will be opened',
      };
    }
    return { id: row.customerRef, status: row.status, provided_fields: PROVIDED };
  }

  async forget(customerRef: string): Promise<number> {
    const person = await this.people.lookupPerson(customerRef);
    const personId =
      person?.id ??
      (await this.prisma.kycVerification.findUnique({ where: { customerRef }, select: { personId: true } }))?.personId;
    if (!personId) {
      const { count } = await this.prisma.kycVerification.deleteMany({
        where: { customerRef, status: { not: 'REJECTED' } },
      });
      if (count > 0) return count;
      const standing = await this.prisma.kycVerification.findUnique({ where: { customerRef } });
      return standing ? 1 : 0;
    }

    const scope = person ? [{ customerRef }, { personId }] : [{ customerRef }];
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${personId}))`;
      const nowSecs = BigInt(Math.floor(Date.now() / 1000));
      await tx.$queryRaw`SELECT id FROM "Order" WHERE "personId" = ${personId} AND "confirmDeadline" >= ${nowSecs} AND status IN ('CREATED'::"OrderStatus", 'MATCHED'::"OrderStatus", 'AWAITING_ONCHAIN'::"OrderStatus", 'EXPIRED'::"OrderStatus", 'CANCELLED'::"OrderStatus") ORDER BY id FOR UPDATE`;
      const open = await tx.order.findFirst({
        where: { personId, status: 'FUNDED', confirmDeadline: { gte: nowSecs } },
        orderBy: { confirmDeadline: 'desc' },
        select: { confirmDeadline: true },
      });
      if (open) {
        const sentence = openOrderRefusalSentence(open.confirmDeadline);
        throw new ConflictException({ statusCode: 409, error: sentence, message: sentence });
      }
      const { count } = await tx.kycVerification.deleteMany({
        where: { OR: scope, status: { not: 'REJECTED' } },
      });
      if (!person) return count > 0 ? count : 1;
      const cleared = await tx.person.updateMany({
        where: { id: personId, email: { not: null } },
        data: { email: null },
      });
      const refusals = await tx.kycVerification.findMany({
        where: { status: 'REJECTED', OR: [{ customerRef }, { personId }] },
        select: { customerRef: true },
      });
      if (refusals.length > 0) {
        await tx.kycVerification.updateMany({
          where: { customerRef: { in: refusals.map((r) => r.customerRef) } },
          data: { rejectionReason: null, screenedAt: null, verifiedAt: null, verificationUrl: null, providerRef: null, environment: null },
        });
      }
      const redacted = refusals.length > 0 ? cleared.count + 1 : cleared.count;
      return count > 0 ? count : redacted;
    });
  }

  async put(customerRef: string, fields: Record<string, string>) {
    const person = await this.people.lookupPerson(customerRef);
    if (!person) {
      throw new ForbiddenException('this wallet is no longer permitted to register a customer');
    }
    const refused = await this.prisma.kycVerification.findFirst({
      where: { status: 'REJECTED', OR: [{ customerRef }, { personId: person.id }] },
    });
    if (refused) {
      throw withInteractiveSentence(
        new ForbiddenException('this identity was refused and cannot be resubmitted here'),
        IDENTITY_REFUSED_SENTENCE,
      );
    }
    if (isStorableEmailAddress(fields.email_address)) {
      await this.prisma.person.update({
        where: { id: person.id },
        data: { email: fields.email_address.trim() },
      });
    }

    const inFlight = await this.prisma.kycVerification.findUnique({ where: { customerRef } });
    if (inFlight?.status === 'ACCEPTED' && !staleAcceptance(inFlight, this.cfg.kycRequireAml)) {
      return { id: customerRef };
    }
    if (stillInFlight(inFlight)) {
      return { id: customerRef };
    }

    if (REQUIRED_KYC_FIELDS.some((f) => !fields[f]?.trim())) {
      return this.recordIncomplete(customerRef, person.id);
    }

    if (this.opening.has(customerRef)) return { id: customerRef };
    this.opening.add(customerRef);
    try {
      const decision = await this.provider.start(customerRef, fields);
      const state = {
        personId: person.id,
        status: decision.status,
        providerRef: decision.providerRef ?? null,
        verificationUrl: decision.verificationUrl ?? null,
        rejectionReason: decision.rejectionReason ?? null,
        verifiedAt: decision.status === 'ACCEPTED' ? new Date() : null,
        screenedAt: null,
        deliveredAt: null,
        environment: null,
      };
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${person.id}))`;
        const settledMeanwhile = await tx.kycVerification.findUnique({ where: { customerRef } });
        if (
          (settledMeanwhile?.status === 'ACCEPTED' && !staleAcceptance(settledMeanwhile, this.cfg.kycRequireAml)) ||
          (stillInFlight(settledMeanwhile) && settledMeanwhile!.providerRef !== decision.providerRef)
        ) {
          this.log.warn(
            'a verification session was opened and discarded because the customer was settled while it was being created',
          );
          return;
        }
        const refusedMeanwhile = await tx.kycVerification.findFirst({
          where: { status: 'REJECTED', OR: [{ customerRef }, { personId: person.id }] },
        });
        if (refusedMeanwhile) {
          this.log.warn(
            'a verification session was opened and discarded because a refusal landed while it was being created',
          );
          return;
        }
        await tx.kycVerification.upsert({
          where: { customerRef },
          create: { customerRef, ...state },
          update: state,
        });
      });
    } finally {
      this.opening.delete(customerRef);
    }
    return { id: customerRef };
  }
}
