import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import UserModel from "../../database/models/tenant/UserModel";
import { authMiddleware } from "../auth.middleware";
import { getAsyncStorage, getTenantId } from "../../utils/asyncstorage";
import { getJwtSecret, signJwt } from "../../utils/token";
import { runInEmptyContext } from "../../test/helpers";
import type { AnyMock } from "../../test/helpers";

jest.mock("../../database/models/tenant/UserModel", () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));

const userFindOne = UserModel.findOne as unknown as AnyMock;

const dbUser = {
  user_id: "user-1",
  name: "Ada Lovelace",
  email: "ada@example.com",
};

function createReq(authorization?: string) {
  return {
    get: jest.fn((name: string) =>
      name.toLowerCase() === "authorization" ? authorization : undefined,
    ),
  } as unknown as Request;
}

function createRes() {
  const res = {
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res as unknown as Response & typeof res;
}

async function run(req: Request) {
  const res = createRes();
  const next = jest.fn() as unknown as NextFunction & jest.Mock;
  let tenantInNext: string | undefined;
  let storeInNext: Record<string, unknown> | undefined;
  (next as jest.Mock).mockImplementation(() => {
    tenantInNext = getTenantId();
    storeInNext = { ...getAsyncStorage() };
  });

  await runInEmptyContext(() => authMiddleware(req, res, next));
  return { res, next, tenantInNext, storeInNext };
}

const validPayload = {
  userId: "user-1",
  tenantId: "tenant-alpha",
  userFullName: "Ada Lovelace",
  userEmail: "ada@example.com",
};

describe("authMiddleware", () => {
  beforeEach(() => {
    userFindOne.mockResolvedValue(dbUser);
  });

  it("rejects requests without an Authorization header", async () => {
    const { res, next } = await run(createReq());

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Please sign in to continue." }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects a non-Bearer Authorization header", async () => {
    const token = signJwt(validPayload);
    const { res, next } = await run(createReq(`Basic ${token}`));

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects an empty Bearer token", async () => {
    const { res, next } = await run(createReq("Bearer    "));

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects a token signed with a different secret", async () => {
    const forged = jwt.sign(validPayload, "attacker-secret");
    const { res, next } = await run(createReq(`Bearer ${forged}`));

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Your session is invalid. Please sign in again.",
      }),
    );
    expect(next).not.toHaveBeenCalled();
    expect(userFindOne).not.toHaveBeenCalled();
  });

  it("rejects a malformed token", async () => {
    const { res, next } = await run(createReq("Bearer not-a-jwt"));

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("tells the user their session expired for an expired token", async () => {
    const expired = jwt.sign(
      { ...validPayload, exp: Math.floor(Date.now() / 1000) - 60 },
      getJwtSecret(),
    );
    const { res, next } = await run(createReq(`Bearer ${expired}`));

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Your session has expired. Please sign in again.",
      }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects a valid token that has no tenantId", async () => {
    const { tenantId: _omit, ...noTenant } = validPayload;
    const token = signJwt(noTenant);
    const { res, next } = await run(createReq(`Bearer ${token}`));

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
    expect(userFindOne).not.toHaveBeenCalled();
  });

  it("rejects when the user no longer exists in the tenant", async () => {
    userFindOne.mockResolvedValue(null);
    const token = signJwt(validPayload);
    const { res, next } = await run(createReq(`Bearer ${token}`));

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Your account could not be found. Please sign in again.",
      }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("returns 401 rather than throwing when the user lookup fails", async () => {
    userFindOne.mockRejectedValue(new Error("db down"));
    const token = signJwt(validPayload);
    const { res, next } = await run(createReq(`Bearer ${token}`));

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("sets req.user and the tenant context for a valid token", async () => {
    const req = createReq(`Bearer ${signJwt(validPayload)}`);
    const { res, next, tenantInNext, storeInNext } = await run(req);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(userFindOne).toHaveBeenCalledWith({
      where: { user_id: "user-1" },
    });
    expect(req.user).toEqual({
      userId: "user-1",
      tenantId: "tenant-alpha",
      userFullName: "Ada Lovelace",
      userEmail: "ada@example.com",
    });
    expect(tenantInNext).toBe("tenant-alpha");
    expect(storeInNext).toMatchObject({ user: dbUser });
  });

  it("takes the user's name and email from the database, not the token", async () => {
    const token = signJwt({
      ...validPayload,
      userFullName: "Stale Name",
      userEmail: "stale@example.com",
    });
    const req = createReq(`Bearer ${token}`);
    await run(req);

    expect(req.user?.userFullName).toBe("Ada Lovelace");
    expect(req.user?.userEmail).toBe("ada@example.com");
  });
});
