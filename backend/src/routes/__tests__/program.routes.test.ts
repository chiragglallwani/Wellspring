import { jest, describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import programService from "../../services/modules/program.service";
import { HttpError } from "../../utils/http";
import programRoutes from "../program.routes";
import {
  createRouterTestApp,
  PROGRAM_ID,
  startTestServer,
  TEST_USER,
  type TestServer,
} from "../../test/helpers";
import type { MockedService } from "../../test/helpers";

jest.mock("../../services/modules/program.service", () => ({
  __esModule: true,
  default: {
    createProgram: jest.fn(async () => ({ status: "success" })),
    listPrograms: jest.fn(async () => ({ status: "success" })),
    getProgram: jest.fn(async () => ({ status: "success" })),
    updateProgram: jest.fn(async () => ({ status: "success" })),
    deleteProgram: jest.fn(async () => ({ status: "success" })),
  },
}));

const service = programService as unknown as MockedService<typeof programService>;

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer(createRouterTestApp("/programs", programRoutes));
});

afterAll(async () => {
  await server.close();
});

describe("GET /programs", () => {
  it("passes pagination derived from the query string", async () => {
    const res = await server.request("GET", "/programs?page=3&limit=20");

    expect(res.status).toBe(200);
    expect(service.listPrograms).toHaveBeenCalledWith({
      tenantId: TEST_USER.tenantId,
      page: 3,
      limit: 20,
      offset: 40,
    });
  });

  it.each(["page=0", "page=abc", "limit=0", "limit=101"])(
    "rejects %s",
    async (query) => {
      const res = await server.request("GET", `/programs?${query}`);

      expect(res.status).toBe(400);
      expect(service.listPrograms).not.toHaveBeenCalled();
    },
  );
});

describe("POST /programs", () => {
  it("creates a program for the user's tenant", async () => {
    const res = await server.request("POST", "/programs", {
      json: { name: " Sleep ", description: "Wind down", length: "7" },
    });

    expect(res.status).toBe(201);
    expect(service.createProgram).toHaveBeenCalledWith(
      TEST_USER.tenantId,
      TEST_USER.userId,
      { name: "Sleep", description: "Wind down", length: 7, isActive: undefined },
    );
  });

  it.each([
    ["missing name", { description: "d", length: 7 }],
    ["zero length", { name: "n", description: "d", length: 0 }],
    ["non-boolean isActive", { name: "n", description: "d", length: 1, isActive: "maybe" }],
  ])("rejects %s", async (_label, body) => {
    const res = await server.request("POST", "/programs", { json: body });

    expect(res.status).toBe(400);
    expect(service.createProgram).not.toHaveBeenCalled();
  });
});

describe("/programs/:programId", () => {
  it.each(["GET", "PUT", "DELETE"])("%s rejects a non-UUID id", async (method) => {
    const res = await server.request(
      method,
      "/programs/not-a-uuid",
      method === "GET" ? {} : { json: {} },
    );

    expect(res.status).toBe(400);
  });

  it("GET returns 404 from the service", async () => {
    service.getProgram!.mockRejectedValueOnce(
      new HttpError(404, "Program not found"),
    );

    const res = await server.request("GET", `/programs/${PROGRAM_ID}`);

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ message: "Program not found" });
    expect(service.getProgram).toHaveBeenCalledWith(TEST_USER.tenantId, PROGRAM_ID);
  });

  it("PUT updates with the sanitized body", async () => {
    const res = await server.request("PUT", `/programs/${PROGRAM_ID}`, {
      json: { name: " Renamed ", length: "3" },
    });

    expect(res.status).toBe(200);
    expect(service.updateProgram).toHaveBeenCalledWith(
      TEST_USER.tenantId,
      TEST_USER.userId,
      PROGRAM_ID,
      { name: "Renamed", length: 3 },
    );
  });

  it("DELETE deletes as the current user", async () => {
    const res = await server.request("DELETE", `/programs/${PROGRAM_ID}`);

    expect(res.status).toBe(200);
    expect(service.deleteProgram).toHaveBeenCalledWith(
      TEST_USER.tenantId,
      TEST_USER.userId,
      PROGRAM_ID,
    );
  });
});
