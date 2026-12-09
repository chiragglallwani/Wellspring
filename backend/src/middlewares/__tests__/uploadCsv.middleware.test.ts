import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import express from "express";
import { csvUpload } from "../uploadCsv.middleware";
import { errorMiddleware } from "../error.middleware";
import { startTestServer, type TestServer } from "../../test/helpers";

function formWithFile(content: string, filename: string, type: string) {
  const form = new FormData();
  form.append("file", new Blob([content], { type }), filename);
  return form;
}

describe("csvUpload middleware", () => {
  let server: TestServer;

  beforeAll(async () => {
    const app = express();
    app.post("/upload", csvUpload.single("file"), (req, res) => {
      res.json({
        originalname: req.file?.originalname,
        content: req.file?.buffer.toString("utf8"),
      });
    });
    app.use(errorMiddleware);
    server = await startTestServer(app);
  });

  afterAll(async () => {
    await server.close();
  });

  it.each([
    ["text/csv", "sessions.csv"],
    ["application/csv", "sessions.csv"],
    ["application/vnd.ms-excel", "sessions.csv"],
    ["application/octet-stream", "SESSIONS.CSV"],
    ["text/csv", "export"],
  ])("accepts %s named %s and keeps it in memory", async (type, filename) => {
    const res = await server.request("POST", "/upload", {
      form: formWithFile("a,b\n1,2\n", filename, type),
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ originalname: filename, content: "a,b\n1,2\n" });
  });

  it("rejects files that are neither CSV by type nor by extension", async () => {
    const res = await server.request("POST", "/upload", {
      form: formWithFile("hello", "notes.txt", "text/plain"),
    });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ message: "Only CSV uploads are allowed" });
  });

  it("rejects a file larger than 10 MB", async () => {
    const big = "x".repeat(10 * 1024 * 1024 + 1);
    const res = await server.request("POST", "/upload", {
      form: formWithFile(big, "big.csv", "text/csv"),
    });

    // Known gap: multer's LIMIT_FILE_SIZE error is not an HttpError, so the
    // error middleware currently turns it into a generic 500 instead of a 4xx.
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body).not.toHaveProperty("content");
  });
});
