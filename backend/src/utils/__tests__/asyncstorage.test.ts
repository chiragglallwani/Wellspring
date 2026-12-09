import { jest, describe, it, expect } from "@jest/globals";
import type { NextFunction, Request, Response } from "express";
import {
  asyncLocalStorage,
  asyncStorageMiddleware,
  getAsyncStorage,
  getTenantId,
  setAsyncStorage,
} from "../asyncstorage";

describe("asyncstorage", () => {
  it("setAsyncStorage throws outside of a context", () => {
    expect(() => setAsyncStorage({ tenantId: "t1" })).toThrow(
      "AsyncLocalStorage store not initialized",
    );
  });

  it("getAsyncStorage returns undefined outside of a context", () => {
    expect(getAsyncStorage()).toBeUndefined();
  });

  it("getTenantId throws when no tenant is set", () => {
    expect(() => getTenantId()).toThrow("Tenant ID is missing from the context");

    asyncLocalStorage.run({}, () => {
      expect(() => getTenantId()).toThrow(
        "Tenant ID is missing from the context",
      );
    });
  });

  it("setAsyncStorage merges values into the current store", () => {
    asyncLocalStorage.run({ existing: 1 }, () => {
      setAsyncStorage({ tenantId: "t1" });

      expect(getAsyncStorage()).toEqual({ existing: 1, tenantId: "t1" });
      expect(getTenantId()).toBe("t1");
    });
  });

  it("keeps concurrent contexts isolated from each other", async () => {
    const run = (tenantId: string, delayMs: number) =>
      asyncLocalStorage.run({}, async () => {
        setAsyncStorage({ tenantId });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return getTenantId();
      });

    const results = await Promise.all([
      run("tenant-a", 20),
      run("tenant-b", 5),
      run("tenant-c", 10),
    ]);

    expect(results).toEqual(["tenant-a", "tenant-b", "tenant-c"]);
  });

  it("asyncStorageMiddleware calls next inside a fresh, empty store", () => {
    let storeInsideNext: unknown;
    let tenantSetInsideNext: string | undefined;
    const next = jest.fn(() => {
      storeInsideNext = { ...getAsyncStorage() };
      setAsyncStorage({ tenantId: "t1" });
      tenantSetInsideNext = getTenantId();
    }) as unknown as NextFunction;

    asyncStorageMiddleware({} as Request, {} as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(storeInsideNext).toEqual({});
    expect(tenantSetInsideNext).toBe("t1");
    // The store does not leak outside of the request.
    expect(getAsyncStorage()).toBeUndefined();
  });
});
