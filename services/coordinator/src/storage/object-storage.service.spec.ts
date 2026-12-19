import { Logger, NotFoundException } from '@nestjs/common';

const mockBucketExists = jest.fn();
const mockMakeBucket = jest.fn();
const mockPutObject = jest.fn();
const mockGetObject = jest.fn();
const mockStatObject = jest.fn();
const mockRemoveObject = jest.fn();
let lastClientOptions: Record<string, unknown> | undefined;

jest.mock('minio', () => ({
  Client: jest.fn().mockImplementation((opts: Record<string, unknown>) => {
    lastClientOptions = opts;
    return {
      bucketExists: mockBucketExists,
      makeBucket: mockMakeBucket,
      putObject: mockPutObject,
      getObject: mockGetObject,
      statObject: mockStatObject,
      removeObject: mockRemoveObject,
    };
  }),
}));

// eslint-disable-next-line import/first -- must come after jest.mock('minio')
import { Client } from 'minio';
import { ObjectStorageService } from './object-storage.service';
// eslint-disable-next-line import/first
import { AppConfigService } from '../config/app-config.service';

const CANARY_VALUE = 'unit-test-canary-do-not-log-0123456789';

function makeCfg(overrides: Partial<Record<string, unknown>> = {}): AppConfigService {
  return {
    minioEndpoint: 'minio',
    minioPort: 9000,
    minioUseSSL: false,
    minioAccessKey: 'ACCESSKEY',
    minioSecretKey: CANARY_VALUE,
    minioBucket: 'lolipay-uploads',
    ...overrides,
  } as unknown as AppConfigService;
}

describe('ObjectStorageService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    lastClientOptions = undefined;
  });

  it('constructs the minio Client from AppConfigService (endpoint/port/useSSL/keys)', () => {
    // eslint-disable-next-line no-new
    new ObjectStorageService(makeCfg());
    expect(lastClientOptions).toEqual({
      endPoint: 'minio',
      port: 9000,
      useSSL: false,
      accessKey: 'ACCESSKEY',
      secretKey: CANARY_VALUE,
    });
  });

  describe('what reaches the log never carries the endpoint or the bucket name', () => {
    const SEED = `S${'B'.repeat(55)}`;
    const lines = (spies: jest.SpyInstance[]) => spies.flatMap((s) => s.mock.calls.map((c) => String(c[0]))).join('\n');

    it.each([
      ['exists', async () => mockBucketExists.mockResolvedValue(true)],
      ['created', async () => { mockBucketExists.mockResolvedValue(false); mockMakeBucket.mockResolvedValue(undefined); }],
      ['failed', async () => mockBucketExists.mockRejectedValue(new Error(`getaddrinfo ENOTFOUND ${SEED} Invalid bucket name: ${SEED}`))],
    ])('bucket %s', async (_n, arrange) => {
      await arrange();
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const err = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const svc = new ObjectStorageService(makeCfg({ minioBucket: SEED, minioEndpoint: SEED }));
      await svc.ensureBucket().catch(() => undefined);
      const text = lines([log, err]);
      log.mockRestore();
      err.mockRestore();
      expect(text).not.toContain(SEED);
      expect(text).toContain('MinIO bucket');
    });
  });

  describe('ensureBucket', () => {
    it('creates the bucket when bucketExists reports false', async () => {
      mockBucketExists.mockResolvedValue(false);
      mockMakeBucket.mockResolvedValue(undefined);
      const svc = new ObjectStorageService(makeCfg());
      await svc.ensureBucket();
      expect(mockBucketExists).toHaveBeenCalledWith('lolipay-uploads');
      expect(mockMakeBucket).toHaveBeenCalledWith('lolipay-uploads');
    });

    it('does NOT call makeBucket when the bucket already exists', async () => {
      mockBucketExists.mockResolvedValue(true);
      const svc = new ObjectStorageService(makeCfg());
      await svc.ensureBucket();
      expect(mockMakeBucket).not.toHaveBeenCalled();
    });

    it('FAIL-CLOSED: rethrows (never swallows) when MinIO is unreachable', async () => {
      mockBucketExists.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:9000'));
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.ensureBucket()).rejects.toThrow('ECONNREFUSED');
    });

    it('FAIL-CLOSED: rethrows when makeBucket itself fails', async () => {
      mockBucketExists.mockResolvedValue(false);
      mockMakeBucket.mockRejectedValue(new Error('AccessDenied'));
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.ensureBucket()).rejects.toThrow('AccessDenied');
    });

    it('rethrows the failure with the configured bucket and endpoint replaced by their setting names', async () => {
      const SEED = `S${'B'.repeat(55)}`;
      const BUCKET = `S${'C'.repeat(55)}`;
      mockBucketExists.mockRejectedValue(new Error(`Invalid bucket name: ${BUCKET} at ${SEED}.host AccessDenied`));
      const svc = new ObjectStorageService(makeCfg({ minioBucket: BUCKET, minioEndpoint: SEED }));
      const err = await svc.ensureBucket().catch((e: unknown) => e as Error);
      expect((err as Error).message).not.toContain(SEED);
      expect((err as Error).message).toContain('AccessDenied');
      expect((err as Error).message).toContain('MINIO_BUCKET');
    });

    it('replaces the endpoint and the bucket when they are two different values and the client lowercased the host', async () => {
      const HOST = `S${'B'.repeat(55)}`;
      const BUCKET = `S${'C'.repeat(55)}`;
      mockBucketExists.mockRejectedValue(new Error(`getaddrinfo EAI_AGAIN ${HOST.toLowerCase()} for ${BUCKET}`));
      const svc = new ObjectStorageService(makeCfg({ minioBucket: BUCKET, minioEndpoint: HOST }));
      const message = ((await svc.ensureBucket().catch((e: unknown) => e)) as Error).message;
      expect(message.toLowerCase()).not.toContain(HOST.toLowerCase());
      expect(message.toLowerCase()).not.toContain(BUCKET.toLowerCase());
      expect(message).toContain('MINIO_ENDPOINT');
      expect(message).toContain('MINIO_BUCKET');
    });

    it('replaces values holding regex characters and different case, which are not seed-shaped', async () => {
      const BUCKET = 'Bkt+(a.b)[x]';
      const HOST = 'Ho/st+one.example';
      mockBucketExists.mockRejectedValue(new Error(`no ${BUCKET.toLowerCase()} at ${HOST.toUpperCase()}`));
      const message = ((await new ObjectStorageService(makeCfg({ minioBucket: BUCKET, minioEndpoint: HOST })).ensureBucket().catch((e: unknown) => e)) as Error).message;
      expect(message).toBe('no MINIO_BUCKET at MINIO_ENDPOINT');
    });

    it('replaces the endpoint before the bucket, so a short host does not cut into the bucket setting name', async () => {
      mockBucketExists.mockRejectedValue(new Error('bucket lolipay-uploads on minio'));
      const message = ((await new ObjectStorageService(makeCfg({ minioBucket: 'lolipay-uploads', minioEndpoint: 'minio' })).ensureBucket().catch((e: unknown) => e)) as Error).message;
      expect(message).toBe('bucket MINIO_BUCKET on MINIO_ENDPOINT');
    });

    it('removes anything shaped like a secret seed from the failure, in either case', async () => {
      const SEED = `S${'D'.repeat(55)}`;
      mockBucketExists.mockRejectedValue(new Error(`bad ${SEED} and ${SEED.toLowerCase()}`));
      const message = ((await new ObjectStorageService(makeCfg()).ensureBucket().catch((e: unknown) => e)) as Error).message;
      expect(message.toLowerCase()).not.toContain(SEED.toLowerCase());
      expect(message).toContain('bad');
    });

    it('names only MINIO_ENDPOINT when the client refuses to be built from it', () => {
      const HOST = `S${'B'.repeat(55)}`;
      (Client as unknown as jest.Mock).mockImplementationOnce(() => {
        throw new Error(`Invalid endPoint : ${HOST}`);
      });
      let message = '';
      try {
        new ObjectStorageService(makeCfg({ minioEndpoint: HOST }));
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain('MINIO_ENDPOINT or MINIO_PORT');
      expect(message).not.toContain(HOST);
    });

    it('never logs the configured credential value, even on failure', async () => {
      const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      mockBucketExists.mockRejectedValue(new Error('boom'));
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.ensureBucket()).rejects.toThrow();
      const loggedText = errorSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(loggedText).not.toContain(CANARY_VALUE);
      errorSpy.mockRestore();
    });
  });

  describe('putObject', () => {
    it('writes the buffer under the given key with the declared Content-Type', async () => {
      mockPutObject.mockResolvedValue({ etag: 'x' });
      const svc = new ObjectStorageService(makeCfg());
      const buf = Buffer.from('hello world');
      await svc.putObject('proofs/uuid.jpg', buf, 'image/jpeg');
      expect(mockPutObject).toHaveBeenCalledWith('lolipay-uploads', 'proofs/uuid.jpg', buf, buf.length, {
        'Content-Type': 'image/jpeg',
      });
    });
  });

  describe('getObjectStream', () => {
    it('returns the stream from minio on success', async () => {
      const fakeStream = { pipe: jest.fn() };
      mockGetObject.mockResolvedValue(fakeStream);
      const svc = new ObjectStorageService(makeCfg());
      const result = await svc.getObjectStream('proofs/uuid.jpg');
      expect(result).toBe(fakeStream);
      expect(mockGetObject).toHaveBeenCalledWith('lolipay-uploads', 'proofs/uuid.jpg');
    });

    it('maps a NoSuchKey error to NotFoundException (never leaks the raw S3 error)', async () => {
      const err: any = new Error('The specified key does not exist.');
      err.code = 'NoSuchKey';
      mockGetObject.mockRejectedValue(err);
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.getObjectStream('proofs/missing.jpg')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('maps a NotFound (HEAD-style, no body) error code to NotFoundException too', async () => {
      const err: any = new Error('Not Found');
      err.code = 'NotFound';
      mockGetObject.mockRejectedValue(err);
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.getObjectStream('proofs/missing.jpg')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rethrows a non-NotFound error unchanged (e.g. a real connectivity failure)', async () => {
      const err: any = new Error('ECONNREFUSED');
      err.code = 'ECONNREFUSED';
      mockGetObject.mockRejectedValue(err);
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.getObjectStream('proofs/x.jpg')).rejects.toBe(err);
    });
  });

  describe('statObject', () => {
    it('resolves true when the object exists', async () => {
      mockStatObject.mockResolvedValue({ size: 10 });
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.statObject('evidence/order-1-user.jpg')).resolves.toBe(true);
    });

    it('resolves false (does NOT throw) when the object is missing', async () => {
      const err: any = new Error('Not Found');
      err.code = 'NotFound';
      mockStatObject.mockRejectedValue(err);
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.statObject('evidence/missing.jpg')).resolves.toBe(false);
    });

    it('rethrows a genuine (non-NotFound) error rather than reporting false', async () => {
      const err: any = new Error('InternalError');
      err.code = 'InternalError';
      mockStatObject.mockRejectedValue(err);
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.statObject('evidence/x.jpg')).rejects.toBe(err);
    });
  });

  describe('removeObject', () => {
    it('removes an existing object', async () => {
      mockRemoveObject.mockResolvedValue(undefined);
      const svc = new ObjectStorageService(makeCfg());
      await svc.removeObject('proofs/uuid.jpg');
      expect(mockRemoveObject).toHaveBeenCalledWith('lolipay-uploads', 'proofs/uuid.jpg');
    });

    it('is a no-op (never throws) when the key does not exist', async () => {
      const err: any = new Error('The specified key does not exist.');
      err.code = 'NoSuchKey';
      mockRemoveObject.mockRejectedValue(err);
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.removeObject('proofs/missing.jpg')).resolves.toBeUndefined();
    });

    it('is best-effort — swallows even a non-NotFound removal error rather than failing the caller', async () => {
      mockRemoveObject.mockRejectedValue(new Error('transient network blip'));
      const svc = new ObjectStorageService(makeCfg());
      await expect(svc.removeObject('proofs/x.jpg')).resolves.toBeUndefined();
    });
  });
});
