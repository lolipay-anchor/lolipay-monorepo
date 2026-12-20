import { unfundedSignerRead } from '../sep10/horizon.fake';
import { Test } from '@nestjs/testing';
import { INestApplication, Logger } from '@nestjs/common';
import { AppModule } from '../app.module';
import { ThrottlerStorage } from '@nestjs/throttler';
import { AccountSignersService } from '../sep10/account-signers.service';
import { KYC_PROVIDER } from './kyc-provider';
import { DiditKycProvider } from './didit-kyc-provider';
import { StubKycProvider } from './stub-kyc-provider';

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

const realFetch = globalThis.fetch;

beforeEach(() => {
  jest.spyOn(globalThis, 'fetch').mockImplementation(((input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (new URL(url).hostname === 'verification.didit.me') {
      return Promise.resolve(new Response('{"detail":"Invalid API key"}', { status: 401 }));
    }
    return realFetch(input, init);
  }) as typeof fetch);
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function boot(): Promise<INestApplication> {
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ThrottlerStorage)
    .useValue(noopStorage)
    .overrideProvider(AccountSignersService)
    .useValue(unfundedSignerRead())
    .compile();
  const app = mod.createNestApplication();
  try {
    await app.init();
  } catch (err) {
    await app.close();
    throw err;
  }
  return app;
}

describe('the application resolves the provider its configuration names', () => {
  const saved: Record<string, string | undefined> = {};
  const set = (env: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(env)) {
      if (!(k in saved)) saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('resolves the vendor when a key and a workflow are configured', async () => {
    set({
      DIDIT_API_KEY: 'example-key-not-a-real-one',
      DIDIT_WORKFLOW_ID: 'wf-1',
      DIDIT_ENVIRONMENT: 'live',
      DIDIT_WEBHOOK_SECRET: 'example-secret-not-a-real-one',
    });
    const app = await boot();
    try {
      expect(app.get(KYC_PROVIDER)).toBeInstanceOf(DiditKycProvider);
    } finally {
      await app.close();
    }
  });

  it('resolves the stub when nothing is configured', async () => {
    set({ DIDIT_API_KEY: undefined, DIDIT_WORKFLOW_ID: undefined });
    const app = await boot();
    expect(app.get(KYC_PROVIDER)).toBeInstanceOf(StubKycProvider);
    await app.close();
  });

  it('refuses to start at all when a required setting is empty', async () => {
    set({ USDC_ASSET_ISSUER: '' });
    await expect(boot()).rejects.toThrow(/refusing to start/);
  });

  it('refuses to start on the public network while pointed at a mocked environment', async () => {
    set({
      STELLAR_NETWORK_PASSPHRASE: 'Public Global Stellar Network ; September 2015',
      DIDIT_API_KEY: 'example-key-not-a-real-one',
      DIDIT_WORKFLOW_ID: 'wf-1',
      DIDIT_WEBHOOK_SECRET: 'example-secret-not-a-real-one',
      DIDIT_ENVIRONMENT: 'sandbox',
    });
    await expect(boot()).rejects.toThrow(/DIDIT_ENVIRONMENT/);
  });

  it('refuses to start with a provider configured and no shared secret to trust it by', async () => {
    set({
      DIDIT_API_KEY: 'example-key-not-a-real-one',
      DIDIT_WORKFLOW_ID: 'wf-1',
      DIDIT_ENVIRONMENT: 'live',
      DIDIT_WEBHOOK_SECRET: '',
    });
    await expect(boot()).rejects.toThrow(/DIDIT_WEBHOOK_SECRET/);
  });

  it('refuses to start in production without the provider key, instead of falling back to the stub', async () => {
    set({ NODE_ENV: 'production', DIDIT_API_KEY: '', DIDIT_WORKFLOW_ID: 'wf-1', DIDIT_ENVIRONMENT: 'live' });
    await expect(boot()).rejects.toThrow(/DIDIT_API_KEY is empty in production/);
  });
});

describe('the boot-time screening check is actually reached by the container', () => {
  const saved: Record<string, string | undefined> = {};
  const set = (env: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(env)) {
      if (!(k in saved)) saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('runs onModuleInit on the provider the factory produced, or the check would be dead code', async () => {
    set({
      DIDIT_API_KEY: 'example-key-not-a-real-one',
      DIDIT_WORKFLOW_ID: 'wf-1',
      DIDIT_ENVIRONMENT: 'live',
      DIDIT_WEBHOOK_SECRET: 'example-secret-not-a-real-one',
    });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const app = await boot();
    try {
      expect(app.get(KYC_PROVIDER)).toBeInstanceOf(DiditKycProvider);
      expect(warn.mock.calls.flat().join(' ')).toMatch(/could not read which checks|CANNOT SCREEN/i);
    } finally {
      warn.mockRestore();
      await app.close();
    }
  }, 30_000);
});
