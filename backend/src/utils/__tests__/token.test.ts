import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import jwt, { type JwtPayload } from "jsonwebtoken";
import {
  generateAlphaNumericToken,
  generateRefreshToken,
  getJwtSecret,
  getPasswordResetSecret,
  getRefreshTokenSecret,
  signJwt,
  signPasswordResetJwt,
  signRefreshJwt,
} from "../token";

const ENV_KEYS = [
  "JWT_SECRET",
  "REFRESH_TOKEN_SECRET",
  "PASSWORD_RESET_SECRET",
  "JWT_ACCESS_EXPIRES_IN",
  "JWT_REFRESH_EXPIRES_IN",
  "PASSWORD_RESET_EXPIRES_IN",
] as const;

describe("token utils", () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
    {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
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

  describe("generateAlphaNumericToken", () => {
    it("returns a token of the requested length using only alphanumerics", () => {
      const token = generateAlphaNumericToken(32);
      expect(token).toHaveLength(32);
      expect(token).toMatch(/^[A-Za-z0-9]+$/);
    });

    it("returns an empty string for length 0", () => {
      expect(generateAlphaNumericToken(0)).toBe("");
    });

    it("does not repeat tokens", () => {
      const tokens = new Set(
        Array.from({ length: 50 }, () => generateAlphaNumericToken(12)),
      );
      expect(tokens.size).toBe(50);
    });
  });

  describe("generateRefreshToken", () => {
    it("returns 48 random bytes as hex", () => {
      const token = generateRefreshToken();
      expect(token).toMatch(/^[0-9a-f]{96}$/);
      expect(generateRefreshToken()).not.toBe(token);
    });
  });

  describe("secrets", () => {
    it("fall back to local development secrets when unset", () => {
      expect(getJwtSecret()).toBe("local-development-jwt-secret");
      expect(getRefreshTokenSecret()).toBe("local-development-refresh-secret");
      expect(getPasswordResetSecret()).toBe("local-development-reset-secret");
    });

    it("read from the environment when set", () => {
      process.env.JWT_SECRET = "a";
      process.env.REFRESH_TOKEN_SECRET = "b";
      process.env.PASSWORD_RESET_SECRET = "c";

      expect(getJwtSecret()).toBe("a");
      expect(getRefreshTokenSecret()).toBe("b");
      expect(getPasswordResetSecret()).toBe("c");
    });

    it("are distinct from each other by default", () => {
      const secrets = new Set([
        getJwtSecret(),
        getRefreshTokenSecret(),
        getPasswordResetSecret(),
      ]);
      expect(secrets.size).toBe(3);
    });
  });

  describe("signJwt", () => {
    it("signs with the access secret and a 15 minute default expiry", () => {
      const token = signJwt({ userId: "u1", tenantId: "t1" });
      const decoded = jwt.verify(token, getJwtSecret()) as JwtPayload;

      expect(decoded).toMatchObject({ userId: "u1", tenantId: "t1" });
      expect(decoded.exp! - decoded.iat!).toBe(15 * 60);
    });

    it("honours JWT_ACCESS_EXPIRES_IN and an explicit expiry", () => {
      process.env.JWT_ACCESS_EXPIRES_IN = "1h";
      const fromEnv = jwt.decode(signJwt({})) as JwtPayload;
      expect(fromEnv.exp! - fromEnv.iat!).toBe(3600);

      const explicit = jwt.decode(signJwt({}, "30s")) as JwtPayload;
      expect(explicit.exp! - explicit.iat!).toBe(30);
    });

    it("cannot be verified with the refresh secret", () => {
      const token = signJwt({ userId: "u1" });
      expect(() => jwt.verify(token, getRefreshTokenSecret())).toThrow();
    });
  });

  describe("signRefreshJwt", () => {
    it("signs with the refresh secret and a 7 day default expiry", () => {
      const token = signRefreshJwt({ userId: "u1" });
      const decoded = jwt.verify(token, getRefreshTokenSecret()) as JwtPayload;

      expect(decoded.userId).toBe("u1");
      expect(decoded.exp! - decoded.iat!).toBe(7 * 24 * 60 * 60);
      expect(() => jwt.verify(token, getJwtSecret())).toThrow();
    });
  });

  describe("signPasswordResetJwt", () => {
    it("signs with the password reset secret and a 15 minute default expiry", () => {
      const token = signPasswordResetJwt({ email: "a@b.co" });
      const decoded = jwt.verify(
        token,
        getPasswordResetSecret(),
      ) as JwtPayload;

      expect(decoded.email).toBe("a@b.co");
      expect(decoded.exp! - decoded.iat!).toBe(15 * 60);
    });
  });
});
