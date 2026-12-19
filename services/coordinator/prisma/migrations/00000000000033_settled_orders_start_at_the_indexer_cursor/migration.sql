UPDATE "Order" o
SET "eventPos" = ((c.toid >> 32) << 32)
               + (LEAST((c.toid >> 12) & 1048575, 65535) << 16)
               + LEAST(c.idx, 65535)
FROM (SELECT split_part("cursor", '-', 1)::bigint AS toid, split_part("cursor", '-', 2)::bigint AS idx
      FROM "IndexerState" WHERE id = 1 AND "cursor" IS NOT NULL) c
WHERE o."settledStatus" IS NOT NULL
  AND o."eventPos" = 0;
