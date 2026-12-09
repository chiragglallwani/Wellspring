import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import { Op } from "sequelize";
import ProgramsModel from "../../../database/models/tenant/ProgramsModel";
import SessionModel from "../../../database/models/tenant/SessionModel";
import auditService from "../audit.service";
import eventService from "../../../events/event.service";
import { EventTypes } from "../../../events/types/EventTypes";
import programService from "../program.service";
import { createMockTransaction, PROGRAM_ID } from "../../../test/helpers";
import type { AnyMock } from "../../../test/helpers";

jest.mock("../../../database/models/tenant/ProgramsModel", () => ({
  __esModule: true,
  default: {
    create: jest.fn(),
    findAndCountAll: jest.fn(),
    findByPk: jest.fn(),
    sequelize: { transaction: jest.fn() },
  },
}));

jest.mock("../../../database/models/tenant/SessionModel", () => ({
  __esModule: true,
  default: { findAll: jest.fn() },
}));

jest.mock("../audit.service", () => ({
  __esModule: true,
  default: { recordAudit: jest.fn(async (..._args: any[]) => undefined) },
}));

jest.mock("../../../events/event.service", () => ({
  __esModule: true,
  default: { emitEventHelper: jest.fn() },
}));

const mocked = {
  create: ProgramsModel.create as unknown as AnyMock,
  findAndCountAll: ProgramsModel.findAndCountAll as unknown as AnyMock,
  findByPk: ProgramsModel.findByPk as unknown as AnyMock,
  transaction: ProgramsModel.sequelize!.transaction as unknown as AnyMock,
  sessionFindAll: SessionModel.findAll as unknown as AnyMock,
  recordAudit: auditService.recordAudit as unknown as AnyMock,
  emit: eventService.emitEventHelper as unknown as AnyMock,
};

function programRow(id: string, name = `Program ${id}`) {
  const plain = { program_id: id, name, description: "d", length: 7 };
  return {
    ...plain,
    get: jest.fn(() => ({ ...plain })),
    update: jest.fn(async (..._args: any[]) => undefined),
    destroy: jest.fn(async (..._args: any[]) => undefined),
  };
}

let tx: ReturnType<typeof createMockTransaction>;

beforeEach(() => {
  tx = createMockTransaction();
  mocked.transaction.mockResolvedValue(tx);
});

describe("ProgramService.createProgram", () => {
  const payload = { name: "Sleep", description: "Wind down", length: 7 };

  it("creates the program for the tenant and emits PROGRAM_CREATED", async () => {
    mocked.create.mockResolvedValue({});

    const result = await programService.createProgram(
      "tenant-alpha",
      "user-1",
      payload,
    );

    expect(result).toEqual({
      status: "success",
      message: "Program created successfully",
    });
    const [fields, options] = mocked.create.mock.calls[0]!;
    expect(fields).toMatchObject({ tenant_id: "tenant-alpha", ...payload });
    expect(fields.program_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(options).toEqual({ transaction: tx });
    expect(mocked.emit).toHaveBeenCalledWith(
      EventTypes.PROGRAM_CREATED,
      expect.objectContaining({ tenantId: "tenant-alpha", actor: "user-1" }),
    );
    expect(tx.commit).toHaveBeenCalled();
  });

  it("rolls back and rethrows when the insert fails", async () => {
    mocked.create.mockRejectedValue(new Error("insert failed"));

    await expect(
      programService.createProgram("tenant-alpha", "user-1", payload),
    ).rejects.toThrow("insert failed");
    expect(tx.rollback).toHaveBeenCalled();
    expect(tx.commit).not.toHaveBeenCalled();
    expect(mocked.emit).not.toHaveBeenCalled();
  });
});

describe("ProgramService.listPrograms", () => {
  const params = { tenantId: "tenant-alpha", page: 2, limit: 2, offset: 2 };

  it("adds a sessionsCount to each program and paginates", async () => {
    mocked.findAndCountAll.mockResolvedValue({
      rows: [programRow("p1"), programRow("p2")],
      count: 5,
    });
    mocked.sessionFindAll.mockResolvedValue([
      { program_id: "p1", sessionsCount: "3" },
    ]);

    const result = await programService.listPrograms(params);

    expect(mocked.findAndCountAll).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 2, offset: 2, transaction: tx }),
    );
    const [countQuery] = mocked.sessionFindAll.mock.calls[0]!;
    expect(countQuery.where.program_id[Op.in]).toEqual(["p1", "p2"]);

    expect(result.data.items).toEqual([
      expect.objectContaining({ program_id: "p1", sessionsCount: 3 }),
      expect.objectContaining({ program_id: "p2", sessionsCount: 0 }),
    ]);
    expect(result.data.pagination).toEqual({
      page: 2,
      limit: 2,
      total: 5,
      totalPages: 3,
    });
    expect(tx.commit).toHaveBeenCalled();
  });

  it("skips the session count query when there are no programs", async () => {
    mocked.findAndCountAll.mockResolvedValue({ rows: [], count: 0 });

    const result = await programService.listPrograms(params);

    expect(mocked.sessionFindAll).not.toHaveBeenCalled();
    expect(result.data.items).toEqual([]);
    expect(result.data.pagination.totalPages).toBe(0);
  });

  it("rolls back when the query fails", async () => {
    mocked.findAndCountAll.mockRejectedValue(new Error("db down"));

    await expect(programService.listPrograms(params)).rejects.toThrow(
      "db down",
    );
    expect(tx.rollback).toHaveBeenCalled();
  });
});

describe("ProgramService.getProgram", () => {
  it("returns the program", async () => {
    const program = programRow(PROGRAM_ID);
    mocked.findByPk.mockResolvedValue(program);

    const result = await programService.getProgram("tenant-alpha", PROGRAM_ID);

    expect(result.data).toBe(program);
    expect(tx.commit).toHaveBeenCalled();
  });
});

describe("ProgramService.updateProgram", () => {
  it("updates the program and records an UPDATE_PROGRAM audit in the same transaction", async () => {
    const program = programRow(PROGRAM_ID);
    mocked.findByPk.mockResolvedValue(program);

    const result = await programService.updateProgram(
      "tenant-alpha",
      "user-1",
      PROGRAM_ID,
      { name: "Renamed" },
    );

    expect(program.update).toHaveBeenCalledWith(
      { name: "Renamed" },
      { transaction: tx },
    );
    expect(mocked.recordAudit).toHaveBeenCalledWith(
      "tenant-alpha",
      "user-1",
      "UPDATE_PROGRAM",
      "ProgramsModel",
      tx,
    );
    expect(result.data).toBe(program);
    expect(tx.commit).toHaveBeenCalled();
  });

  it("rolls back the update if the audit write fails", async () => {
    mocked.findByPk.mockResolvedValue(programRow(PROGRAM_ID));
    mocked.recordAudit.mockRejectedValueOnce(new Error("audit failed"));

    await expect(
      programService.updateProgram("tenant-alpha", "user-1", PROGRAM_ID, {
        name: "x",
      }),
    ).rejects.toThrow("audit failed");
    expect(tx.rollback).toHaveBeenCalled();
    expect(tx.commit).not.toHaveBeenCalled();
  });
});

describe("ProgramService.deleteProgram", () => {
  it("deletes the program and records a DELETE_PROGRAM audit", async () => {
    const program = programRow(PROGRAM_ID);
    mocked.findByPk.mockResolvedValue(program);

    const result = await programService.deleteProgram(
      "tenant-alpha",
      "user-1",
      PROGRAM_ID,
    );

    expect(program.destroy).toHaveBeenCalledWith({ transaction: tx });
    expect(mocked.recordAudit).toHaveBeenCalledWith(
      "tenant-alpha",
      "user-1",
      "DELETE_PROGRAM",
      "ProgramsModel",
      tx,
    );
    expect(result.data).toEqual({ message: "Program deleted" });
    expect(tx.commit).toHaveBeenCalled();
  });

  it("returns 404 and rolls back when the program does not exist", async () => {
    mocked.findByPk.mockResolvedValue(null);

    await expect(
      programService.deleteProgram("tenant-alpha", "user-1", PROGRAM_ID),
    ).rejects.toMatchObject({ statusCode: 404, message: "Program not found" });
    expect(mocked.recordAudit).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });
});
