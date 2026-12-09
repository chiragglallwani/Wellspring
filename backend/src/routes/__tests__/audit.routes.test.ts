import { jest, describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import auditService from "../../services/modules/audit.service";
import auditRoutes from "../audit.routes";
import {
  createRouterTestApp,
  startTestServer,
  TEST_USER,
  type TestServer,
} from "../../test/helpers";
import type { AnyMock } from "../../test/helpers";

jest.mock("../../services/modules/audit.service", () => ({
  __esModule: true,
  default: {
    getAuditLogs: jest.fn(async () => ({ status: "success", data: {} })),
  },
}));

const getAuditLogs = auditService.getAuditLogs as unknown as AnyMock;

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer(createRouterTestApp("/audit", auditRoutes));
});

afterAll(async () => {
  await server.close();
});

describe("GET /audit", () => {
  it("uses default pagination and no filters", async () => {
    const res = await server.request("GET", "/audit");

    expect(res.status).toBe(200);
    expect(getAuditLogs).toHaveBeenCalledWith({
      tenantId: TEST_USER.tenantId,
      page: 1,
      limit: 10,
      offset: 0,
    });
  });

  it("passes filters through", async () => {
    await server.request(
      "GET",
      "/audit?page=2&limit=5&action=SESSION_CREATED&startDate=2026-01-01&endDate=2026-01-31",
    );

    expect(getAuditLogs).toHaveBeenCalledWith({
      tenantId: TEST_USER.tenantId,
      page: 2,
      limit: 5,
      offset: 5,
      action: "SESSION_CREATED",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
    });
  });

  it.each(["startDate=yesterday", "endDate=2026-13-01", "limit=1000", "page=0"])(
    "rejects %s",
    async (query) => {
      const res = await server.request("GET", `/audit?${query}`);

      expect(res.status).toBe(400);
      expect(getAuditLogs).not.toHaveBeenCalled();
    },
  );
});
