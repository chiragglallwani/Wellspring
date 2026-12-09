import { jest, describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { Umzug, SequelizeStorage } from "umzug";
import { Sequelize } from "sequelize";
import migrationService from "../migration.service";
import type { AnyMock } from "../../test/helpers";

jest.mock("umzug", () => ({
  Umzug: jest.fn(),
  SequelizeStorage: jest.fn(),
}));

jest.mock("sequelize", () => ({
  Sequelize: jest.fn(),
}));

const UmzugMock = Umzug as unknown as AnyMock;
const SequelizeStorageMock = SequelizeStorage as unknown as AnyMock;
const SequelizeMock = Sequelize as unknown as AnyMock;

const ENV_KEYS = [
  "DATABASE_NAME",
  "DATABASE_USER",
  "DATABASE_PASSWORD",
  "DATABASE_HOST",
  "DATABASE_PORT",
  "NODE_ENV",
] as const;

function fakeConnection() {
  return {
    authenticate: jest.fn(async (..._args: any[]) => undefined),
    close: jest.fn(async (..._args: any[]) => undefined),
    getQueryInterface: jest.fn(() => ({ queryInterface: true })),
  };
}

describe("MigrationService", () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
    {};
  let up: AnyMock;
  let calls: string[];

  beforeEach(() => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    Object.assign(process.env, {
      DATABASE_NAME: "wellspring",
      DATABASE_USER: "ws_user",
      DATABASE_PASSWORD: "ws_pass",
      DATABASE_HOST: "postgres",
      DATABASE_PORT: "5432",
      NODE_ENV: "local",
    });

    calls = [];
    up = jest.fn(async () => {
      calls.push("up");
    });
    UmzugMock.mockImplementation(() => ({ up }));
    SequelizeStorageMock.mockImplementation(() => ({ storage: true }));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  describe("createUmzug", () => {
    it.each([
      ["schema", "src/database/migrations/schema/*.ts"],
      ["wellspring", "src/database/migrations/system/*.ts"],
    ] as const)("uses the %s migrations folder", (type, glob) => {
      const connection = fakeConnection();

      migrationService.createUmzug(connection as any, type);

      const [options] = UmzugMock.mock.calls[0]!;
      expect(options.migrations).toEqual({ glob, cwd: process.cwd() });
      expect(options.context).toEqual({ queryInterface: true });
      expect(SequelizeStorageMock).toHaveBeenCalledWith({
        sequelize: connection,
      });
    });
  });

  describe("initializePublicSchemaConnection", () => {
    it("connects with the configured database settings", async () => {
      const connection = fakeConnection();
      SequelizeMock.mockImplementation(() => connection);

      await migrationService.initializePublicSchemaConnection();

      const [name, user, password, options] = SequelizeMock.mock.calls[0]!;
      expect([name, user, password]).toEqual([
        "wellspring",
        "ws_user",
        "ws_pass",
      ]);
      expect(options).toMatchObject({
        dialect: "postgres",
        host: "postgres",
        port: 5432,
        ssl: false,
      });
      expect(connection.authenticate).toHaveBeenCalled();
    });

    it("enables SSL outside of local development", async () => {
      process.env.NODE_ENV = "production";
      SequelizeMock.mockImplementation(() => fakeConnection());

      await migrationService.initializePublicSchemaConnection();

      const [, , , options] = SequelizeMock.mock.calls[0]!;
      expect(options.ssl).toBe(true);
    });

    it("rethrows when the database cannot be reached", async () => {
      const connection = fakeConnection();
      connection.authenticate.mockRejectedValue(new Error("ECONNREFUSED"));
      SequelizeMock.mockImplementation(() => connection);

      await expect(
        migrationService.initializePublicSchemaConnection(),
      ).rejects.toThrow("ECONNREFUSED");
    });
  });

  describe("runSchemaMigrations", () => {
    it("connects, applies schema migrations, then closes the connection", async () => {
      const connection = fakeConnection();
      connection.authenticate.mockImplementation(async () => {
        calls.push("authenticate");
      });
      connection.close.mockImplementation(async () => {
        calls.push("close");
      });
      SequelizeMock.mockImplementation(() => connection);

      await migrationService.runSchemaMigrations();

      expect(calls).toEqual(["authenticate", "up", "close"]);
      const [options] = UmzugMock.mock.calls[0]!;
      expect(options.migrations.glob).toBe(
        "src/database/migrations/schema/*.ts",
      );
    });

    it("does not run migrations when the connection fails", async () => {
      const connection = fakeConnection();
      connection.authenticate.mockRejectedValue(new Error("auth failed"));
      SequelizeMock.mockImplementation(() => connection);

      await expect(migrationService.runSchemaMigrations()).rejects.toThrow(
        "auth failed",
      );
      expect(up).not.toHaveBeenCalled();
    });
  });

  describe("runSystemMigrations", () => {
    it("applies system migrations on the connection it was given and leaves it open", async () => {
      const connection = fakeConnection();
      migrationService.setConnection(connection as any);

      await migrationService.runSystemMigrations();

      expect(SequelizeMock).not.toHaveBeenCalled();
      expect(SequelizeStorageMock).toHaveBeenCalledWith({
        sequelize: connection,
      });
      const [options] = UmzugMock.mock.calls[0]!;
      expect(options.migrations.glob).toBe(
        "src/database/migrations/system/*.ts",
      );
      expect(up).toHaveBeenCalled();
      expect(connection.close).not.toHaveBeenCalled();
    });
  });
});
