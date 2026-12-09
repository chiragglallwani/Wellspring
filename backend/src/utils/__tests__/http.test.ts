import { describe, it, expect } from "@jest/globals";
import { HttpError, getPagination } from "../http";

describe("HttpError", () => {
  it("carries the status code and message and is a real Error", () => {
    const error = new HttpError(404, "Program not found");

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.statusCode).toBe(404);
    expect(error.message).toBe("Program not found");
  });
});

describe("getPagination", () => {
  it("defaults to page 1, limit 10", () => {
    expect(getPagination({})).toEqual({ page: 1, limit: 10, offset: 0 });
  });

  it("computes the offset from page and limit", () => {
    expect(getPagination({ page: "3", limit: "20" })).toEqual({
      page: 3,
      limit: 20,
      offset: 40,
    });
  });

  it("clamps the limit to 100", () => {
    expect(getPagination({ limit: "500" }).limit).toBe(100);
  });

  it("clamps page and limit to at least 1", () => {
    expect(getPagination({ page: "-4", limit: "0" })).toEqual({
      page: 1,
      limit: 1,
      offset: 0,
    });
  });
});
