import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import BulkUploadJobModel from "../../../database/models/tenant/BulkUploadJobModel";
import ProgramsModel from "../../../database/models/tenant/ProgramsModel";
import UserModel from "../../../database/models/tenant/UserModel";
import uploadService from "../upload.service";
import eventService from "../../../events/event.service";
import { EventTypes } from "../../../events/types/EventTypes";
import { HttpError } from "../../../utils/http";
import { getTenantId } from "../../../utils/asyncstorage";
import bulkUploadJobService from "../bulkUploadJob.service";
import {
  flushAsync,
  PROGRAM_ID,
  runInTenant,
  USER_ID,
} from "../../../test/helpers";
import type { AnyMock } from "../../../test/helpers";

jest.mock("../../../database/models/tenant/BulkUploadJobModel", () => ({
  __esModule: true,
  default: { create: jest.fn(), findByPk: jest.fn() },
}));

jest.mock("../../../database/models/tenant/ProgramsModel", () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));

jest.mock("../../../database/models/tenant/UserModel", () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock("../upload.service", () => ({
  __esModule: true,
  default: { bulkLinkSessionMediaFromCsv: jest.fn() },
}));

jest.mock("../../../events/event.service", () => ({
  __esModule: true,
  default: { emitEventHelper: jest.fn() },
}));

const mocked = {
  jobCreate: BulkUploadJobModel.create as unknown as AnyMock,
  jobFindByPk: BulkUploadJobModel.findByPk as unknown as AnyMock,
  programFindOne: ProgramsModel.findOne as unknown as AnyMock,
  userFindByPk: UserModel.findByPk as unknown as AnyMock,
  bulkImport: uploadService.bulkLinkSessionMediaFromCsv as unknown as AnyMock,
  emit: eventService.emitEventHelper as unknown as AnyMock,
};

const JOB_ID = "44444444-4444-4444-8444-444444444444";
const csvBuffer = Buffer.from("client_key\nintro\n");

/** A job row whose update() calls are recorded in order. */
function trackJobUpdates() {
  const updates: Record<string, unknown>[] = [];
  const job = {
    job_id: JOB_ID,
    update: jest.fn(async (fields: Record<string, unknown>) => {
      updates.push(fields);
    }),
  };
  mocked.jobFindByPk.mockResolvedValue(job);
  return updates;
}

const startJob = () =>
  runInTenant("tenant-alpha", () =>
    bulkUploadJobService.createJob(PROGRAM_ID, csvBuffer, USER_ID),
  );

beforeEach(() => {
  mocked.programFindOne.mockResolvedValue({ program_id: PROGRAM_ID, name: "Sleep" });
  mocked.jobCreate.mockResolvedValue({ job_id: JOB_ID });
  mocked.userFindByPk.mockResolvedValue({ name: "Ada" });
});

describe("BulkUploadJobService.createJob", () => {
  it("returns 404 without creating a job when the program is not in the tenant", async () => {
    mocked.programFindOne.mockResolvedValue(null);

    await expect(startJob()).rejects.toMatchObject({
      statusCode: 404,
      message: "Program not found",
    });
    expect(mocked.jobCreate).not.toHaveBeenCalled();
  });

  it("creates a pending job and returns before the import runs", async () => {
    trackJobUpdates();
    mocked.bulkImport.mockResolvedValue({
      processed: 0,
      skipped: 0,
      failed: 0,
      failures: [],
      totalRows: 0,
    });

    const result = await startJob();

    expect(result).toEqual({
      status: "success",
      message: "Bulk upload job started",
      data: { job_id: JOB_ID, status: "pending" },
    });
    expect(mocked.jobCreate).toHaveBeenCalledWith({
      tenant_id: "tenant-alpha",
      program_id: PROGRAM_ID,
      created_by: USER_ID,
      status: "pending",
      total_rows: 0,
      processed_count: 0,
      failed_count: 0,
      skipped_count: 0,
      failures: [],
    });
    expect(mocked.bulkImport).not.toHaveBeenCalled();

    await flushAsync();
    expect(mocked.bulkImport).toHaveBeenCalledTimes(1);
  });

  it("runs the import in the background in the same tenant and records progress and the result", async () => {
    const updates = trackJobUpdates();
    const failures = [{ rowNumber: 3, reason: "type must be audio or video" }];
    let tenantDuringImport: string | undefined;

    mocked.bulkImport.mockImplementation(
      async (_programId: string, _buffer: Buffer, options: any) => {
        tenantDuringImport = getTenantId();
        await options.onProgress({
          totalRows: 4,
          processed: 1,
          failed: 0,
          skipped: 0,
        });
        return {
          processed: 2,
          skipped: 1,
          failed: 1,
          failures,
          totalRows: 4,
        };
      },
    );

    await startJob();
    await flushAsync();

    expect(tenantDuringImport).toBe("tenant-alpha");
    expect(mocked.bulkImport).toHaveBeenCalledWith(
      PROGRAM_ID,
      csvBuffer,
      expect.any(Object),
    );
    expect(updates).toEqual([
      { status: "processing" },
      {
        total_rows: 4,
        processed_count: 1,
        failed_count: 0,
        skipped_count: 0,
      },
      {
        status: "completed",
        total_rows: 4,
        processed_count: 2,
        failed_count: 1,
        skipped_count: 1,
        failures,
        error_message: null,
      },
    ]);
    expect(mocked.emit).toHaveBeenCalledWith(EventTypes.BULK_SESSION_CREATED, {
      tenantId: "tenant-alpha",
      actor: USER_ID,
      targetEntity:
        "Program: Sleep · User: Ada · imported 2 · skipped 1 · failed 1",
    });
  });

  it("falls back to placeholder names in the audit entry", async () => {
    trackJobUpdates();
    mocked.bulkImport.mockResolvedValue({
      processed: 0,
      skipped: 0,
      failed: 0,
      failures: [],
      totalRows: 0,
    });

    await startJob();
    mocked.programFindOne.mockResolvedValue(null);
    mocked.userFindByPk.mockResolvedValue({ name: "   " });
    await flushAsync();

    expect(mocked.emit).toHaveBeenCalledWith(
      EventTypes.BULK_SESSION_CREATED,
      expect.objectContaining({
        targetEntity:
          "Program: Unknown program · User: Unknown user · imported 0 · skipped 0 · failed 0",
      }),
    );
  });

  it("marks the job failed with the error message when the import throws", async () => {
    const updates = trackJobUpdates();
    mocked.bulkImport.mockRejectedValue(new HttpError(400, "Invalid CSV file"));

    await startJob();
    await flushAsync();

    expect(updates).toEqual([
      { status: "processing" },
      { status: "failed", error_message: "Invalid CSV file" },
    ]);
    expect(mocked.emit).not.toHaveBeenCalled();
  });
});

describe("BulkUploadJobService.getJob", () => {
  it("returns 404 for an unknown job", async () => {
    mocked.jobFindByPk.mockResolvedValue(null);

    await expect(bulkUploadJobService.getJob(JOB_ID)).rejects.toMatchObject({
      statusCode: 404,
      message: "Bulk upload job not found",
    });
  });

  it("returns only the public job fields", async () => {
    const createdAt = new Date("2026-03-01T00:00:00.000Z");
    const plain = {
      job_id: JOB_ID,
      tenant_id: "tenant-alpha",
      program_id: PROGRAM_ID,
      created_by: USER_ID,
      status: "completed",
      total_rows: 3,
      processed_count: 2,
      failed_count: 1,
      skipped_count: 0,
      failures: [{ rowNumber: 2, reason: "x" }],
      error_message: null,
      createdAt,
      updatedAt: createdAt,
      deletedAt: null,
    };
    mocked.jobFindByPk.mockResolvedValue({ get: () => plain });

    const result = await bulkUploadJobService.getJob(JOB_ID);

    expect(result.data).toEqual({
      job_id: JOB_ID,
      program_id: PROGRAM_ID,
      status: "completed",
      total_rows: 3,
      processed_count: 2,
      failed_count: 1,
      skipped_count: 0,
      failures: [{ rowNumber: 2, reason: "x" }],
      error_message: null,
      createdAt,
      updatedAt: createdAt,
    });
  });
});
