import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import argon2 from "argon2";
import jwt, { type JwtPayload } from "jsonwebtoken";
import Tenant from "../../../database/models/system/Tenant";
import UserModel from "../../../database/models/tenant/UserModel";
import emailDeliveryService from "../../../notification/emailDelivery.service";
import eventService from "../../../events/event.service";
import { EventTypes } from "../../../events/types/EventTypes";
import { HttpError } from "../../../utils/http";
import { getTenantId } from "../../../utils/asyncstorage";
import {
  getJwtSecret,
  getRefreshTokenSecret,
  signJwt,
  signRefreshJwt,
} from "../../../utils/token";
import authService from "../auth.service";
import {
  createMockTransaction,
  runInEmptyContext,
} from "../../../test/helpers";
import type { AnyMock } from "../../../test/helpers";

jest.mock("argon2", () => ({
  __esModule: true,
  default: { hash: jest.fn(), verify: jest.fn() },
}));

jest.mock("../../../database/models/system/Tenant", () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn(),
    sequelize: { transaction: jest.fn() },
  },
}));

jest.mock("../../../database/models/tenant/UserModel", () => ({
  __esModule: true,
  default: { findOne: jest.fn(), findByPk: jest.fn(), create: jest.fn() },
}));

jest.mock("../../../notification/emailDelivery.service", () => ({
  __esModule: true,
  default: { sendEmail: jest.fn() },
}));

jest.mock("../../../events/event.service", () => ({
  __esModule: true,
  default: { emitEventHelper: jest.fn() },
}));

const mocked = {
  hash: argon2.hash as unknown as AnyMock,
  verify: argon2.verify as unknown as AnyMock,
  tenantFindOne: Tenant.findOne as unknown as AnyMock,
  tenantFindByPk: Tenant.findByPk as unknown as AnyMock,
  tenantCreate: Tenant.create as unknown as AnyMock,
  transaction: Tenant.sequelize!.transaction as unknown as AnyMock,
  userFindOne: UserModel.findOne as unknown as AnyMock,
  userFindByPk: UserModel.findByPk as unknown as AnyMock,
  userCreate: UserModel.create as unknown as AnyMock,
  sendEmail: emailDeliveryService.sendEmail as unknown as AnyMock,
  emit: eventService.emitEventHelper as unknown as AnyMock,
};

const tenant = {
  tenant_id: "tenantABC123",
  name: "Calm Co",
  email: "owner@calm.co",
};

function makeUser(overrides: Record<string, unknown> = {}) {
  const user: Record<string, unknown> = {
    user_id: "user-1",
    name: "Owner",
    email: "owner@calm.co",
    password: "hashed-password",
    refreshToken: null,
    resetCode: null,
    resetCodeExpiresAt: null,
    ...overrides,
  };
  user.update = jest.fn(async (fields: Record<string, unknown>) => {
    Object.assign(user, fields);
    return user;
  });
  return user as Record<string, any> & { update: AnyMock };
}

let tx: ReturnType<typeof createMockTransaction>;

beforeEach(() => {
  tx = createMockTransaction();
  mocked.transaction.mockResolvedValue(tx);
  mocked.hash.mockImplementation(async (pw: string) => `hashed:${pw}`);
});

const inContext = <T>(fn: () => Promise<T>) => runInEmptyContext(fn);

describe("AuthService.signup", () => {
  const payload = {
    name: "Calm Co",
    email: "owner@calm.co",
    password: "S3cure!pass",
  };

  it("rejects an email that already has a tenant and rolls back", async () => {
    mocked.tenantFindOne.mockResolvedValue(tenant);

    await expect(inContext(() => authService.signup(payload))).rejects.toMatchObject({ statusCode: 409, message: "Email already exists" });
    expect(mocked.tenantCreate).not.toHaveBeenCalled();
    expect(mocked.userCreate).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
    expect(tx.commit).not.toHaveBeenCalled();
  });

  it("creates a tenant and an owner user with a hashed password", async () => {
    mocked.tenantFindOne.mockResolvedValue(null);
    mocked.tenantFindByPk.mockResolvedValue(null);
    mocked.userCreate.mockResolvedValue(makeUser());

    let tenantIdInContext: string | undefined;
    mocked.userCreate.mockImplementation(async () => {
      tenantIdInContext = getTenantId();
      return makeUser();
    });

    const result = await inContext(() => authService.signup(payload));

    expect(result).toEqual({
      status: "success",
      message: "User created successfully",
    });

    const [tenantFields] = mocked.tenantCreate.mock.calls[0]!;
    expect(tenantFields).toMatchObject({
      name: "Calm Co",
      email: "owner@calm.co",
    });
    expect(tenantFields.tenant_id).toMatch(/^[A-Za-z0-9]{12}$/);

    const [userFields, userOptions] = mocked.userCreate.mock.calls[0]!;
    expect(userFields).toMatchObject({
      tenant_id: tenantFields.tenant_id,
      email: "owner@calm.co",
      password: "hashed:S3cure!pass",
    });
    expect(userFields.password).not.toBe(payload.password);
    expect(userFields.user_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(userOptions).toEqual({ transaction: tx });
    expect(tenantIdInContext).toBe(tenantFields.tenant_id);

    expect(mocked.emit).toHaveBeenCalledWith(
      EventTypes.TENANT_CREATED,
      expect.objectContaining({
        tenantId: tenantFields.tenant_id,
        actor: "user-1",
      }),
    );
    expect(tx.commit).toHaveBeenCalled();
    expect(tx.rollback).not.toHaveBeenCalled();
  });

  it("gives up with 409 after three tenant id collisions", async () => {
    mocked.tenantFindOne.mockResolvedValue(null);
    mocked.tenantFindByPk.mockResolvedValue(tenant);

    await expect(inContext(() => authService.signup(payload))).rejects.toMatchObject({ statusCode: 409, message: "Unable to generate unique tenant ID" });
    expect(mocked.tenantFindByPk).toHaveBeenCalledTimes(3);
    expect(mocked.tenantCreate).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });

  it("rolls back and rethrows when creating the user fails", async () => {
    mocked.tenantFindOne.mockResolvedValue(null);
    mocked.tenantFindByPk.mockResolvedValue(null);
    mocked.userCreate.mockRejectedValue(new Error("unique violation"));

    await expect(inContext(() => authService.signup(payload))).rejects.toThrow(
      "unique violation",
    );
    expect(tx.rollback).toHaveBeenCalled();
    expect(tx.commit).not.toHaveBeenCalled();
    expect(mocked.emit).not.toHaveBeenCalled();
  });
});

describe("AuthService.login", () => {
  const payload = { email: "owner@calm.co", password: "S3cure!pass" };

  const invalidCredentials = {
    statusCode: 401,
    message: "Invalid email or password.",
  };

  it("rejects an email with no tenant exactly like a wrong password", async () => {
    mocked.tenantFindOne.mockResolvedValue(null);
    mocked.verify.mockResolvedValue(false);

    const error = await inContext(() => authService.login(payload)).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject(invalidCredentials);
    expect(mocked.userFindOne).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });

  it("still runs a password check for an unknown email so timing matches", async () => {
    mocked.tenantFindOne.mockResolvedValue(null);
    mocked.verify.mockResolvedValue(false);

    await expect(
      inContext(() => authService.login(payload)),
    ).rejects.toMatchObject(invalidCredentials);
    expect(mocked.verify).toHaveBeenCalledTimes(1);
    expect(mocked.verify).toHaveBeenCalledWith(
      expect.stringMatching(/^\$argon2id\$/),
      "S3cure!pass",
    );
  });

  it("rejects with 401 when the user does not exist, after a password check", async () => {
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(null);
    mocked.verify.mockResolvedValue(false);

    await expect(
      inContext(() => authService.login(payload)),
    ).rejects.toMatchObject(invalidCredentials);
    expect(mocked.verify).toHaveBeenCalledTimes(1);
  });

  it("rejects with 401 when the password is wrong and stores no token", async () => {
    const user = makeUser();
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(user);
    mocked.verify.mockResolvedValue(false);

    await expect(inContext(() => authService.login(payload))).rejects.toMatchObject({ statusCode: 401, message: "Invalid email or password." });
    expect(mocked.verify).toHaveBeenCalledWith(
      "hashed-password",
      "S3cure!pass",
    );
    expect(user.update).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });

  it("issues access, refresh and CSRF tokens and stores the refresh token", async () => {
    const user = makeUser();
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(user);
    mocked.verify.mockResolvedValue(true);

    const result = await inContext(() => authService.login(payload));

    expect(result.status).toBe("success");
    const { accessToken, refreshToken, csrfToken, user: claims } = result.data;

    const access = jwt.verify(accessToken, getJwtSecret()) as JwtPayload;
    expect(access).toMatchObject({
      tenantId: "tenantABC123",
      userId: "user-1",
      tenantName: "Calm Co",
      userEmail: "owner@calm.co",
    });

    const refresh = jwt.verify(
      refreshToken,
      getRefreshTokenSecret(),
    ) as JwtPayload;
    expect(refresh).toMatchObject({ tenantId: "tenantABC123", userId: "user-1" });
    expect(refresh.tokenId).toMatch(/^[0-9a-f]{96}$/);

    expect(csrfToken).toMatch(/^[A-Za-z0-9]{10}$/);
    expect(claims).toMatchObject({ tenantId: "tenantABC123", userId: "user-1" });

    expect(user.update).toHaveBeenCalledWith(
      { refreshToken },
      { transaction: tx },
    );
    expect(tx.commit).toHaveBeenCalled();
  });
});

describe("AuthService.refresh", () => {
  const claims = {
    tenantId: "tenantABC123",
    userId: "user-1",
    userEmail: "owner@calm.co",
  };

  it("rejects a token that is not a valid JWT", async () => {
    await expect(
      inContext(() => authService.refresh({ refreshToken: "garbage" })),
    ).rejects.toMatchObject({ statusCode: 403, message: "Invalid refresh token" });
    expect(mocked.tenantFindByPk).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });

  it("rejects an access token presented as a refresh token", async () => {
    const accessToken = signJwt(claims);

    await expect(
      inContext(() => authService.refresh({ refreshToken: accessToken })),
    ).rejects.toMatchObject({ statusCode: 403, message: "Invalid refresh token" });
  });

  it("rejects with 404 when the tenant no longer exists", async () => {
    mocked.tenantFindByPk.mockResolvedValue(null);

    await expect(
      inContext(() =>
        authService.refresh({ refreshToken: signRefreshJwt(claims) }),
      ),
    ).rejects.toMatchObject({ statusCode: 404, message: "Tenant not found" });
  });

  it("rejects a refresh token that has already been rotated", async () => {
    const oldToken = signRefreshJwt({ ...claims, tokenId: "old" });
    const user = makeUser({
      refreshToken: signRefreshJwt({ ...claims, tokenId: "new" }),
    });
    mocked.tenantFindByPk.mockResolvedValue(tenant);
    mocked.userFindByPk.mockResolvedValue(user);

    await expect(
      inContext(() => authService.refresh({ refreshToken: oldToken })),
    ).rejects.toMatchObject({ statusCode: 403, message: "Invalid refresh token" });
    expect(user.update).not.toHaveBeenCalled();
  });

  it("rejects when the user is gone", async () => {
    mocked.tenantFindByPk.mockResolvedValue(tenant);
    mocked.userFindByPk.mockResolvedValue(null);

    await expect(
      inContext(() =>
        authService.refresh({ refreshToken: signRefreshJwt(claims) }),
      ),
    ).rejects.toMatchObject({ statusCode: 403, message: "Invalid refresh token" });
  });

  it("rotates the refresh token and scopes the lookup to the token's tenant", async () => {
    const current = signRefreshJwt({ ...claims, tokenId: "current" });
    const user = makeUser({ refreshToken: current });
    mocked.tenantFindByPk.mockResolvedValue(tenant);

    let tenantDuringUserLookup: string | undefined;
    mocked.userFindByPk.mockImplementation(async () => {
      tenantDuringUserLookup = getTenantId();
      return user;
    });

    const result = await inContext(() =>
      authService.refresh({ refreshToken: current }),
    );

    expect(tenantDuringUserLookup).toBe("tenantABC123");
    expect(mocked.userFindByPk).toHaveBeenCalledWith("user-1", {
      transaction: tx,
    });
    expect(result.data.refreshToken).not.toBe(current);
    expect(user.update).toHaveBeenCalledWith(
      { refreshToken: result.data.refreshToken },
      { transaction: tx },
    );
    expect(tx.commit).toHaveBeenCalled();
  });
});

describe("AuthService.requestPasswordReset", () => {
  const generic = {
    status: "success",
    message:
      "If an account exists for this email, a verification code has been sent.",
    data: null,
  };

  it("returns the generic message without sending mail for an unknown email", async () => {
    mocked.tenantFindOne.mockResolvedValue(null);

    await expect(
      inContext(() =>
        authService.requestPasswordReset({ email: "nobody@calm.co" }),
      ),
    ).resolves.toEqual(generic);
    expect(mocked.sendEmail).not.toHaveBeenCalled();
  });

  it("returns the generic message when the tenant has no matching user", async () => {
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(null);

    await expect(
      inContext(() =>
        authService.requestPasswordReset({ email: "owner@calm.co" }),
      ),
    ).resolves.toEqual(generic);
    expect(mocked.sendEmail).not.toHaveBeenCalled();
  });

  it("stores a 6 digit code valid for 15 minutes and emails it", async () => {
    const user = makeUser();
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(user);
    mocked.sendEmail.mockResolvedValue({ messageId: "m1" });

    const before = Date.now();
    const result = await inContext(() =>
      authService.requestPasswordReset({ email: "owner@calm.co" }),
    );

    expect(result).toEqual(generic);

    const [fields] = user.update.mock.calls[0]!;
    expect(fields.resetCode).toMatch(/^\d{6}$/);
    const expiresAt = (fields.resetCodeExpiresAt as Date).getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(before + 15 * 60 * 1000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000);

    const [mail] = mocked.sendEmail.mock.calls[0]!;
    expect(mail).toMatchObject({
      to: "owner@calm.co",
      subject: "Your Wellspring password reset code",
    });
    expect(mail.text).toContain(fields.resetCode);
    expect(mail.html).toContain(fields.resetCode);
  });

  it("propagates email delivery failures", async () => {
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(makeUser());
    mocked.sendEmail.mockRejectedValue(new Error("SMTP down"));

    await expect(
      inContext(() =>
        authService.requestPasswordReset({ email: "owner@calm.co" }),
      ),
    ).rejects.toThrow("SMTP down");
  });
});

describe("AuthService.verifyPasswordResetOtp", () => {
  const invalid = {
    statusCode: 400,
    message: "Invalid or expired verification code.",
  };

  function withUser(user: ReturnType<typeof makeUser>) {
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(user);
  }

  it("accepts a matching, unexpired code", async () => {
    withUser(
      makeUser({
        resetCode: "123456",
        resetCodeExpiresAt: new Date(Date.now() + 60_000),
      }),
    );

    await expect(
      inContext(() =>
        authService.verifyPasswordResetOtp({
          email: "owner@calm.co",
          code: "123456",
        }),
      ),
    ).resolves.toEqual({
      status: "success",
      message: "Verification code accepted",
      data: { verified: true },
    });
  });

  it("rejects a wrong code", async () => {
    withUser(
      makeUser({
        resetCode: "123456",
        resetCodeExpiresAt: new Date(Date.now() + 60_000),
      }),
    );

    await expect(
      inContext(() =>
        authService.verifyPasswordResetOtp({
          email: "owner@calm.co",
          code: "654321",
        }),
      ),
    ).rejects.toMatchObject(invalid);
  });

  it("rejects an expired code", async () => {
    withUser(
      makeUser({
        resetCode: "123456",
        resetCodeExpiresAt: new Date(Date.now() - 1),
      }),
    );

    await expect(
      inContext(() =>
        authService.verifyPasswordResetOtp({
          email: "owner@calm.co",
          code: "123456",
        }),
      ),
    ).rejects.toMatchObject(invalid);
  });

  it("rejects when no reset was requested", async () => {
    withUser(makeUser());

    await expect(
      inContext(() =>
        authService.verifyPasswordResetOtp({
          email: "owner@calm.co",
          code: "000000",
        }),
      ),
    ).rejects.toMatchObject(invalid);
  });

  it("rejects an unknown email with the same error", async () => {
    mocked.tenantFindOne.mockResolvedValue(null);

    await expect(
      inContext(() =>
        authService.verifyPasswordResetOtp({
          email: "nobody@calm.co",
          code: "123456",
        }),
      ),
    ).rejects.toMatchObject(invalid);
  });
});

describe("AuthService.confirmPasswordReset", () => {
  it("sets the new password, clears the code and signs out other sessions", async () => {
    const user = makeUser({
      refreshToken: "some-refresh-token",
      resetCode: "123456",
      resetCodeExpiresAt: new Date(Date.now() + 60_000),
    });
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(user);

    const result = await inContext(() =>
      authService.confirmPasswordReset({
        email: "owner@calm.co",
        code: "123456",
        password: "N3w!password",
      }),
    );

    expect(result.message).toBe("Password reset successful");
    expect(user.update).toHaveBeenCalledWith(
      {
        password: "hashed:N3w!password",
        refreshToken: null,
        resetCode: null,
        resetCodeExpiresAt: null,
      },
      { transaction: tx },
    );
    expect(mocked.emit).toHaveBeenCalledWith(
      EventTypes.PASSWORD_RESETED,
      expect.objectContaining({ tenantId: "tenantABC123", actor: "user-1" }),
    );
    expect(tx.commit).toHaveBeenCalled();
  });

  it("rejects an invalid code without touching the user", async () => {
    const user = makeUser({
      resetCode: "123456",
      resetCodeExpiresAt: new Date(Date.now() + 60_000),
    });
    mocked.tenantFindOne.mockResolvedValue(tenant);
    mocked.userFindOne.mockResolvedValue(user);

    await expect(
      inContext(() =>
        authService.confirmPasswordReset({
          email: "owner@calm.co",
          code: "999999",
          password: "N3w!password",
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 400, message: "Invalid or expired verification code." });
    expect(user.update).not.toHaveBeenCalled();
    expect(mocked.hash).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
  });
});

describe("AuthService.logout", () => {
  it("clears the stored refresh token", async () => {
    const user = makeUser({ refreshToken: "token" });
    mocked.userFindByPk.mockResolvedValue(user);

    const result = await authService.logout({ userId: "user-1" });

    expect(user.update).toHaveBeenCalledWith({ refreshToken: null });
    expect(result).toEqual({ status: "success", message: "Logged out" });
  });

  it("succeeds even if the user no longer exists", async () => {
    mocked.userFindByPk.mockResolvedValue(null);

    await expect(authService.logout({ userId: "gone" })).resolves.toEqual({
      status: "success",
      message: "Logged out",
    });
  });
});
