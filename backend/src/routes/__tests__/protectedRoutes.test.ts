import { jest, describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import express from "express";
import cookieParser from "cookie-parser";
import UserModel from "../../database/models/tenant/UserModel";
import programService from "../../services/modules/program.service";
import sessionService from "../../services/modules/session.service";
import auditService from "../../services/modules/audit.service";
import uploadService from "../../services/modules/upload.service";
import { asyncStorageMiddleware } from "../../utils/asyncstorage";
import { errorMiddleware } from "../../middlewares/error.middleware";
import { signJwt } from "../../utils/token";
import routes from "../index";
import {
  PROGRAM_ID,
  startTestServer,
  TEST_USER,
  type TestServer,
} from "../../test/helpers";
import type { AnyMock } from "../../test/helpers";

jest.mock("../../database/models/tenant/UserModel", () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));

jest.mock("../../services/modules/program.service", () => ({
  __esModule: true,
  default: { listPrograms: jest.fn(async () => ({ status: "success" })) },
}));

jest.mock("../../services/modules/session.service", () => ({
  __esModule: true,
  default: { listSessions: jest.fn(async () => ({ status: "success" })) },
}));

jest.mock("../../services/modules/audit.service", () => ({
  __esModule: true,
  default: { getAuditLogs: jest.fn(async () => ({ status: "success" })) },
}));

jest.mock("../../services/modules/upload.service", () => ({
  __esModule: true,
  default: {
    getSessionMediaPlaybackUrl: jest.fn(async () => ({ status: "success" })),
  },
}));

jest.mock("../../services/modules/bulkUploadJob.service", () => ({
  __esModule: true,
  default: {},
}));

jest.mock("../../services/modules/auth.service", () => ({
  __esModule: true,
  default: {},
}));

const userFindOne = UserModel.findOne as unknown as AnyMock;

const protectedEndpoints: [string, string, AnyMock][] = [
  ["/programs", "listPrograms", programService.listPrograms as any],
  ["/sessions", "listSessions", sessionService.listSessions as any],
  ["/audit", "getAuditLogs", auditService.getAuditLogs as any],
  [
    `/uploads/media-playback-url?program_id=${PROGRAM_ID}&filename=a.mp3`,
    "getSessionMediaPlaybackUrl",
    uploadService.getSessionMediaPlaybackUrl as any,
  ],
];

let server: TestServer;

beforeAll(async () => {
  // Mirrors the middleware order in app.ts.
  const app = express();
  app.use(asyncStorageMiddleware);
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/v1", routes);
  app.use(errorMiddleware);
  server = await startTestServer(app);
});

afterAll(async () => {
  await server.close();
});

const authHeaders = (csrfHeader = "csrf-1", csrfCookie = "csrf-1") => ({
  authorization: `Bearer ${signJwt(TEST_USER)}`,
  csrf_token: csrfHeader,
  cookie: `csrf_token=${csrfCookie}`,
});

describe.each(protectedEndpoints)("GET /api/v1%s", (path, _name, handler) => {
  it("returns 401 without an access token", async () => {
    const res = await server.request("GET", `/api/v1${path}`);

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns 401 when the CSRF header does not match the cookie", async () => {
    userFindOne.mockResolvedValue({ user_id: TEST_USER.userId, name: "A", email: "a@b.co" });

    const res = await server.request("GET", `/api/v1${path}`, {
      headers: authHeaders("csrf-1", "csrf-2"),
    });

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("reaches the handler with a valid token and CSRF pair", async () => {
    userFindOne.mockResolvedValue({ user_id: TEST_USER.userId, name: "A", email: "a@b.co" });

    const res = await server.request("GET", `/api/v1${path}`, {
      headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("tenant context", () => {
  it("scopes the authenticated user lookup to the token's tenant", async () => {
    let tenantDuringLookup: unknown;
    const { getTenantId } = await import("../../utils/asyncstorage");
    userFindOne.mockImplementation(async () => {
      tenantDuringLookup = getTenantId();
      return { user_id: TEST_USER.userId, name: "A", email: "a@b.co" };
    });

    await server.request("GET", "/api/v1/programs", { headers: authHeaders() });

    expect(tenantDuringLookup).toBe(TEST_USER.tenantId);
  });

  it("does not leak one request's tenant into the next", async () => {
    userFindOne.mockResolvedValue({ user_id: "u", name: "A", email: "a@b.co" });
    const { getTenantId } = await import("../../utils/asyncstorage");
    const seen: string[] = [];
    (programService.listPrograms as unknown as AnyMock).mockImplementation(
      async () => {
        seen.push(getTenantId());
        return { status: "success" };
      },
    );

    const tokenFor = (tenantId: string) =>
      `Bearer ${signJwt({ ...TEST_USER, tenantId })}`;
    await Promise.all(
      ["tenant-a", "tenant-b", "tenant-c"].map((tenantId) =>
        server.request("GET", "/api/v1/programs", {
          headers: {
            authorization: tokenFor(tenantId),
            csrf_token: "x",
            cookie: "csrf_token=x",
          },
        }),
      ),
    );

    expect(seen.sort()).toEqual(["tenant-a", "tenant-b", "tenant-c"]);
  });
});
