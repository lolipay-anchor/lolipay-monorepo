WITH counted AS (
  SELECT count(*) FILTER (WHERE status = 'NEEDS_INFO') AS needs_info,
         count(*) FILTER (WHERE status = 'PROCESSING') AS processing,
         count(*) FILTER (WHERE status = 'ACCEPTED') AS accepted,
         count(*) FILTER (WHERE status = 'REJECTED') AS rejected
  FROM "KycVerification"
), reset AS (
  UPDATE "KycVerification"
  SET status = 'NEEDS_INFO',
      "providerRef" = NULL,
      "verificationUrl" = NULL,
      "rejectionReason" = NULL,
      "verifiedAt" = NULL,
      "screenedAt" = NULL,
      "deliveredAt" = NULL,
      environment = NULL,
      "updatedAt" = now() AT TIME ZONE 'UTC'
  WHERE status <> 'REJECTED'
  RETURNING 1
), total AS (
  SELECT count(*) AS rows_reset FROM reset
)
INSERT INTO "AdminAudit" (id, "actorAddress", action, "targetType", before, after, "createdAt")
SELECT gen_random_uuid()::text,
       'migration:00000000000032',
       'kyc.resetAll',
       'KycVerification',
       jsonb_build_object('NEEDS_INFO', counted.needs_info, 'PROCESSING', counted.processing,
                          'ACCEPTED', counted.accepted, 'REJECTED', counted.rejected),
       jsonb_build_object('status', 'NEEDS_INFO', 'reset', total.rows_reset),
       now() AT TIME ZONE 'UTC'
FROM counted, total
WHERE total.rows_reset > 0;
