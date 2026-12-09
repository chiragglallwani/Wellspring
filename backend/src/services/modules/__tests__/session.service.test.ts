import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import SessionModel from "../../../database/models/tenant/SessionModel";
import ProgramsModel from "../../../database/models/tenant/ProgramsModel";
import s3Service from "../../storage/s3.service";
import clientKeyAvailabilityService from "../clientKeyAvailability.service";
import eventService from "../../../events/event.service";
import { EventTypes } from "../../../events/types/EventTypes";
import { HttpError } from "../../../utils/http";
import sessionService from "../session.service";
import {
  createMockTransaction,
  PROGRAM_ID,
  SESSION_ID,
} from "../../../test/helpers";
import type { AnyMock } from "../../../test/helpers";

jest.mock("../../../database/models/tenant/SessionModel", () => ({
  __esModule: true,
  default: {
    create: jest.fn(),
    findByPk: jest.fn(),
    findAll: jest.fn(),
    update: jest.fn(),
    sequelize: { transaction: jest.fn() },
  },
}));

jest.mock("../../../database/models/tenant/ProgramsModel", () => ({
  __esModule: true,
  default: { findAll: jest.fn(), sequelize: { transaction: jest.fn() } },
}));

jest.mock("../../storage/s3.service", () => ({
  __esModule: true,
  default: { validateSessionMediaObjectKey: jest.fn(async (..._args: any[]) => undefined) },
}));

jest.mock("../clientKeyAvailability.service", () => ({
  __esModule: true,
  default: { assertClientKeyAvailable: jest.fn(async (..._args: any[]) => undefined) },
}));

jest.mock("../../../events/event.service", () => ({
  __esModule: true,
  default: { emitEventHelper: jest.fn() },
}));

const mocked = {
  create: SessionModel.create as unknown as AnyMock,
  findByPk: SessionModel.findByPk as unknown as AnyMock,
  findAll: SessionModel.findAll as unknown as AnyMock,
  update: SessionModel.update as unknown as AnyMock,
  sessionTx: SessionModel.sequelize!.transaction as unknown as AnyMock,
  programFindAll: ProgramsModel.findAll as unknown as AnyMock,
  programTx: ProgramsModel.sequelize!.transaction as unknown as AnyMock,
  validateKey: s3Service.validateSessionMediaObjectKey as unknown as AnyMock,
  assertKey:
    clientKeyAvailabilityService.assertClientKeyAvailable as unknown as AnyMock,
  emit: eventService.emitEventHelper as unknown as AnyMock,
};

const MEDIA_KEY = `tenants/tenant-alpha/programs/${PROGRAM_ID}/sessions/intro.mp3`;

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    session_id: SESSION_ID,
    program_id: PROGRAM_ID,
    client_key: "intro",
    ordered_position: 0,
    update: jest.fn(async (..._args: any[]) => undefined),
    destroy: jest.fn(async (..._args: any[]) => undefined),
    ...overrides,
  };
}

let tx: ReturnType<typeof createMockTransaction>;

beforeEach(() => {
  tx = createMockTransaction();
  mocked.sessionTx.mockResolvedValue(tx);
  mocked.programTx.mockResolvedValue(tx);
});

describe("SessionService.createSession", () => {
  const payload = {
    program_id: PROGRAM_ID,
    client_key: "intro",
    type: "audio" as const,
    title: "Intro",
    duration: 300,
    ordered_position: 0,
    instructor_name: "Sam",
    tags: ["calm"],
    media_file_path: MEDIA_KEY,
  };

  it("checks the client key and media, creates the session and emits SESSION_CREATED", async () => {
    const created = { session_id: SESSION_ID };
    mocked.create.mockResolvedValue(created);

    const result = await sessionService.createSession(
      "tenant-alpha",
      "user-1",
      payload,
    );

    expect(mocked.assertKey).toHaveBeenCalledWith(PROGRAM_ID, "intro");
    expect(mocked.validateKey).toHaveBeenCalledWith(PROGRAM_ID, MEDIA_KEY);
    expect(mocked.create).toHaveBeenCalledWith(
      { tenant_id: "tenant-alpha", ...payload },
      { transaction: tx },
    );
    expect(mocked.emit).toHaveBeenCalledWith(
      EventTypes.SESSION_CREATED,
      expect.objectContaining({ tenantId: "tenant-alpha", actor: "user-1" }),
    );
    expect(result.data).toBe(created);
    expect(tx.commit).toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["blank", "   "],
  ])("rejects a %s media_file_path with 400", async (_label, mediaPath) => {
    const { media_file_path: _omit, ...rest } = payload;
    const input =
      mediaPath === undefined ? rest : { ...rest, media_file_path: mediaPath };

    await expect(
      sessionService.createSession("tenant-alpha", "user-1", input),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(mocked.validateKey).not.toHaveBeenCalled();
    expect(mocked.create).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });

  it("does not create the session when the client key is taken", async () => {
    mocked.assertKey.mockRejectedValueOnce(
      new HttpError(409, "A session with this client_key already exists"),
    );

    await expect(
      sessionService.createSession("tenant-alpha", "user-1", payload),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(mocked.create).not.toHaveBeenCalled();
    expect(mocked.emit).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });

  it("does not create the session when the media object is invalid", async () => {
    mocked.validateKey.mockRejectedValueOnce(
      new HttpError(400, "media path does not match this tenant and program"),
    );

    await expect(
      sessionService.createSession("tenant-alpha", "user-1", payload),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(mocked.create).not.toHaveBeenCalled();
  });
});

describe("SessionService.listSessions", () => {
  it("groups sessions under their program with a count", async () => {
    mocked.programFindAll.mockResolvedValue([
      {
        get: () => ({
          program_id: "p1",
          name: "Sleep",
          description: "d",
          sessions: [{ session_id: "s1" }, { session_id: "s2" }],
        }),
      },
      {
        get: () => ({ program_id: "p2", name: "Focus", description: "d" }),
      },
    ]);

    const result = await sessionService.listSessions("tenant-alpha");

    expect(result.data.programs).toEqual([
      {
        program_id: "p1",
        name: "Sleep",
        description: "d",
        sessionsLength: 2,
        sessions: [{ session_id: "s1" }, { session_id: "s2" }],
      },
      {
        program_id: "p2",
        name: "Focus",
        description: "d",
        sessionsLength: 0,
        sessions: [],
      },
    ]);
    const [query] = mocked.programFindAll.mock.calls[0]!;
    expect(query.include[0]).toMatchObject({
      as: "sessions",
      order: [["ordered_position", "ASC"]],
    });
    expect(tx.commit).toHaveBeenCalled();
  });
});

describe("SessionService.getSession", () => {
  it("returns 404 when the session is not found", async () => {
    mocked.findByPk.mockResolvedValue(null);

    await expect(
      sessionService.getSession("tenant-alpha", SESSION_ID),
    ).rejects.toMatchObject({ statusCode: 404, message: "Session not found" });
    expect(tx.rollback).toHaveBeenCalled();
  });

  it("returns the session", async () => {
    const session = sessionRow();
    mocked.findByPk.mockResolvedValue(session);

    const result = await sessionService.getSession("tenant-alpha", SESSION_ID);

    expect(result.data).toBe(session);
  });
});

describe("SessionService.updateSession", () => {
  it("returns 404 when the session is not found", async () => {
    mocked.findByPk.mockResolvedValue(null);

    await expect(
      sessionService.updateSession("tenant-alpha", "user-1", SESSION_ID, {
        title: "x",
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("updates plain fields without re-checking key or media", async () => {
    const session = sessionRow();
    mocked.findByPk.mockResolvedValue(session);

    await sessionService.updateSession("tenant-alpha", "user-1", SESSION_ID, {
      title: "New title",
      client_key: "intro",
    });

    expect(mocked.assertKey).not.toHaveBeenCalled();
    expect(mocked.validateKey).not.toHaveBeenCalled();
    expect(session.update).toHaveBeenCalledWith(
      { title: "New title", client_key: "intro" },
      { transaction: tx },
    );
    expect(tx.commit).toHaveBeenCalled();
  });

  it("checks a changed client key, excluding the session itself", async () => {
    mocked.findByPk.mockResolvedValue(sessionRow());

    await sessionService.updateSession("tenant-alpha", "user-1", SESSION_ID, {
      client_key: "intro-v2",
    });

    expect(mocked.assertKey).toHaveBeenCalledWith(PROGRAM_ID, "intro-v2", {
      excludeSessionId: SESSION_ID,
    });
  });

  it("does not update when the new client key is taken", async () => {
    const session = sessionRow();
    mocked.findByPk.mockResolvedValue(session);
    mocked.assertKey.mockRejectedValueOnce(new HttpError(409, "taken"));

    await expect(
      sessionService.updateSession("tenant-alpha", "user-1", SESSION_ID, {
        client_key: "other",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(session.update).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });

  it("validates a new media path against the session's program", async () => {
    const session = sessionRow();
    mocked.findByPk.mockResolvedValue(session);

    await sessionService.updateSession("tenant-alpha", "user-1", SESSION_ID, {
      media_file_path: ` ${MEDIA_KEY} `,
    });

    expect(mocked.validateKey).toHaveBeenCalledWith(PROGRAM_ID, MEDIA_KEY);
    expect(session.update).toHaveBeenCalledWith(
      { media_file_path: MEDIA_KEY },
      { transaction: tx },
    );
  });
});

describe("SessionService.deleteSession", () => {
  it("deletes the session and closes gaps in the remaining order", async () => {
    const session = sessionRow({ ordered_position: 1 });
    const remaining = [
      sessionRow({ session_id: "a", ordered_position: 0 }),
      sessionRow({ session_id: "b", ordered_position: 2 }),
      sessionRow({ session_id: "c", ordered_position: 3 }),
    ];
    mocked.findByPk.mockResolvedValue(session);
    mocked.findAll.mockResolvedValue(remaining);

    const result = await sessionService.deleteSession(
      "tenant-alpha",
      "user-1",
      SESSION_ID,
    );

    expect(session.destroy).toHaveBeenCalledWith({ transaction: tx });
    expect(mocked.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { program_id: PROGRAM_ID },
        order: [["ordered_position", "ASC"]],
      }),
    );
    expect(remaining[0]!.update).not.toHaveBeenCalled();
    expect(remaining[1]!.update).toHaveBeenCalledWith(
      { ordered_position: 1 },
      { transaction: tx },
    );
    expect(remaining[2]!.update).toHaveBeenCalledWith(
      { ordered_position: 2 },
      { transaction: tx },
    );
    expect(mocked.emit.mock.calls.map(([name]) => name)).toEqual([
      EventTypes.SESSION_DELETED,
      EventTypes.SESSION_REORDERED,
    ]);
    expect(result.data).toEqual({
      message: "Session deleted",
      program_id: PROGRAM_ID,
    });
    expect(tx.commit).toHaveBeenCalled();
  });

  it("does not emit SESSION_REORDERED when deleting the last session", async () => {
    const remaining = [
      sessionRow({ session_id: "a", ordered_position: 0 }),
      sessionRow({ session_id: "b", ordered_position: 1 }),
    ];
    mocked.findByPk.mockResolvedValue(sessionRow({ ordered_position: 2 }));
    mocked.findAll.mockResolvedValue(remaining);

    await sessionService.deleteSession("tenant-alpha", "user-1", SESSION_ID);

    expect(remaining.every((row) => row.update.mock.calls.length === 0)).toBe(
      true,
    );
    expect(mocked.emit.mock.calls.map(([name]) => name)).toEqual([
      EventTypes.SESSION_DELETED,
    ]);
  });

  it("returns 404 when the session is not found", async () => {
    mocked.findByPk.mockResolvedValue(null);

    await expect(
      sessionService.deleteSession("tenant-alpha", "user-1", SESSION_ID),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(mocked.emit).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });
});

describe("SessionService.reorderSessions", () => {
  it("updates every position and emits SESSION_REORDERED once", async () => {
    mocked.update.mockResolvedValue([1]);

    await sessionService.reorderSessions("tenant-alpha", "user-1", [
      { sessionId: "a", orderedPosition: 1 },
      { sessionId: "b", orderedPosition: 0 },
    ]);

    expect(mocked.update).toHaveBeenNthCalledWith(
      1,
      { ordered_position: 1 },
      { where: { session_id: "a" }, transaction: tx },
    );
    expect(mocked.update).toHaveBeenNthCalledWith(
      2,
      { ordered_position: 0 },
      { where: { session_id: "b" }, transaction: tx },
    );
    expect(mocked.emit).toHaveBeenCalledTimes(1);
    expect(mocked.emit).toHaveBeenCalledWith(
      EventTypes.SESSION_REORDERED,
      expect.anything(),
    );
    expect(tx.commit).toHaveBeenCalled();
  });

  it("rolls back everything when one session is not found", async () => {
    mocked.update.mockResolvedValueOnce([1]).mockResolvedValueOnce([0]);

    await expect(
      sessionService.reorderSessions("tenant-alpha", "user-1", [
        { sessionId: "a", orderedPosition: 1 },
        { sessionId: "missing", orderedPosition: 0 },
      ]),
    ).rejects.toMatchObject({ statusCode: 404, message: "Session not found" });
    expect(tx.rollback).toHaveBeenCalled();
    expect(tx.commit).not.toHaveBeenCalled();
    expect(mocked.emit).not.toHaveBeenCalled();
  });
});
