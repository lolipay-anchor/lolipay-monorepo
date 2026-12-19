ALTER TABLE "Order"
  ADD COLUMN "disputeUserStatement" TEXT,
  ADD COLUMN "disputeUserStatementFile" TEXT,
  ADD COLUMN "disputeLpStatement" TEXT,
  ADD COLUMN "disputeLpStatementFile" TEXT,
  ADD CONSTRAINT a_statement_file_has_its_statement CHECK (
    ("disputeUserStatementFile" IS NULL OR "disputeUserStatement" IS NOT NULL)
    AND ("disputeLpStatementFile" IS NULL OR "disputeLpStatement" IS NOT NULL)
  ),
  ADD CONSTRAINT a_statement_has_a_bounded_length CHECK (
    char_length("disputeUserStatement") BETWEEN 1 AND 1000
    AND char_length("disputeLpStatement") BETWEEN 1 AND 1000
  );
