process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://lolipay:lolipay@localhost:5432/lolipay?schema=public';
process.env.ANCHOR_BASE_URL =
  process.env.ANCHOR_BASE_URL || 'https://api.lolipay.app';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-jwt-secret-e2e-0123456789abcdef';
process.env.JWT_TTL_SECONDS = process.env.JWT_TTL_SECONDS || '900';
process.env.AUTH_CHALLENGE_TTL_SECONDS =
  process.env.AUTH_CHALLENGE_TTL_SECONDS || '120';
process.env.ADMIN_ADDRESSES = process.env.ADMIN_ADDRESSES || '';
process.env.STELLAR_RPC_URL =
  process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
process.env.STELLAR_NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE ||
  'Test SDF Network ; September 2015';
process.env.STAKING_CONTRACT_ID =
  process.env.STAKING_CONTRACT_ID ||
  'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
process.env.ESCROW_CONTRACT_ID =
  process.env.ESCROW_CONTRACT_ID ||
  'CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ';
process.env.PRICE_STALE_SECONDS = process.env.PRICE_STALE_SECONDS || '120';
process.env.PRICE_DEVIATION_MAX_BPS =
  process.env.PRICE_DEVIATION_MAX_BPS || '100';
process.env.PLATFORM_WALLET =
  process.env.PLATFORM_WALLET ||
  'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

process.env.MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || 'localhost';
process.env.MINIO_PORT = process.env.MINIO_PORT || '19000';
process.env.MINIO_USE_SSL = process.env.MINIO_USE_SSL || 'false';
process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'e2eminioadmin';
process.env.MINIO_SECRET_KEY =
  process.env.MINIO_SECRET_KEY || 'e2eminiopassword123';
process.env.MINIO_BUCKET = process.env.MINIO_BUCKET || 'lolipay-uploads-e2e';

const { Keypair } = require('@stellar/stellar-sdk');
process.env.SEP10_SIGNING_KEY = process.env.SEP10_SIGNING_KEY ?? Keypair.random().secret();
process.env.ANCHOR_HOME_DOMAIN = process.env.ANCHOR_HOME_DOMAIN ?? 'lolipay.app';
process.env.SEP10_WEB_AUTH_DOMAIN = process.env.SEP10_WEB_AUTH_DOMAIN ?? 'api.lolipay.app';
process.env.CORS_ORIGINS = process.env.CORS_ORIGINS ?? 'https://app.lolipay.app';
process.env.USDC_ASSET_CODE = process.env.USDC_ASSET_CODE || 'USDC';
process.env.USDC_ASSET_ISSUER =
  process.env.USDC_ASSET_ISSUER || 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
process.env.DIDIT_ENVIRONMENT = 'live';
process.env.JWT_ISSUER = 'https://lolipay.app';
process.env.JWT_AUDIENCE = 'lolipay-app';
process.env.RESOLVER_ADDRESS = '';
process.env.CONTRACT_ADMIN_ADDRESS = '';
process.env.DIDIT_API_KEY = '';
process.env.DIDIT_WORKFLOW_ID = '';
process.env.DIDIT_WEBHOOK_SECRET = '';
process.env.DIDIT_DAILY_SESSION_BUDGET = '';
process.env.ESCROW_CONTRACT_IDS_EXTRA = '';
process.env.RESEND_API_KEY = '';
process.env.RESEND_FROM = 'lolipay <support@lolipay.app>';
process.env.ALERT_WEBHOOK_URL = 'https://alerts.invalid/test-hook';
process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
process.env.STELLAR_READ_KEY = '';
process.env.REFUND_SIGNER_SECRET = '';
process.env.ATTESTOR_SECRET = '';
process.env.KYC_REQUIRE_AML = 'true';
process.env.SEP24_WITHDRAW_ENABLED = 'false';
