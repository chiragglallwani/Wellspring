import { jest, describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import type { AnyMock } from "../../../test/helpers";

const ENV_KEYS = [
  "S3_BUCKET",
  "S3_ENDPOINT",
  "S3_PUBLIC_ENDPOINT",
  "S3_FORCE_PATH_STYLE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_REGION",
  "MINIO_ROOT_USER",
  "MINIO_ROOT_PASSWORD",
  "NODE_ENV",
] as const;

const PROGRAM_ID = "11111111-1111-4111-8111-111111111111";
const PREFIX = `tenants/tenant-alpha/programs/${PROGRAM_ID}/sessions/`;

/**
 * The service is a singleton that caches clients and bucket state, so each
 * test loads a fresh copy (and the matching asyncstorage / AWS SDK modules).
 */
function load() {
  let loaded!: {
    s3Service: typeof import("../s3.service").default;
    S3Client: typeof import("@aws-sdk/client-s3").S3Client;
    asyncLocalStorage: typeof import("../../../utils/asyncstorage").asyncLocalStorage;
  };
  jest.isolateModules(() => {
    require("../../../config/logger").default.silent = true;
    loaded = {
      s3Service: require("../s3.service").default,
      S3Client: require("@aws-sdk/client-s3").S3Client,
      asyncLocalStorage: require("../../../utils/asyncstorage").asyncLocalStorage,
    };
  });
  const send = jest.spyOn(loaded.S3Client.prototype, "send") as unknown as AnyMock;
  const inTenant = <T>(fn: () => T): T =>
    loaded.asyncLocalStorage.run({ tenantId: "tenant-alpha" }, fn);
  return { ...loaded, send, inTenant };
}

function notFound() {
  return Object.assign(new Error("NotFound"), {
    name: "NotFound",
    $metadata: { httpStatusCode: 404 },
  });
}

const commandName = (call: unknown[]) =>
  (call[0] as { constructor: { name: string } }).constructor.name;

describe("S3Service", () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
    {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.S3_BUCKET = "wellspring-media";
    process.env.S3_ENDPOINT = "http://minio:9000";
    process.env.S3_PUBLIC_ENDPOINT = "http://localhost:9000";
    process.env.AWS_ACCESS_KEY_ID = "minio";
    process.env.AWS_SECRET_ACCESS_KEY = "minio12345";
    process.env.AWS_REGION = "us-east-1";
    process.env.NODE_ENV = "test";
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  });

  describe("sanitizeFilename", () => {
    it("keeps only the base name", () => {
      const { s3Service } = load();
      expect(s3Service.sanitizeFilename(" a/b/intro.mp3 ")).toBe("intro.mp3");
      expect(s3Service.sanitizeFilename("../../etc/passwd")).toBe("passwd");
    });

    it.each(["", "   ", ".", "..", "a/..", "evil..mp3"])(
      "rejects %p",
      (name) => {
        const { s3Service } = load();
        expect(() => s3Service.sanitizeFilename(name)).toThrow(
          expect.objectContaining({ statusCode: 400, message: "Invalid filename" }),
        );
      },
    );
  });

  describe("buildSessionObjectKey", () => {
    it("scopes the key to the current tenant and program", () => {
      const { s3Service, inTenant } = load();

      expect(
        inTenant(() =>
          s3Service.buildSessionObjectKey(PROGRAM_ID, "nested/intro.mp3"),
        ),
      ).toBe(`${PREFIX}intro.mp3`);
    });

    it("refuses to build a key outside of a tenant context", () => {
      const { s3Service } = load();

      expect(() =>
        s3Service.buildSessionObjectKey(PROGRAM_ID, "intro.mp3"),
      ).toThrow("Tenant ID is missing from the context");
    });
  });

  describe("validateSessionMediaObjectKey", () => {
    it.each([
      [
        "another tenant's key",
        `tenants/tenant-beta/programs/${PROGRAM_ID}/sessions/intro.mp3`,
        "media path does not match this tenant and program",
      ],
      [
        "another program's key",
        "tenants/tenant-alpha/programs/other/sessions/intro.mp3",
        "media path does not match this tenant and program",
      ],
      ["a key with no filename", PREFIX, "Invalid object key"],
      ["a nested key", `${PREFIX}sub/intro.mp3`, "Invalid object key"],
      ["a traversal key", `${PREFIX}..`, "Invalid object key"],
    ])("rejects %s without calling storage", async (_label, key, message) => {
      const { s3Service, send, inTenant } = load();

      await expect(
        inTenant(() =>
          s3Service.validateSessionMediaObjectKey(PROGRAM_ID, key),
        ),
      ).rejects.toMatchObject({ statusCode: 400, message });
      expect(send).not.toHaveBeenCalled();
    });

    it("rejects a key whose object has not been uploaded", async () => {
      const { s3Service, send, inTenant } = load();
      send.mockRejectedValue(notFound());

      await expect(
        inTenant(() =>
          s3Service.validateSessionMediaObjectKey(
            PROGRAM_ID,
            `${PREFIX}intro.mp3`,
          ),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        message:
          "Media object not found in storage; complete the upload before creating the session",
      });
    });

    it("accepts an uploaded object in the tenant's program folder", async () => {
      const { s3Service, send, inTenant } = load();
      send.mockResolvedValue({});

      await expect(
        inTenant(() =>
          s3Service.validateSessionMediaObjectKey(
            PROGRAM_ID,
            ` ${PREFIX}intro.mp3 `,
          ),
        ),
      ).resolves.toBeUndefined();

      const [command] = send.mock.calls[0]!;
      expect(commandName(send.mock.calls[0]!)).toBe("HeadObjectCommand");
      expect((command as any).input).toEqual({
        Bucket: "wellspring-media",
        Key: `${PREFIX}intro.mp3`,
      });
    });
  });

  describe("objectExists", () => {
    it("returns true when HEAD succeeds", async () => {
      const { s3Service, send } = load();
      send.mockResolvedValue({});

      await expect(s3Service.objectExists("k")).resolves.toBe(true);
    });

    it.each([
      ["NotFound", { name: "NotFound" }],
      ["NoSuchKey", { name: "NoSuchKey" }],
      ["a 404 status", { name: "Unknown", $metadata: { httpStatusCode: 404 } }],
    ])("returns false for %s", async (_label, error) => {
      const { s3Service, send } = load();
      send.mockRejectedValue(Object.assign(new Error("x"), error));

      await expect(s3Service.objectExists("k")).resolves.toBe(false);
    });

    it("rethrows other storage errors", async () => {
      const { s3Service, send } = load();
      send.mockRejectedValue(
        Object.assign(new Error("Access Denied"), {
          name: "AccessDenied",
          $metadata: { httpStatusCode: 403 },
        }),
      );

      await expect(s3Service.objectExists("k")).rejects.toThrow("Access Denied");
    });
  });

  describe("configuration", () => {
    it("fails with 500 when S3_BUCKET is missing", async () => {
      delete process.env.S3_BUCKET;
      const { s3Service } = load();

      await expect(s3Service.objectExists("k")).rejects.toMatchObject({
        statusCode: 500,
        message: "S3_BUCKET is not configured",
      });
    });

    it("fails with 500 when credentials are missing", async () => {
      delete process.env.AWS_ACCESS_KEY_ID;
      delete process.env.AWS_SECRET_ACCESS_KEY;
      const { s3Service } = load();

      await expect(s3Service.objectExists("k")).rejects.toMatchObject({
        statusCode: 500,
      });
    });

    it("falls back to MinIO root credentials", async () => {
      delete process.env.AWS_ACCESS_KEY_ID;
      delete process.env.AWS_SECRET_ACCESS_KEY;
      process.env.MINIO_ROOT_USER = "root";
      process.env.MINIO_ROOT_PASSWORD = "rootpass";
      const { s3Service, send } = load();
      send.mockResolvedValue({});

      await expect(s3Service.objectExists("k")).resolves.toBe(true);
    });

    it("requires S3_ENDPOINT outside of local development", async () => {
      delete process.env.S3_ENDPOINT;
      const { s3Service } = load();

      await expect(s3Service.objectExists("k")).rejects.toMatchObject({
        statusCode: 500,
        message:
          "S3_ENDPOINT is not configured (required for MinIO / S3-compatible storage)",
      });
    });
  });

  describe("getPresignedPutUrl", () => {
    it("signs a PUT for the tenant-scoped key against the public endpoint", async () => {
      const { s3Service, send, inTenant } = load();
      send.mockResolvedValue({});

      const result = await inTenant(() =>
        s3Service.getPresignedPutUrl(PROGRAM_ID, "intro.mp3", {
          contentType: "audio/mpeg",
        }),
      );

      expect(result.key).toBe(`${PREFIX}intro.mp3`);
      expect(result.expiresIn).toBe(3600);
      const url = new URL(result.url);
      expect(url.host).toBe("localhost:9000");
      expect(url.pathname).toBe(`/wellspring-media/${PREFIX}intro.mp3`);
      expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
      expect(url.searchParams.get("X-Amz-Signature")).toBeTruthy();
      expect(send.mock.calls.map(commandName)).toEqual(["HeadBucketCommand"]);
    });

    it("defaults the browser host to localhost when the endpoint is the docker hostname", async () => {
      delete process.env.S3_PUBLIC_ENDPOINT;
      const { s3Service, send, inTenant } = load();
      send.mockResolvedValue({});

      const result = await inTenant(() =>
        s3Service.getPresignedPutUrl(PROGRAM_ID, "intro.mp3"),
      );

      expect(new URL(result.url).host).toBe("localhost:9000");
    });

    it("only checks the bucket once", async () => {
      const { s3Service, send, inTenant } = load();
      send.mockResolvedValue({});

      await inTenant(() => s3Service.getPresignedPutUrl(PROGRAM_ID, "a.mp3"));
      await inTenant(() => s3Service.getPresignedPutUrl(PROGRAM_ID, "b.mp3"));

      expect(send).toHaveBeenCalledTimes(1);
    });

    it("fails with 500 when the bucket is not reachable outside local", async () => {
      const { s3Service, send, inTenant } = load();
      send.mockRejectedValue(new Error("connect ECONNREFUSED"));

      await expect(
        inTenant(() => s3Service.getPresignedPutUrl(PROGRAM_ID, "intro.mp3")),
      ).rejects.toMatchObject({
        statusCode: 500,
        message: "Storage bucket is not accessible",
      });
    });

    it("creates a missing bucket in local development", async () => {
      process.env.NODE_ENV = "local";
      const { s3Service, send, inTenant } = load();
      send.mockRejectedValueOnce(notFound()).mockResolvedValue({});

      await inTenant(() => s3Service.getPresignedPutUrl(PROGRAM_ID, "intro.mp3"));

      expect(send.mock.calls.map(commandName)).toEqual([
        "HeadBucketCommand",
        "CreateBucketCommand",
      ]);
    });
  });

  describe("getMediaPlaybackUrl", () => {
    it("signs an inline GET for the tenant-scoped key", async () => {
      const { s3Service, send, inTenant } = load();
      send.mockResolvedValue({});

      const result = await inTenant(() =>
        s3Service.getMediaPlaybackUrl(PROGRAM_ID, "intro.mp3", {
          expiresInSeconds: 120,
        }),
      );

      const url = new URL(result.url);
      expect(result.key).toBe(`${PREFIX}intro.mp3`);
      expect(result.expiresIn).toBe(120);
      expect(url.host).toBe("localhost:9000");
      expect(url.searchParams.get("response-content-disposition")).toBe(
        "inline",
      );
      expect(url.searchParams.get("X-Amz-Expires")).toBe("120");
    });

    it("rejects a filename that tries to escape the sessions folder", async () => {
      const { s3Service, send, inTenant } = load();
      send.mockResolvedValue({});

      await expect(
        inTenant(() => s3Service.getMediaPlaybackUrl(PROGRAM_ID, "..")),
      ).rejects.toMatchObject({ statusCode: 400 });
    });
  });
});
