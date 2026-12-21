import { Injectable } from '@nestjs/common';

const OUT_OF_SESSION_WINDOW_MS = 24 * 60 * 60 * 1000;
export const OUT_OF_SESSION_CAP = 1000;

@Injectable()
export class DiditRefusalsService {
  private count = 0;
  private lastReason?: string;
  private outOfSessionAt: number[] = [];
  private outOfSessionRefused: { at: number; session: string }[] = [];
  private outOfSessionReason?: string;
  private foreignLinkAt: number[] = [];
  private providerFailures = 0;
  private providerReason?: string;
  private unauthenticated = 0;
  private unauthenticatedReason?: string;
  private overBudget = 0;
  private budgetReason?: string;
  private performsAml?: boolean;

  record(reason: string): void {
    this.count += 1;
    this.lastReason = reason;
  }

  applied(): void {
    this.count = 0;
    this.lastReason = undefined;
  }

  droppedOutOfSession(reason: string, refusing = false, session?: string): void {
    const at = Date.now();
    this.outOfSessionAt.push(at);
    if (refusing) this.outOfSessionRefused.push({ at, session: session ?? 'none' });
    if (this.outOfSessionAt.length > OUT_OF_SESSION_CAP) {
      this.outOfSessionAt.shift();
    }
    if (this.outOfSessionRefused.length > OUT_OF_SESSION_CAP) {
      this.outOfSessionRefused.shift();
    }
    this.outOfSessionReason = reason;
  }

  foreignProviderLink(): void {
    this.foreignLinkAt.push(Date.now());
    if (this.foreignLinkAt.length > OUT_OF_SESSION_CAP) this.foreignLinkAt.shift();
  }

  couldNotAuthenticate(reason: string): void {
    this.unauthenticated += 1;
    this.unauthenticatedReason = reason;
  }

  budgetExhausted(reason: string): void {
    this.overBudget += 1;
    this.budgetReason = reason;
  }

  providerFailed(reason: string): void {
    this.providerFailures += 1;
    this.providerReason = reason;
  }

  providerAnswered(): void {
    if (this.providerFailures > 0) this.providerFailures -= 1;
    if (this.providerFailures === 0) this.providerReason = undefined;
  }

  spendResumed(): void {
    this.overBudget = 0;
    this.budgetReason = undefined;
  }

  seen(): void {
    if (this.unauthenticated > 0) this.unauthenticated -= 1;
    if (this.unauthenticated === 0) this.unauthenticatedReason = undefined;
  }

  workflowPerformsAml(performs: boolean | undefined): void {
    this.performsAml = performs;
  }

  private foreignLinksInWindow(): number {
    const since = Date.now() - OUT_OF_SESSION_WINDOW_MS;
    this.foreignLinkAt = this.foreignLinkAt.filter((t) => t > since);
    return this.foreignLinkAt.length;
  }

  private outOfSessionInWindow(): number {
    const since = Date.now() - OUT_OF_SESSION_WINDOW_MS;
    this.outOfSessionAt = this.outOfSessionAt.filter((t) => t > since);
    this.outOfSessionRefused = this.outOfSessionRefused.filter((r) => r.at > since);
    if (this.outOfSessionAt.length === 0) this.outOfSessionReason = undefined;
    return this.outOfSessionAt.length;
  }

  state(): {
    count: number;
    lastReason?: string;
    outOfSession: number;
    outOfSessionRefusals: number;
    outOfSessionRefusalSessions: string[];
    outOfSessionReason?: string;
    foreignLinks: number;
    providerFailures: number;
    providerReason?: string;
    unauthenticated: number;
    unauthenticatedReason?: string;
    overBudget: number;
    budgetReason?: string;
    performsAml?: boolean;
  } {
    const outOfSession = this.outOfSessionInWindow();
    return {
      count: this.count,
      lastReason: this.lastReason,
      outOfSession,
      outOfSessionRefusals: this.outOfSessionRefused.length,
      outOfSessionRefusalSessions: [...new Set(this.outOfSessionRefused.map((r) => r.session).reverse())].slice(0, 5),
      outOfSessionReason: this.outOfSessionReason,
      foreignLinks: this.foreignLinksInWindow(),
      providerFailures: this.providerFailures,
      providerReason: this.providerReason,
      unauthenticated: this.unauthenticated,
      unauthenticatedReason: this.unauthenticatedReason,
      overBudget: this.overBudget,
      budgetReason: this.budgetReason,
      performsAml: this.performsAml,
    };
  }
}
