import { jest, describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import authService from "../../services/modules/auth.service";
import UserModel from "../../database/models/tenant/UserModel";
import { HttpError } from "../../utils/http";
import { signJwt } from "../../utils/token";
import authRoutes from "../auth.routes";
import {
  createRouterTestApp,
  startTestServer,
  TEST_USER,
  type TestServer,
} from "../../test/helpers";
import type { AnyMock, MockedService } from "../../test/helpers";

jest.mock("../../services/modules/auth.service", () => ({
  __esModule: true,
  default: {
    signup: jest.fn(),
    login: jest.fn(),
    refresh: jest.fn(),
    logout: jest.fn(),
    requestPasswordReset: jest.fn(),
    verifyPasswordResetOtp: jest.fn(),
    confirmPasswordReset: jest.fn(),
  },
}));

jest.mock("../../database/models/tenant/UserModel", () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));

const service = authService as unknown as MockedService<typeof authService>;
const userFindOne = UserModel.findOne as unknown as AnyMock;

const sessionTokens = {
  accessToken: "access.jwt",
  refreshToken: "refresh.jwt",
  csrfToken: "csrf123456",
  user: {
    tenantId: "tenant-alpha",
    userId: "user-1",
    tenantName: "Calm Co",
    userFullName: "Ada",
    userEmail: "ada@example.com",
  },
};

let server: TestServer;

beforeAll(async () => {
  // Auth routes are public, so no fake user is injected.
  server = await startTestServer(
    createRouterTestApp("/auth", authRoutes, { user: null }),
  );
});

afterAll(async () => {
  await server.close();
});

const cookies = (res: { headers: Headers }) => res.headers.getSetCookie();

describe("POST /auth/signup", () => {
  it.each([
    ["an invalid email", { name: "Calm", email: "nope", password: "S3cure!pw" }],
    ["a short password", { name: "Calm", email: "a@b.co", password: "S3!a" }],
    [
      "a password without a special character",
      { name: "Calm", email: "a@b.co", password: "Password123" },
    ],
    ["a blank name", { name: "  ", email: "a@b.co", password: "S3cure!pw" }],
  ])("rejects %s with 400", async (_label, body) => {
    const res = await server.request("POST", "/auth/signup", { json: body });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      status: "bad_request",
      message: "Validation failed",
    });
    expect(service.signup).not.toHaveBeenCalled();
  });

  it("normalizes the email and returns 201", async () => {
    service.signup.mockResolvedValue({ status: "success", message: "ok" });

    const res = await server.request("POST", "/auth/signup", {
      json: { name: " Calm Co ", email: "Owner@Calm.CO", password: "S3cure!pw" },
    });

    expect(res.status).toBe(201);
    expect(service.signup).toHaveBeenCalledWith({
      name: "Calm Co",
      email: "owner@calm.co",
      password: "S3cure!pw",
    });
  });

  it("maps a service HttpError to its status code", async () => {
    service.signup.mockRejectedValue(new HttpError(409, "Email already exists"));

    const res = await server.request("POST", "/auth/signup", {
      json: { name: "Calm", email: "a@b.co", password: "S3cure!pw" },
    });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ message: "Email already exists" });
  });
});

describe("POST /auth/login", () => {
  it("sets the token headers and cookies and does not leak the refresh token in the body", async () => {
    service.login.mockResolvedValue({
      status: "success",
      message: "Login successful",
      data: sessionTokens,
    });

    const res = await server.request("POST", "/auth/login", {
      json: { email: "ada@example.com", password: "whatever" },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("authorization")).toBe("Bearer access.jwt");
    expect(res.headers.get("csrf_token")).toBe("csrf123456");

    const setCookies = cookies(res);
    const refreshCookie = setCookies.find((c) => c.startsWith("refreshToken="));
    const csrfCookie = setCookies.find((c) => c.startsWith("csrf_token="));
    expect(refreshCookie).toContain("HttpOnly");
    expect(refreshCookie).toContain("Secure");
    expect(csrfCookie).not.toContain("HttpOnly");

    expect(res.body).toEqual({
      status: "success",
      message: "Login successful",
      data: {
        user: {
          userFullName: "Ada",
          userEmail: "ada@example.com",
          tenantName: "Calm Co",
        },
        accessToken: "access.jwt",
        csrfToken: "csrf123456",
      },
    });
    expect(JSON.stringify(res.body)).not.toContain("refresh.jwt");
  });

  it("returns 401 from the service unchanged", async () => {
    service.login.mockRejectedValue(
      new HttpError(401, "Invalid email or password."),
    );

    const res = await server.request("POST", "/auth/login", {
      json: { email: "ada@example.com", password: "wrong" },
    });

    expect(res.status).toBe(401);
  });

  it("rejects a missing password with 400", async () => {
    const res = await server.request("POST", "/auth/login", {
      json: { email: "ada@example.com" },
    });

    expect(res.status).toBe(400);
    expect(service.login).not.toHaveBeenCalled();
  });
});

describe("POST /auth/refresh", () => {
  it("returns 401 without a refresh cookie", async () => {
    const res = await server.request("POST", "/auth/refresh");

    expect(res.status).toBe(401);
    expect(service.refresh).not.toHaveBeenCalled();
  });

  it("refreshes using the cookie, not the body", async () => {
    service.refresh.mockResolvedValue({ data: sessionTokens });

    const res = await server.request("POST", "/auth/refresh", {
      headers: { cookie: "refreshToken=from-cookie" },
      json: { refreshToken: "from-body" },
    });

    expect(res.status).toBe(200);
    expect(service.refresh).toHaveBeenCalledWith({
      refreshToken: "from-cookie",
    });
    expect(res.headers.get("authorization")).toBe("Bearer access.jwt");
  });
});

describe("POST /auth/logout", () => {
  it("requires authentication", async () => {
    const res = await server.request("POST", "/auth/logout");

    expect(res.status).toBe(401);
    expect(service.logout).not.toHaveBeenCalled();
  });

  it("requires a matching CSRF token", async () => {
    userFindOne.mockResolvedValue({ user_id: "user-1", name: "Ada", email: "a@b.co" });

    const res = await server.request("POST", "/auth/logout", {
      headers: {
        authorization: `Bearer ${signJwt(TEST_USER)}`,
        csrf_token: "abc",
        cookie: "csrf_token=different",
      },
    });

    expect(res.status).toBe(401);
    expect(service.logout).not.toHaveBeenCalled();
  });

  it("logs out and clears the auth cookies", async () => {
    userFindOne.mockResolvedValue({
      user_id: TEST_USER.userId,
      name: "Ada",
      email: "a@b.co",
    });
    service.logout.mockResolvedValue({});

    const res = await server.request("POST", "/auth/logout", {
      headers: {
        authorization: `Bearer ${signJwt(TEST_USER)}`,
        csrf_token: "abc",
        cookie: "csrf_token=abc",
      },
    });

    expect(res.status).toBe(200);
    expect(service.logout).toHaveBeenCalledWith({ userId: TEST_USER.userId });
    const cleared = cookies(res);
    expect(cleared.some((c) => c.startsWith("refreshToken=;"))).toBe(true);
    expect(cleared.some((c) => c.startsWith("csrf_token=;"))).toBe(true);
  });
});

describe("password reset routes", () => {
  it("request: rejects an invalid email", async () => {
    const res = await server.request("POST", "/auth/password-reset/request", {
      json: { email: "not-an-email" },
    });

    expect(res.status).toBe(400);
  });

  it("request: passes the service's generic message through", async () => {
    service.requestPasswordReset.mockResolvedValue({
      message: "If an account exists...",
      data: null,
    });

    const res = await server.request("POST", "/auth/password-reset/request", {
      json: { email: "ada@example.com" },
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: "success",
      message: "If an account exists...",
      data: null,
    });
  });

  it.each(["12345", "1234567", "abcdef", ""])(
    "verify: rejects the code %p",
    async (code) => {
      const res = await server.request("POST", "/auth/password-reset/verify", {
        json: { email: "ada@example.com", code },
      });

      expect(res.status).toBe(400);
      expect(service.verifyPasswordResetOtp).not.toHaveBeenCalled();
    },
  );

  it("verify: accepts a 6 digit code", async () => {
    service.verifyPasswordResetOtp.mockResolvedValue({
      message: "Verification code accepted",
      data: { verified: true },
    });

    const res = await server.request("POST", "/auth/password-reset/verify", {
      json: { email: "ada@example.com", code: "012345" },
    });

    expect(res.status).toBe(200);
    expect(service.verifyPasswordResetOtp).toHaveBeenCalledWith({
      email: "ada@example.com",
      code: "012345",
    });
  });

  it("confirm: enforces the password policy", async () => {
    const res = await server.request("POST", "/auth/password-reset/confirm", {
      json: { email: "ada@example.com", code: "012345", password: "weakpass" },
    });

    expect(res.status).toBe(400);
    expect(service.confirmPasswordReset).not.toHaveBeenCalled();
  });

  it("confirm: resets the password", async () => {
    service.confirmPasswordReset.mockResolvedValue({
      message: "Password reset successful",
      data: { message: "Password reset successful" },
    });

    const res = await server.request("POST", "/auth/password-reset/confirm", {
      json: {
        email: "ada@example.com",
        code: "012345",
        password: "N3w!password",
      },
    });

    expect(res.status).toBe(200);
    expect(service.confirmPasswordReset).toHaveBeenCalledWith({
      email: "ada@example.com",
      code: "012345",
      password: "N3w!password",
    });
  });
});
