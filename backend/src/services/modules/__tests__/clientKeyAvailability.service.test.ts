import { jest, describe, it, expect } from "@jest/globals";
import { Op } from "sequelize";
import SessionModel from "../../../database/models/tenant/SessionModel";
import ProgramsModel from "../../../database/models/tenant/ProgramsModel";
import clientKeyAvailabilityService from "../clientKeyAvailability.service";
import { PROGRAM_ID, runInTenant } from "../../../test/helpers";
import type { AnyMock } from "../../../test/helpers";

jest.mock("../../../database/models/tenant/SessionModel", () => ({
  __esModule: true,
  default: { findOne: jest.fn(), findAll: jest.fn() },
}));

jest.mock("../../../database/models/tenant/ProgramsModel", () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));

const sessionFindOne = SessionModel.findOne as unknown as AnyMock;
const sessionFindAll = SessionModel.findAll as unknown as AnyMock;
const programFindOne = ProgramsModel.findOne as unknown as AnyMock;

const inTenant = <T>(fn: () => Promise<T>) => runInTenant("tenant-alpha", fn);

describe("findTakenClientKeys", () => {
  it("trims, de-duplicates and drops invalid keys before querying", async () => {
    programFindOne.mockResolvedValue({ program_id: PROGRAM_ID });
    sessionFindAll.mockResolvedValue([{ client_key: "a" }]);

    const result = await inTenant(() =>
      clientKeyAvailabilityService.findTakenClientKeys(PROGRAM_ID, [
        " a ",
        "a",
        "b",
        "",
        "   ",
        "x".repeat(256),
      ]),
    );

    expect(result).toEqual(["a"]);
    const [query] = sessionFindAll.mock.calls[0]!;
    expect(query.where).toMatchObject({
      tenant_id: "tenant-alpha",
      program_id: PROGRAM_ID,
    });
    expect(query.where.client_key[Op.in]).toEqual(["a", "b"]);
  });

  it("returns [] without touching the database when no key is valid", async () => {
    const result = await inTenant(() =>
      clientKeyAvailabilityService.findTakenClientKeys(PROGRAM_ID, ["", " "]),
    );

    expect(result).toEqual([]);
    expect(programFindOne).not.toHaveBeenCalled();
    expect(sessionFindAll).not.toHaveBeenCalled();
  });

  it("returns 404 when the program is not visible to the tenant", async () => {
    programFindOne.mockResolvedValue(null);

    await expect(
      inTenant(() =>
        clientKeyAvailabilityService.findTakenClientKeys(PROGRAM_ID, ["a"]),
      ),
    ).rejects.toMatchObject({ statusCode: 404, message: "Program not found" });
    expect(sessionFindAll).not.toHaveBeenCalled();
  });

  it("requires a tenant context", async () => {
    await expect(
      clientKeyAvailabilityService.findTakenClientKeys(PROGRAM_ID, ["a"]),
    ).rejects.toThrow("Tenant ID is missing from the context");
  });
});

describe("assertClientKeyAvailable", () => {
  it.each([
    ["empty", "   ", "client_key is required"],
    ["too long", "k".repeat(256), "client_key exceeds 255 characters"],
  ])("rejects an %s key with 400", async (_label, key, message) => {
    await expect(
      inTenant(() =>
        clientKeyAvailabilityService.assertClientKeyAvailable(PROGRAM_ID, key),
      ),
    ).rejects.toMatchObject({ statusCode: 400, message });
    expect(sessionFindOne).not.toHaveBeenCalled();
  });

  it("accepts a key of exactly 255 characters", async () => {
    sessionFindOne.mockResolvedValue(null);

    await expect(
      inTenant(() =>
        clientKeyAvailabilityService.assertClientKeyAvailable(
          PROGRAM_ID,
          "k".repeat(255),
        ),
      ),
    ).resolves.toBeUndefined();
  });

  it("resolves when no session uses the trimmed key in this tenant and program", async () => {
    sessionFindOne.mockResolvedValue(null);

    await expect(
      inTenant(() =>
        clientKeyAvailabilityService.assertClientKeyAvailable(
          PROGRAM_ID,
          "  intro  ",
        ),
      ),
    ).resolves.toBeUndefined();
    expect(sessionFindOne).toHaveBeenCalledWith({
      where: {
        tenant_id: "tenant-alpha",
        program_id: PROGRAM_ID,
        client_key: "intro",
      },
    });
  });

  it("rejects with 409 when another session already uses the key", async () => {
    sessionFindOne.mockResolvedValue({ session_id: "other" });

    await expect(
      inTenant(() =>
        clientKeyAvailabilityService.assertClientKeyAvailable(
          PROGRAM_ID,
          "intro",
          { excludeSessionId: "me" },
        ),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("allows the session that already owns the key", async () => {
    sessionFindOne.mockResolvedValue({ session_id: "me" });

    await expect(
      inTenant(() =>
        clientKeyAvailabilityService.assertClientKeyAvailable(
          PROGRAM_ID,
          "intro",
          { excludeSessionId: "me" },
        ),
      ),
    ).resolves.toBeUndefined();
  });
});
