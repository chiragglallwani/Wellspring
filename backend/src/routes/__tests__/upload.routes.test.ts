import { jest, describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import uploadService from "../../services/modules/upload.service";
import bulkUploadJobService from "../../services/modules/bulkUploadJob.service";
import uploadRoutes from "../upload.routes";
import {
  createRouterTestApp,
  PROGRAM_ID,
  startTestServer,
  TEST_USER,
  type TestServer,
} from "../../test/helpers";
import type { MockedService } from "../../test/helpers";

jest.mock("../../services/modules/upload.service", () => ({
  __esModule: true,
  default: {
    getPresignedUploadForSession: jest.fn(async () => ({ status: "success" })),
    getSessionMediaPlaybackUrl: jest.fn(async () => ({ status: "success" })),
    bulkLinkSessionMediaFromCsvResponse: jest.fn(async () => ({
      status: "success",
    })),
    findExistingClientKeys: jest.fn(async () => ({ status: "success" })),
  },
}));

jest.mock("../../services/modules/bulkUploadJob.service", () => ({
  __esModule: true,
  default: {
    createJob: jest.fn(async () => ({ status: "success" })),
    getJob: jest.fn(async () => ({ status: "success" })),
  },
}));

const upload = uploadService as unknown as MockedService<typeof uploadService>;
const jobs = bulkUploadJobService as unknown as MockedService<typeof bulkUploadJobService>;

const CSV = "client_key,type,title,duration,instructor_name\nintro,audio,Intro,300,Sam\n";

function csvForm(programId: string | null, file?: { name: string; type: string }) {
  const form = new FormData();
  if (programId !== null) form.append("program_id", programId);
  if (file) form.append("file", new Blob([CSV], { type: file.type }), file.name);
  return form;
}

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer(createRouterTestApp("/uploads", uploadRoutes));
});

afterAll(async () => {
  await server.close();
});

describe("POST /uploads/presign", () => {
  it("passes a trimmed client key and content type", async () => {
    const res = await server.request("POST", "/uploads/presign", {
      json: {
        program_id: PROGRAM_ID,
        filename: "intro.mp3",
        client_key: " intro ",
        contentType: "audio/mpeg",
      },
    });

    expect(res.status).toBe(200);
    expect(upload.getPresignedUploadForSession).toHaveBeenCalledWith({
      programId: PROGRAM_ID,
      filename: "intro.mp3",
      clientKey: "intro",
      contentType: "audio/mpeg",
    });
  });

  it("omits optional fields that were not sent", async () => {
    await server.request("POST", "/uploads/presign", {
      json: { program_id: PROGRAM_ID, filename: "intro.mp3" },
    });

    expect(upload.getPresignedUploadForSession).toHaveBeenCalledWith({
      programId: PROGRAM_ID,
      filename: "intro.mp3",
    });
  });

  it.each([
    ["a non-UUID program_id", { program_id: "x", filename: "a.mp3" }],
    ["a missing filename", { program_id: PROGRAM_ID }],
    [
      "a client key over 255 characters",
      { program_id: PROGRAM_ID, filename: "a.mp3", client_key: "k".repeat(256) },
    ],
  ])("rejects %s", async (_label, body) => {
    const res = await server.request("POST", "/uploads/presign", { json: body });

    expect(res.status).toBe(400);
    expect(upload.getPresignedUploadForSession).not.toHaveBeenCalled();
  });
});

describe("GET /uploads/media-playback-url", () => {
  it("requires a program_id and filename", async () => {
    const res = await server.request("GET", "/uploads/media-playback-url?filename=a.mp3");

    expect(res.status).toBe(400);
  });

  it("returns the playback URL", async () => {
    const res = await server.request(
      "GET",
      `/uploads/media-playback-url?program_id=${PROGRAM_ID}&filename=a.mp3`,
    );

    expect(res.status).toBe(200);
    expect(upload.getSessionMediaPlaybackUrl).toHaveBeenCalledWith({
      programId: PROGRAM_ID,
      filename: "a.mp3",
    });
  });
});

describe.each([
  ["/uploads/bulk", () => upload.bulkLinkSessionMediaFromCsvResponse!, 200],
  ["/uploads/bulk-jobs", () => jobs.createJob!, 202],
])("POST %s", (path, handler, successStatus) => {
  it("requires a CSV file", async () => {
    const res = await server.request("POST", path, { form: csvForm(PROGRAM_ID) });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      message: "CSV file is required (field name: file)",
    });
    expect(handler()).not.toHaveBeenCalled();
  });

  it("rejects a non-CSV file", async () => {
    const res = await server.request("POST", path, {
      form: csvForm(PROGRAM_ID, { name: "notes.txt", type: "text/plain" }),
    });

    expect(res.status).toBe(400);
    expect(handler()).not.toHaveBeenCalled();
  });

  it("rejects a non-UUID program_id", async () => {
    const res = await server.request("POST", path, {
      form: csvForm("nope", { name: "s.csv", type: "text/csv" }),
    });

    expect(res.status).toBe(400);
    expect(handler()).not.toHaveBeenCalled();
  });

  it(`returns ${successStatus} with the uploaded CSV`, async () => {
    const res = await server.request("POST", path, {
      form: csvForm(PROGRAM_ID, { name: "s.csv", type: "text/csv" }),
    });

    expect(res.status).toBe(successStatus);
    const [programId, buffer] = handler().mock.calls[0]!;
    expect(programId).toBe(PROGRAM_ID);
    expect((buffer as Buffer).toString("utf8")).toBe(CSV);
  });
});

describe("POST /uploads/bulk-jobs", () => {
  it("records the current user as the job creator", async () => {
    await server.request("POST", "/uploads/bulk-jobs", {
      form: csvForm(PROGRAM_ID, { name: "s.csv", type: "text/csv" }),
    });

    expect(jobs.createJob).toHaveBeenCalledWith(
      PROGRAM_ID,
      expect.any(Buffer),
      TEST_USER.userId,
    );
  });
});

describe("POST /uploads/bulk-jobs/existing-client-keys", () => {
  it("checks the given keys", async () => {
    const res = await server.request("POST", "/uploads/bulk-jobs/existing-client-keys", {
      json: { program_id: PROGRAM_ID, client_keys: [" a ", "b"] },
    });

    expect(res.status).toBe(200);
    expect(upload.findExistingClientKeys).toHaveBeenCalledWith(PROGRAM_ID, ["a", "b"]);
  });

  it.each([
    ["more than 500 keys", Array.from({ length: 501 }, (_, i) => `k${i}`)],
    ["a blank key", ["a", " "]],
    ["a non-array", "a,b"],
  ])("rejects %s", async (_label, clientKeys) => {
    const res = await server.request("POST", "/uploads/bulk-jobs/existing-client-keys", {
      json: { program_id: PROGRAM_ID, client_keys: clientKeys },
    });

    expect(res.status).toBe(400);
    expect(upload.findExistingClientKeys).not.toHaveBeenCalled();
  });
});

describe("GET /uploads/bulk-jobs/:jobId", () => {
  it("rejects a non-UUID job id", async () => {
    const res = await server.request("GET", "/uploads/bulk-jobs/42");

    expect(res.status).toBe(400);
    expect(jobs.getJob).not.toHaveBeenCalled();
  });

  it("returns the job", async () => {
    const res = await server.request("GET", `/uploads/bulk-jobs/${PROGRAM_ID}`);

    expect(res.status).toBe(200);
    expect(jobs.getJob).toHaveBeenCalledWith(PROGRAM_ID);
  });
});
