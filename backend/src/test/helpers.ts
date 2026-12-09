import { jest } from "@jest/globals";
import express, { type Express, type Router } from "express";
import cookieParser from "cookie-parser";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { asyncLocalStorage } from "../utils/asyncstorage";
import { errorMiddleware } from "../middlewares/error.middleware";
import type { JwtUserPayload } from "../middlewares/auth.middleware";

/** A jest mock whose calls/arguments are typed loosely, for asserting on. */
export type AnyMock = jest.Mock<(...args: any[]) => any>;

/** Treats every public method of a mocked module default export as an AnyMock. */
export type MockedService<T> = { [K in keyof T]: AnyMock };

export const TENANT_ID = "tenant-alpha";
export const PROGRAM_ID = "11111111-1111-4111-8111-111111111111";
export const SESSION_ID = "22222222-2222-4222-8222-222222222222";
export const USER_ID = "33333333-3333-4333-8333-333333333333";

export const TEST_USER: JwtUserPayload = {
  userId: USER_ID,
  tenantId: TENANT_ID,
  userFullName: "Test User",
  userEmail: "test@example.com",
};

/** Runs `fn` inside an AsyncLocalStorage context, as a request would. */
export function runInTenant<T>(tenantId: string, fn: () => T): T {
  return asyncLocalStorage.run({ tenantId }, fn);
}

/** Runs `fn` inside an empty AsyncLocalStorage context (no tenant yet). */
export function runInEmptyContext<T>(fn: () => T): T {
  return asyncLocalStorage.run({}, fn);
}

export function createMockTransaction() {
  return {
    commit: jest.fn(async () => undefined),
    rollback: jest.fn(async () => undefined),
  };
}

/** Lets queued setImmediate / promise callbacks run. */
export async function flushAsync(rounds = 10) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Builds an app that mounts a single router the way routes/index.ts does,
 * but with a fake authenticated user instead of the auth + CSRF middlewares.
 */
export function createRouterTestApp(
  mountPath: string,
  router: Router,
  options: { user?: JwtUserPayload | null } = {},
): Express {
  const user = options.user === undefined ? TEST_USER : options.user;
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use((req, _res, next) => {
    if (user) {
      req.user = user;
    }
    asyncLocalStorage.run({ tenantId: user?.tenantId }, () => next());
  });
  app.use(mountPath, router);
  app.use(errorMiddleware);
  return app;
}

export type TestResponse = {
  status: number;
  body: any;
  headers: Headers;
};

type RequestOptions = {
  json?: unknown;
  form?: FormData;
  headers?: Record<string, string>;
};

/** Minimal HTTP client against an ephemeral server, using Node's fetch. */
export async function startTestServer(app: Express) {
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const request = async (
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<TestResponse> => {
    const headers: Record<string, string> = { ...options.headers };
    const init: RequestInit = { method, headers };
    if (options.json !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(options.json);
    } else if (options.form) {
      init.body = options.form;
    }

    const res = await fetch(`${baseUrl}${path}`, init);
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // non-JSON body; keep raw text
    }
    return { status: res.status, body, headers: res.headers };
  };

  const close = () =>
    new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    });

  return { request, close };
}

export type TestServer = Awaited<ReturnType<typeof startTestServer>>;
