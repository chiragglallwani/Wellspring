import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import { Op } from "sequelize";
import AuditLogModel from "../../../database/models/tenant/AuditLogModel";
import UserModel from "../../../database/models/tenant/UserModel";
import auditService from "../audit.service";
import { createMockTransaction } from "../../../test/helpers";
import type { AnyMock } from "../../../test/helpers";

jest.mock("../../../database/models/tenant/AuditLogModel", () => ({
  __esModule: true,
  default: {
    create: jest.fn(),
    findAndCountAll: jest.fn(),
    sequelize: { transaction: jest.fn() },
  },
}));

jest.mock("../../../database/models/tenant/UserModel", () => ({
  __esModule: true,
  default: {},
}));

const create = AuditLogModel.create as unknown as AnyMock;
const findAndCountAll =
  AuditLogModel.findAndCountAll as unknown as AnyMock;
const transaction =
  AuditLogModel.sequelize!.transaction as unknown as AnyMock;

let tx: ReturnType<typeof createMockTransaction>;

beforeEach(() => {
  tx = createMockTransaction();
  transaction.mockResolvedValue(tx);
});

describe("AuditService.recordAudit", () => {
  it("writes inside the caller's transaction when one is given", async () => {
    const callerTx = createMockTransaction();

    await auditService.recordAudit(
      "tenant-alpha",
      "user-1",
      "UPDATE_PROGRAM",
      "ProgramsModel",
      callerTx as any,
    );

    expect(transaction).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: "tenant-alpha",
        actor: "user-1",
        action: "UPDATE_PROGRAM",
        target_entity: "ProgramsModel",
      }),
      { transaction: callerTx },
    );
    expect(callerTx.commit).not.toHaveBeenCalled();
  });

  it("opens and commits its own transaction otherwise", async () => {
    await auditService.recordAudit(
      "tenant-alpha",
      "user-1",
      "SESSION_CREATED",
      "SessionModel",
    );

    expect(create).toHaveBeenCalledWith(expect.anything(), { transaction: tx });
    expect(tx.commit).toHaveBeenCalled();
  });

  it("rolls back its own transaction and rethrows on failure", async () => {
    create.mockRejectedValue(new Error("insert failed"));

    await expect(
      auditService.recordAudit("tenant-alpha", "user-1", "X", "Y"),
    ).rejects.toThrow("insert failed");
    expect(tx.rollback).toHaveBeenCalled();
    expect(tx.commit).not.toHaveBeenCalled();
  });
});

describe("AuditService.getAuditLogs", () => {
  const base = { tenantId: "tenant-alpha", page: 1, limit: 10, offset: 0 };

  function row(plain: Record<string, unknown>) {
    return { get: () => plain };
  }

  it("queries without filters and includes the actor's user", async () => {
    findAndCountAll.mockResolvedValue({ rows: [], count: 0 });

    await auditService.getAuditLogs(base);

    const [query] = findAndCountAll.mock.calls[0]!;
    expect(query.where).toEqual({});
    expect(query.include[0]).toMatchObject({
      model: UserModel,
      required: false,
    });
    expect(query).toMatchObject({
      order: [["createdAt", "DESC"]],
      limit: 10,
      offset: 0,
      transaction: tx,
    });
    expect(tx.commit).toHaveBeenCalled();
  });

  it("filters by action and an inclusive date range", async () => {
    findAndCountAll.mockResolvedValue({ rows: [], count: 0 });

    await auditService.getAuditLogs({
      ...base,
      action: "SESSION_CREATED",
      startDate: "2026-01-01T00:00:00.000Z",
      endDate: "2026-01-31T23:59:59.000Z",
    });

    const [query] = findAndCountAll.mock.calls[0]!;
    expect(query.where.action).toBe("SESSION_CREATED");
    expect(query.where.createdAt[Op.gte]).toEqual(
      new Date("2026-01-01T00:00:00.000Z"),
    );
    expect(query.where.createdAt[Op.lte]).toEqual(
      new Date("2026-01-31T23:59:59.000Z"),
    );
  });

  it("supports an open-ended date range", async () => {
    findAndCountAll.mockResolvedValue({ rows: [], count: 0 });

    await auditService.getAuditLogs({ ...base, startDate: "2026-01-01" });

    const [query] = findAndCountAll.mock.calls[0]!;
    expect(query.where.createdAt[Op.gte]).toEqual(new Date("2026-01-01"));
    expect(query.where.createdAt[Op.lte]).toBeUndefined();
  });

  it("formats the actor as 'name · email' and falls back to the actor id", async () => {
    const createdAt = new Date("2026-02-01T10:00:00.000Z");
    findAndCountAll.mockResolvedValue({
      rows: [
        row({
          audit_id: "a1",
          actor: "user-1",
          action: "PROGRAM_CREATED",
          target_entity: "ProgramsModel",
          createdAt,
          UserModel: { name: "Ada", email: "ada@example.com" },
        }),
        row({
          audit_id: "a2",
          actor: "user-deleted",
          action: "SESSION_DELETED",
          target_entity: "SessionModel",
          createdAt,
          UserModel: null,
        }),
      ],
      count: 21,
    });

    const result = await auditService.getAuditLogs(base);

    expect(result.data.items).toEqual([
      {
        audit_id: "a1",
        name_email: "Ada · ada@example.com",
        action: "PROGRAM_CREATED",
        target_entity: "ProgramsModel",
        createdAt,
      },
      {
        audit_id: "a2",
        name_email: "user-deleted",
        action: "SESSION_DELETED",
        target_entity: "SessionModel",
        createdAt,
      },
    ]);
    expect(result.data.pagination).toEqual({
      page: 1,
      limit: 10,
      total: 21,
      totalPages: 3,
    });
  });
});
