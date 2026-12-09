import { jest, describe, it, expect } from "@jest/globals";
import type { NextFunction, Request, Response } from "express";
import { MulterError } from "multer";
import logger from "../../config/logger";
import { errorMiddleware } from "../error.middleware";
import { HttpError } from "../../utils/http";
import type { AnyMock } from "../../test/helpers";

function createRes() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res as unknown as Response & typeof res;
}

const req = {} as Request;
const next = (() => undefined) as NextFunction;

describe("errorMiddleware", () => {
  it("responds with the HttpError's status and message", () => {
    const res = createRes();

    errorMiddleware(new HttpError(409, "Email already exists"), req, res, next);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      status: "failure",
      message: "Email already exists",
      error: null,
    });
  });

  it("hides the message of unexpected errors behind a generic 500", () => {
    const res = createRes();
    const logSpy = jest.spyOn(logger, "error") as unknown as AnyMock;

    errorMiddleware(
      new Error("relation \"users\" does not exist"),
      req,
      res,
      next,
    );

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      status: "failure",
      message: "Internal server error",
      error: null,
    });
    expect(logSpy).toHaveBeenCalledWith(
      "Unhandled request error",
      expect.objectContaining({ error: 'relation "users" does not exist' }),
    );
  });

  it("maps an oversized upload to 413 without logging it as a server error", () => {
    const res = createRes();
    const logSpy = jest.spyOn(logger, "error") as unknown as AnyMock;

    errorMiddleware(new MulterError("LIMIT_FILE_SIZE", "file"), req, res, next);

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({
      status: "failure",
      message: "File is too large (max 10 MB)",
      error: null,
    });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("maps other upload errors to 400 with multer's message", () => {
    const res = createRes();

    errorMiddleware(
      new MulterError("LIMIT_UNEXPECTED_FILE", "attachment"),
      req,
      res,
      next,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      status: "failure",
      message: "Unexpected field",
      error: null,
    });
  });
});
