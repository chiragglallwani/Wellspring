import { jest, describe, it, expect } from "@jest/globals";
import type { NextFunction, Request, Response } from "express";
import { csrfMiddleware } from "../csrf.middleware";

function createRes() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res as unknown as Response & typeof res;
}

function run(
  header: string | string[] | undefined,
  cookie: string | undefined,
) {
  const req = {
    headers: header === undefined ? {} : { csrf_token: header },
    cookies: cookie === undefined ? {} : { csrf_token: cookie },
  } as unknown as Request;
  const res = createRes();
  const next = jest.fn() as unknown as NextFunction;

  csrfMiddleware(req, res, next);
  return { res, next };
}

describe("csrfMiddleware", () => {
  it("calls next when the header matches the cookie", () => {
    const { res, next } = run("abc123", "abc123");

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it("uses the first value when the header is sent more than once", () => {
    const { next } = run(["abc123", "other"], "abc123");

    expect(next).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["header is missing", undefined, "abc123"],
    ["cookie is missing", "abc123", undefined],
    ["both are missing", undefined, undefined],
    ["header and cookie differ", "abc123", "xyz789"],
    ["both are empty strings", "", ""],
  ])("returns 401 when the %s", (_label, header, cookie) => {
    const { res, next } = run(header, cookie);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      status: "unauthorized",
      message: "Your session could not be verified. Please sign in again.",
      error: null,
    });
  });

  it("returns 401 when cookie-parser has not populated req.cookies", () => {
    const req = { headers: { csrf_token: "abc" } } as unknown as Request;
    const res = createRes();
    const next = jest.fn() as unknown as NextFunction;

    csrfMiddleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });
});
