import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { Sequelize } from "sequelize";
import ProgramsModel from "../ProgramsModel";
import SessionModel from "../SessionModel";
import { runInTenant } from "../../../../test/helpers";

/**
 * BaseModel's hooks are what keep one tenant from reading or writing another
 * tenant's rows. These tests run the hooks directly; no database connection is
 * opened (Sequelize only connects on the first query).
 */
describe("BaseModel tenant scoping hooks", () => {
  let sequelize: Sequelize;

  beforeAll(() => {
    sequelize = new Sequelize("postgres://user:pass@127.0.0.1:1/unused", {
      logging: false,
    });
    ProgramsModel.initProgramsModel(sequelize);
    SessionModel.initSessionModel(sequelize);
  });

  afterAll(async () => {
    await sequelize.close();
  });

  const runHooks = (hook: string, ...args: unknown[]) =>
    (ProgramsModel as any).runHooks(hook, ...args) as Promise<void>;

  const inTenant = <T>(fn: () => T) => runInTenant("tenant-alpha", fn);

  describe.each([
    "beforeFind",
    "beforeFindAfterExpandIncludeAll",
    "beforeFindAfterOptions",
    "beforeCount",
    "beforeBulkUpdate",
  ])("%s", (hook) => {
    it("adds the current tenant to the where clause", async () => {
      const options: { where?: Record<string, unknown> } = {};

      await inTenant(() => runHooks(hook, options));

      expect(options.where).toEqual({ tenant_id: "tenant-alpha" });
    });

    it("keeps existing conditions", async () => {
      const options = { where: { program_id: "p1" } };

      await inTenant(() => runHooks(hook, options));

      expect(options.where).toEqual({
        program_id: "p1",
        tenant_id: "tenant-alpha",
      });
    });

    it("overrides a tenant_id supplied by the caller", async () => {
      const options = { where: { tenant_id: "tenant-beta" } };

      await inTenant(() => runHooks(hook, options));

      expect(options.where.tenant_id).toBe("tenant-alpha");
    });

    it("refuses to run without a tenant context", async () => {
      await expect(runHooks(hook, {})).rejects.toThrow(
        "Tenant ID is missing from the context",
      );
    });
  });

  describe.each(["beforeCreate", "beforeSave", "beforeUpdate", "beforeDestroy"])(
    "%s",
    (hook) => {
      it("fills in the tenant when the row has none", async () => {
        const row = ProgramsModel.build({ name: "Sleep" });

        await inTenant(() => runHooks(hook, row, {}));

        expect(row.tenant_id).toBe("tenant-alpha");
      });

      it("rejects a row that belongs to another tenant", async () => {
        const row = ProgramsModel.build({ tenant_id: "tenant-beta" });

        await expect(inTenant(() => runHooks(hook, row, {}))).rejects.toThrow(
          "Tenant ID mismatch",
        );
      });

      it("accepts a row from the current tenant", async () => {
        const row = ProgramsModel.build({ tenant_id: "tenant-alpha" });

        await expect(
          inTenant(() => runHooks(hook, row, {})),
        ).resolves.toBeUndefined();
      });
    },
  );

  it("beforeDestroy stamps deletedAt for the soft delete", async () => {
    const row = ProgramsModel.build({ tenant_id: "tenant-alpha" });

    await inTenant(() => runHooks("beforeDestroy", row, {}));

    expect(row.deletedAt).toBeInstanceOf(Date);
  });

  it("beforeRestore rejects a row from another tenant", async () => {
    const row = ProgramsModel.build({ tenant_id: "tenant-beta" });

    await expect(
      inTenant(() => runHooks("beforeRestore", row, {})),
    ).rejects.toThrow("Tenant ID mismatch");
  });

  it("beforeBulkCreate fills missing tenants and rejects foreign rows", async () => {
    const own = ProgramsModel.build({});
    const foreign = ProgramsModel.build({ tenant_id: "tenant-beta" });

    await inTenant(() => runHooks("beforeBulkCreate", [own], {}));
    expect(own.tenant_id).toBe("tenant-alpha");

    await expect(
      inTenant(() => runHooks("beforeBulkCreate", [own, foreign], {})),
    ).rejects.toThrow("Tenant ID mismatch");
  });

  it("beforeUpsert rejects values for another tenant", async () => {
    await expect(
      inTenant(() => runHooks("beforeUpsert", { tenant_id: "tenant-beta" }, {})),
    ).rejects.toThrow("Tenant ID mismatch");

    const values: Record<string, unknown> = {};
    await inTenant(() => runHooks("beforeUpsert", values, {}));
    expect(values.tenant_id).toBe("tenant-alpha");
  });

  it("applies the same hooks to every tenant model", async () => {
    const options: { where?: Record<string, unknown> } = {};

    await inTenant(() => (SessionModel as any).runHooks("beforeFind", options));

    expect(options.where).toEqual({ tenant_id: "tenant-alpha" });
  });

  it("is paranoid so deletes are soft deletes", () => {
    expect((ProgramsModel as any).options.paranoid).toBe(true);
    expect((SessionModel as any).options.paranoid).toBe(true);
  });
});
