import { jest, describe, it, expect, afterEach } from "@jest/globals";
import eventService from "../event.service";
import { EventTypes } from "../types/EventTypes";
import auditService from "../../services/modules/audit.service";
import ProgramCreateEventHandler from "../handlers/programCreateEventHandler";
import SessionCreateEventHandler from "../handlers/SessionCreateEventHandler";
import SessionDeletedEventHandler from "../handlers/SessionDeletedEventHandler";
import SessionReorderEventHandler from "../handlers/SessionReorderEventHandler";
import TenantCreateEventHandler from "../handlers/TenantCreateEventHandler";
import BulkSessionCreatedEventHandler from "../handlers/BulkSessionCreatedEventHandler";
import PasswordResetEventHandler from "../handlers/PasswordResetEventHandler";
import { flushAsync } from "../../test/helpers";
import type { AnyMock } from "../../test/helpers";

jest.mock("../../services/modules/audit.service", () => ({
  __esModule: true,
  default: { recordAudit: jest.fn(async (..._args: any[]) => undefined) },
}));

const recordAudit = auditService.recordAudit as unknown as AnyMock;

afterEach(() => {
  eventService.removeAllListeners();
});

describe("EventService", () => {
  it("delivers events asynchronously so the caller is never blocked", async () => {
    const listener = jest.fn();
    eventService.on("TEST_EVENT", listener);

    eventService.emitEventHelper("TEST_EVENT", { value: 1 });

    expect(listener).not.toHaveBeenCalled();
    await flushAsync(1);
    expect(listener).toHaveBeenCalledWith({ value: 1 });
  });

  it("registers exactly one handler per event type", () => {
    eventService.registerHandlers();

    for (const eventName of Object.values(EventTypes)) {
      expect(eventService.listenerCount(eventName)).toBe(1);
    }
  });

  it("routes a published event to its audit handler", async () => {
    eventService.registerHandlers();

    eventService.emitEventHelper(EventTypes.SESSION_DELETED, {
      tenantId: "tenant-alpha",
      actor: "user-1",
    });
    await flushAsync();

    expect(recordAudit).toHaveBeenCalledWith(
      "tenant-alpha",
      "user-1",
      EventTypes.SESSION_DELETED,
      "SessionModel",
    );
  });
});

describe("audit event handlers", () => {
  const base = { tenantId: "tenant-alpha", actor: "user-1", action: "x" };

  it.each([
    [
      "ProgramCreateEventHandler",
      ProgramCreateEventHandler,
      EventTypes.PROGRAM_CREATED,
      "ProgramsModel",
    ],
    [
      "SessionCreateEventHandler",
      SessionCreateEventHandler,
      EventTypes.SESSION_CREATED,
      "SessionModel",
    ],
    [
      "SessionDeletedEventHandler",
      SessionDeletedEventHandler,
      EventTypes.SESSION_DELETED,
      "SessionModel",
    ],
    [
      "SessionReorderEventHandler",
      SessionReorderEventHandler,
      EventTypes.SESSION_REORDERED,
      "SessionModel",
    ],
    [
      "TenantCreateEventHandler",
      TenantCreateEventHandler,
      EventTypes.TENANT_CREATED,
      "Tenant",
    ],
  ])("%s records a %s audit", async (_name, handler, action, target) => {
    await (handler as (data: any) => Promise<void>)({
      ...base,
      targetEntity: "ignored",
    });

    expect(recordAudit).toHaveBeenCalledWith(
      "tenant-alpha",
      "user-1",
      action,
      target,
      ...(handler === ProgramCreateEventHandler ? [undefined] : []),
    );
  });

  it.each([
    [
      "BulkSessionCreatedEventHandler",
      BulkSessionCreatedEventHandler,
      EventTypes.BULK_SESSION_CREATED,
    ],
    [
      "PasswordResetEventHandler",
      PasswordResetEventHandler,
      EventTypes.PASSWORD_RESETED,
    ],
  ])("%s records the event's own target entity", async (_name, handler, action) => {
    await handler({ ...base, targetEntity: "Program: Sleep · User: Ada" });

    expect(recordAudit).toHaveBeenCalledWith(
      "tenant-alpha",
      "user-1",
      action,
      "Program: Sleep · User: Ada",
    );
  });

  it("passes the program's transaction through to the audit write", async () => {
    const transaction = { id: "tx" } as any;

    await ProgramCreateEventHandler({ ...base, targetEntity: "", transaction });

    expect(recordAudit).toHaveBeenCalledWith(
      "tenant-alpha",
      "user-1",
      EventTypes.PROGRAM_CREATED,
      "ProgramsModel",
      transaction,
    );
  });

  it.each([
    ProgramCreateEventHandler,
    SessionCreateEventHandler,
    SessionDeletedEventHandler,
    SessionReorderEventHandler,
    TenantCreateEventHandler,
    BulkSessionCreatedEventHandler,
    PasswordResetEventHandler,
  ])("handler %# swallows audit failures", async (handler) => {
    recordAudit.mockRejectedValueOnce(new Error("audit db down"));

    await expect(
      (handler as (data: any) => Promise<void>)({ ...base, targetEntity: "" }),
    ).resolves.toBeUndefined();
  });
});
