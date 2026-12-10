-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "report_run_status" AS ENUM ('queued', 'running', 'completed', 'failed');

-- CreateTable
CREATE TABLE "report_definitions" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "create_client_request_id" TEXT,
    "create_payload_hash" CHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_definitions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_definitions_current_version_check" CHECK ("current_version" > 0),
    CONSTRAINT "report_definitions_idempotency_pair_check" CHECK (
        ("create_client_request_id" IS NULL) = ("create_payload_hash" IS NULL)
    )
);

-- CreateTable
CREATE TABLE "report_definition_versions" (
    "id" UUID NOT NULL,
    "definition_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "config" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_definition_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_definition_versions_version_check" CHECK ("version" > 0),
    CONSTRAINT "report_definition_versions_schema_version_check" CHECK ("schema_version" > 0)
);

-- CreateTable
CREATE TABLE "report_runs" (
    "id" UUID NOT NULL,
    "definition_version_id" UUID,
    "effective_config" JSONB NOT NULL,
    "status" "report_run_status" NOT NULL DEFAULT 'queued',
    "client_request_id" TEXT,
    "payload_hash" CHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "error_code" TEXT,
    "error_message" TEXT,
    "error_retryable" BOOLEAN,

    CONSTRAINT "report_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_runs_idempotency_pair_check" CHECK (
        ("client_request_id" IS NULL) = ("payload_hash" IS NULL)
    ),
    CONSTRAINT "report_runs_state_check" CHECK (
        ("status" = 'queued' AND "started_at" IS NULL AND "finished_at" IS NULL AND "error_code" IS NULL AND "error_message" IS NULL AND "error_retryable" IS NULL)
        OR
        ("status" = 'running' AND "started_at" IS NOT NULL AND "finished_at" IS NULL AND "error_code" IS NULL AND "error_message" IS NULL AND "error_retryable" IS NULL)
        OR
        ("status" = 'completed' AND "started_at" IS NOT NULL AND "finished_at" IS NOT NULL AND "finished_at" >= "started_at" AND "error_code" IS NULL AND "error_message" IS NULL AND "error_retryable" IS NULL)
        OR
        ("status" = 'failed' AND "started_at" IS NOT NULL AND "finished_at" IS NOT NULL AND "finished_at" >= "started_at" AND "error_code" IS NOT NULL AND "error_message" IS NOT NULL AND "error_retryable" IS NOT NULL)
    )
);

-- CreateTable
CREATE TABLE "report_snapshots" (
    "run_id" UUID NOT NULL,
    "report_kind" TEXT NOT NULL,
    "result_rows" JSONB NOT NULL,
    "observations" JSONB NOT NULL,
    "coverage" JSONB NOT NULL,
    "warnings" JSONB NOT NULL,
    "provenance" JSONB NOT NULL,
    "transport_complete" BOOLEAN NOT NULL,
    "engine_version" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_snapshots_pkey" PRIMARY KEY ("run_id"),
    CONSTRAINT "report_snapshots_transport_complete_check" CHECK ("transport_complete")
);

-- CreateIndex
CREATE UNIQUE INDEX "report_definitions_create_client_request_id_key" ON "report_definitions"("create_client_request_id");

-- CreateIndex
CREATE INDEX "report_definition_versions_definition_id_version_idx" ON "report_definition_versions"("definition_id", "version" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "report_definition_versions_definition_id_version_key" ON "report_definition_versions"("definition_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "report_runs_client_request_id_key" ON "report_runs"("client_request_id");

-- CreateIndex
CREATE INDEX "report_runs_status_created_at_idx" ON "report_runs"("status", "created_at");

-- CreateIndex
CREATE INDEX "report_runs_created_at_id_idx" ON "report_runs"("created_at" DESC, "id" DESC);

-- AddForeignKey
ALTER TABLE "report_definition_versions" ADD CONSTRAINT "report_definition_versions_definition_id_fkey" FOREIGN KEY ("definition_id") REFERENCES "report_definitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_runs" ADD CONSTRAINT "report_runs_definition_version_id_fkey" FOREIGN KEY ("definition_version_id") REFERENCES "report_definition_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "report_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
