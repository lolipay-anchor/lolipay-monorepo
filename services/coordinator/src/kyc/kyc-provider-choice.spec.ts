import { Logger } from '@nestjs/common';
import { chooseKycProvider } from './kyc.module';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';
import { DiditKycProvider } from './didit-kyc-provider';
import { StubKycProvider } from './stub-kyc-provider';

const counter = () => new DiditRefusalsService();

const cfg = (over: Record<string, string> = {}) =>
  ({ diditApiKey: 'k', diditWorkflowId: 'wf', ...over }) as any;

describe('which provider the anchor talks to is decided by configuration alone', () => {
  it('talks to the vendor when it has been told how', () => {
    expect(chooseKycProvider(cfg(), counter())).toBeInstanceOf(DiditKycProvider);
  });

  it.each([
    ['no key', { diditApiKey: '' }],
    ['no workflow', { diditWorkflowId: '' }],
    ['a key of only spaces', { diditApiKey: '   ' }],
    ['a workflow of only spaces', { diditWorkflowId: ' \t ' }],
  ])('falls back to the stub when there is %s, rather than half configuring itself', (_n, over) => {
    expect(chooseKycProvider(cfg(over), counter())).toBeInstanceOf(StubKycProvider);
  });

  it('tells the refusal counter that the stub performs no AML, so a stub deployment is never read as an unknown workflow', () => {
    const refusals = counter();
    chooseKycProvider(cfg({ diditApiKey: '' }), refusals);
    expect(refusals.state().performsAml).toBe(false);
  });

  it('leaves the vendor workflow unknown until boot has read it', () => {
    const refusals = counter();
    chooseKycProvider(cfg(), refusals);
    expect(refusals.state().performsAml).toBeUndefined();
  });

  it('logs live or sandbox by name and anything else as not recognised, never the pasted value', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const pasted = `S${'B'.repeat(55)}`;
    chooseKycProvider(cfg({ diditEnvironment: pasted }), counter());
    chooseKycProvider(cfg({ diditEnvironment: 'sandbox' }), counter());
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(lines[0]).toContain('not recognised');
    expect(lines[0]).not.toContain(pasted);
    expect(lines[1]).toContain('environment sandbox');
  });
});
