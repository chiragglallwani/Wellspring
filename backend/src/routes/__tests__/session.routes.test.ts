import { jest, describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import sessionService from "../../services/modules/session.service";
import sessionRoutes from "../session.routes";
import {
  createRouterTestApp,
  PROGRAM_ID,
  SESSION_ID,
  startTestServer,
  TEST_USER,
  type TestServer,
} from "../../test/helpers";
import type { MockedService } from "../../test/helpers";

jest.mock("../../services/modules/session.service", () => ({
  __esModule: true,
  default: {
    createSession: jest.fn(async () => ({ status: "success" })),
    listSessions: jest.fn(async () => ({ status: "success" })),
    getSession: jest.fn(async () => ({ status: "success" })),
    updateSession: jest.fn(async () => ({ status: "success" })),
    deleteSession: jest.fn(async () => ({ status: "success" })),
    reorderSessions: jest.fn(async () => ({ status: "success" })),
  },
}));

const service = sessionService as unknown as MockedService<typeof sessionService>;

const validSession = {
  program_id: PROGRAM_ID,
  client_key: "intro",
  type: "audio",
  title: "Intro",
  duration: "300",
  ordered_position: "0",
  instructor_name: "Sam",
  tags: ["calm"],
  media_file_path: "tenants/t/programs/p/sessions/intro.mp3",
};

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer(createRouterTestApp("/sessions", sessionRoutes));
});

afterAll(async () => {
  await server.close();
});

describe("POST /sessions", () => {
  it("creates the session with numeric fields converted", async () => {
    const res = await server.request("POST", "/sessions", { json: validSession });

    expect(res.status).toBe(201);
    expect(service.createSession).toHaveBeenCalledWith(
      TEST_USER.tenantId,
      TEST_USER.userId,
      { ...validSession, duration: 300, ordered_position: 0 },
    );
  });

  it.each([
    ["a non-UUID program_id", { program_id: "p1" }],
    ["an unknown type", { type: "podcast" }],
    ["a zero duration", { duration: 0 }],
    ["a negative position", { ordered_position: -1 }],
    ["a blank client_key", { client_key: "  " }],
    ["a non-string tag", { tags: [1] }],
    ["a missing media_file_path", { media_file_path: undefined }],
  ])("rejects %s", async (_label, override) => {
    const res = await server.request("POST", "/sessions", {
      json: { ...validSession, ...override },
    });

    expect(res.status).toBe(400);
    expect(service.createSession).not.toHaveBeenCalled();
  });
});

describe("PATCH /sessions/reorder", () => {
  it("reorders the given sessions", async () => {
    const res = await server.request("PATCH", "/sessions/reorder", {
      json: { sessions: [{ sessionId: SESSION_ID, orderedPosition: "2" }] },
    });

    expect(res.status).toBe(200);
    expect(service.reorderSessions).toHaveBeenCalledWith(
      TEST_USER.tenantId,
      TEST_USER.userId,
      [{ sessionId: SESSION_ID, orderedPosition: 2 }],
    );
  });

  it.each([
    ["an empty list", { sessions: [] }],
    ["a bad session id", { sessions: [{ sessionId: "x", orderedPosition: 0 }] }],
    [
      "a negative position",
      { sessions: [{ sessionId: SESSION_ID, orderedPosition: -1 }] },
    ],
  ])("rejects %s", async (_label, body) => {
    const res = await server.request("PATCH", "/sessions/reorder", { json: body });

    expect(res.status).toBe(400);
    expect(service.reorderSessions).not.toHaveBeenCalled();
  });
});

describe("/sessions/:sessionId", () => {
  it.each(["GET", "PUT", "DELETE"])("%s rejects a non-UUID id", async (method) => {
    const res = await server.request(
      method,
      "/sessions/123",
      method === "GET" ? {} : { json: {} },
    );

    expect(res.status).toBe(400);
  });

  it("PUT rejects an empty media_file_path", async () => {
    const res = await server.request("PUT", `/sessions/${SESSION_ID}`, {
      json: { media_file_path: "" },
    });

    expect(res.status).toBe(400);
    expect(service.updateSession).not.toHaveBeenCalled();
  });

  it("PUT forwards the partial update", async () => {
    const res = await server.request("PUT", `/sessions/${SESSION_ID}`, {
      json: { title: " New ", duration: "60" },
    });

    expect(res.status).toBe(200);
    expect(service.updateSession).toHaveBeenCalledWith(
      TEST_USER.tenantId,
      TEST_USER.userId,
      SESSION_ID,
      { title: "New", duration: 60 },
    );
  });

  it("GET and DELETE pass the session id", async () => {
    await server.request("GET", `/sessions/${SESSION_ID}`);
    await server.request("DELETE", `/sessions/${SESSION_ID}`);

    expect(service.getSession).toHaveBeenCalledWith(TEST_USER.tenantId, SESSION_ID);
    expect(service.deleteSession).toHaveBeenCalledWith(
      TEST_USER.tenantId,
      TEST_USER.userId,
      SESSION_ID,
    );
  });
});
