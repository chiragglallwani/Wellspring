import { describe, it, expect } from "@jest/globals";
import { buildPasswordResetOtpEmail } from "../templates/passwordResetOtp";

describe("buildPasswordResetOtpEmail", () => {
  const email = buildPasswordResetOtpEmail({ otp: "042317", expiresMinutes: 15 });

  it("has a fixed subject", () => {
    expect(email.subject).toBe("Your Wellspring password reset code");
  });

  it("includes the code and expiry in the plain-text body", () => {
    expect(email.text).toContain("Your verification code is: 042317");
    expect(email.text).toContain("This code expires in 15 minutes.");
  });

  it("includes the code (with leading zeros) and expiry in the HTML body", () => {
    expect(email.html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(email.html).toContain(">042317<");
    expect(email.html).toContain("<strong>15 minutes</strong>");
    expect(email.html).toContain(
      "<title>Your Wellspring password reset code</title>",
    );
  });
});
