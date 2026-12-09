import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import SessionModel from "../../../database/models/tenant/SessionModel";
import ProgramsModel from "../../../database/models/tenant/ProgramsModel";
import s3Service from "../../storage/s3.service";
import clientKeyAvailabilityService from "../clientKeyAvailability.service";
import { HttpError } from "../../../utils/http";
import uploadService from "../upload.service";
import { PROGRAM_ID, runInTenant } from "../../../test/helpers";
import type { AnyMock } from "../../../test/helpers";

jest.mock("../../../database/models/tenant/SessionModel", () => ({
  __esModule: true,
  default: { create: jest.fn() },
}));

jest.mock("../../../database/models/tenant/ProgramsModel", () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));

jest.mock("../../storage/s3.service", () => ({
  __esModule: true,
  default: {
    buildSessionObjectKey: jest.fn(),
    objectExists: jest.fn(),
    validateSessionMediaObjectKey: jest.fn(),
    getPresignedPutUrl: jest.fn(),
    getMediaPlaybackUrl: jest.fn(),
  },
}));

jest.mock("../clientKeyAvailability.service", () => ({
  __esModule: true,
  default: {
    findTakenClientKeys: jest.fn(),
    assertClientKeyAvailable: jest.fn(),
  },
}));

const mocked = {
  sessionCreate: SessionModel.create as unknown as AnyMock,
  programFindOne: ProgramsModel.findOne as unknown as AnyMock,
  buildKey: s3Service.buildSessionObjectKey as unknown as AnyMock,
  objectExists: s3Service.objectExists as unknown as AnyMock,
  validateKey: s3Service.validateSessionMediaObjectKey as unknown as AnyMock,
  presignPut: s3Service.getPresignedPutUrl as unknown as AnyMock,
  playbackUrl: s3Service.getMediaPlaybackUrl as unknown as AnyMock,
  findTaken:
    clientKeyAvailabilityService.findTakenClientKeys as unknown as AnyMock,
  assertKey:
    clientKeyAvailabilityService.assertClientKeyAvailable as unknown as AnyMock,
};

const keyFor = (filename: string) =>
  `tenants/tenant-alpha/programs/${PROGRAM_ID}/sessions/${filename}`;

/** Simulates a bucket that holds exactly these filenames. */
function storageContains(...filenames: string[]) {
  const keys = new Set(filenames.map(keyFor));
  mocked.objectExists.mockImplementation(async (key: string) => keys.has(key));
}

const inTenant = <T>(fn: () => Promise<T>) => runInTenant("tenant-alpha", fn);

const HEADER = "client_key,type,title,duration,instructor_name,tags,ordered_position";

function csv(...lines: string[]) {
  return Buffer.from([HEADER, ...lines].join("\n"));
}

beforeEach(() => {
  mocked.programFindOne.mockResolvedValue({ program_id: PROGRAM_ID });
  mocked.findTaken.mockResolvedValue([]);
  mocked.buildKey.mockImplementation((_programId: string, filename: string) =>
    keyFor(filename),
  );
  mocked.validateKey.mockResolvedValue(undefined);
  mocked.sessionCreate.mockResolvedValue({});
  storageContains();
});

describe("UploadService.bulkLinkSessionMediaFromCsv", () => {
  const importCsv = (buffer: Buffer, options?: Parameters<typeof uploadService.bulkLinkSessionMediaFromCsv>[2]) =>
    inTenant(() =>
      uploadService.bulkLinkSessionMediaFromCsv(PROGRAM_ID, buffer, options),
    );

  it("rejects a CSV that cannot be parsed", async () => {
    const broken = Buffer.from('client_key,title\n"unterminated,row\n');

    await expect(importCsv(broken)).rejects.toMatchObject({
      statusCode: 400,
      message: "Invalid CSV file",
    });
    expect(mocked.programFindOne).not.toHaveBeenCalled();
  });

  it("creates a session per valid row with the resolved media key", async () => {
    storageContains("intro.mp3", "body-scan.mp4");

    const result = await importCsv(
      csv(
        'intro,Audio,Intro,300,Sam,"calm, sleep ,",2',
        "body-scan,video,Body Scan,600,Lee,,",
      ),
    );

    expect(result).toEqual({
      processed: 2,
      skipped: 0,
      failed: 0,
      failures: [],
      totalRows: 2,
    });
    expect(mocked.sessionCreate).toHaveBeenNthCalledWith(1, {
      tenant_id: "tenant-alpha",
      program_id: PROGRAM_ID,
      client_key: "intro",
      type: "audio",
      title: "Intro",
      duration: 300,
      ordered_position: 2,
      instructor_name: "Sam",
      tags: ["calm", "sleep"],
      media_file_path: keyFor("intro.mp3"),
    });
    expect(mocked.sessionCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        client_key: "body-scan",
        type: "video",
        tags: [],
        // ordered_position defaults to the row's index when omitted
        ordered_position: 1,
        media_file_path: keyFor("body-scan.mp4"),
      }),
    );
    expect(mocked.validateKey).toHaveBeenCalledWith(
      PROGRAM_ID,
      keyFor("intro.mp3"),
    );
  });

  it("uses the client_key as the filename when it already has an extension", async () => {
    storageContains("intro.m4a");

    await importCsv(csv("intro.m4a,audio,Intro,300,Sam,,"));

    expect(mocked.objectExists).toHaveBeenCalledTimes(1);
    expect(mocked.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({ media_file_path: keyFor("intro.m4a") }),
    );
  });

  it("accepts header aliases regardless of case and spacing", async () => {
    storageContains("intro.mp3");
    const buffer = Buffer.from(
      "Client Key,TYPE,Title,Duration,Instructor Name,Ordered Position\n" +
        "intro,audio,Intro,300,Sam,4\n",
    );

    const result = await importCsv(buffer);

    expect(result.processed).toBe(1);
    expect(mocked.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        client_key: "intro",
        instructor_name: "Sam",
        ordered_position: 4,
      }),
    );
  });

  it("skips client keys that already have a session", async () => {
    storageContains("intro.mp3", "new.mp3");
    mocked.findTaken.mockResolvedValue(["intro"]);

    const result = await importCsv(
      csv("intro,audio,Intro,300,Sam,,", "new,audio,New,300,Sam,,"),
    );

    expect(mocked.findTaken).toHaveBeenCalledWith(PROGRAM_ID, ["intro", "new"]);
    expect(result).toMatchObject({ processed: 1, skipped: 1, failed: 0 });
    expect(mocked.sessionCreate).toHaveBeenCalledTimes(1);
    expect(mocked.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({ client_key: "new" }),
    );
  });

  it("reports each invalid row with its CSV line number and keeps going", async () => {
    storageContains("ok.mp3");
    const longKey = "k".repeat(256);

    const result = await importCsv(
      csv(
        ",audio,No Key,300,Sam,,", // line 2: missing client_key
        "bad-type,podcast,Bad Type,300,Sam,,", // line 3
        "zero,audio,Zero,0,Sam,,", // line 4
        "fraction,audio,Fraction,1.5,Sam,,", // line 5
        "negative,audio,Negative,300,Sam,,-1", // line 6
        `${longKey},audio,Long,300,Sam,,`, // line 7
        "no-media,audio,No Media,300,Sam,,", // line 8
        "ok,audio,OK,300,Sam,,", // line 9
      ),
    );

    expect(result.processed).toBe(1);
    expect(result.failed).toBe(7);
    expect(result.totalRows).toBe(8);
    expect(
      result.failures.map(({ rowNumber, reason }) => [rowNumber, reason]),
    ).toEqual([
      [2, expect.stringContaining("Missing required column")],
      [3, "type must be audio or video"],
      [4, expect.stringContaining("duration must be a positive integer")],
      [5, expect.stringContaining("duration must be a positive integer")],
      [6, expect.stringContaining("ordered_position must be a non-negative")],
      [7, "client_key exceeds 255 characters"],
      [8, 'No uploaded media found for client_key "no-media" in this program'],
    ]);
    expect(result.failures[1]).toMatchObject({
      client_key: "bad-type",
      title: "Bad Type",
    });
    expect(mocked.sessionCreate).toHaveBeenCalledTimes(1);
  });

  it("reports the storage error when the found object fails validation", async () => {
    storageContains("intro.mp3");
    mocked.validateKey.mockRejectedValue(
      new HttpError(400, "media path does not match this tenant and program"),
    );

    const result = await importCsv(csv("intro,audio,Intro,300,Sam,,"));

    expect(result.failures).toEqual([
      expect.objectContaining({
        rowNumber: 2,
        reason: "media path does not match this tenant and program",
      }),
    ]);
  });

  it("records a failure when the database insert fails", async () => {
    storageContains("intro.mp3", "next.mp3");
    mocked.sessionCreate
      .mockRejectedValueOnce(new Error("unique violation"))
      .mockResolvedValueOnce({});

    const result = await importCsv(
      csv("intro,audio,Intro,300,Sam,,", "next,audio,Next,300,Sam,,"),
    );

    expect(result).toMatchObject({ processed: 1, failed: 1 });
    expect(result.failures[0]).toMatchObject({
      rowNumber: 2,
      reason: "Database create/update failed",
      client_key: "intro",
    });
  });

  it("reports progress before the first row and after every row", async () => {
    storageContains("a.mp3");
    mocked.findTaken.mockResolvedValue(["b"]);
    const onProgress = jest.fn(async (..._args: any[]) => undefined);

    await importCsv(
      csv(
        "a,audio,A,300,Sam,,",
        "b,audio,B,300,Sam,,",
        "c,podcast,C,300,Sam,,",
      ),
      { onProgress },
    );

    expect(onProgress.mock.calls.map(([progress]) => progress)).toEqual([
      { totalRows: 3, processed: 0, failed: 0, skipped: 0 },
      { totalRows: 3, processed: 1, failed: 0, skipped: 0 },
      { totalRows: 3, processed: 1, failed: 0, skipped: 1 },
      { totalRows: 3, processed: 1, failed: 1, skipped: 1 },
    ]);
  });

  it("handles a CSV with only a header", async () => {
    const result = await importCsv(csv());

    expect(result).toEqual({
      processed: 0,
      skipped: 0,
      failed: 0,
      failures: [],
      totalRows: 0,
    });
  });
});

describe("UploadService.bulkLinkSessionMediaFromCsvResponse", () => {
  it("wraps the import result in a success response", async () => {
    storageContains("intro.mp3");

    const result = await inTenant(() =>
      uploadService.bulkLinkSessionMediaFromCsvResponse(
        PROGRAM_ID,
        csv("intro,audio,Intro,300,Sam,,"),
      ),
    );

    expect(result).toEqual({
      status: "success",
      message: "Bulk session import completed",
      data: { processed: 1, skipped: 0, failed: 0, failures: [] },
    });
  });
});

describe("UploadService.getPresignedUploadForSession", () => {
  beforeEach(() => {
    mocked.presignPut.mockImplementation(
      async (_programId: string, filename: string) => ({
        url: `http://localhost:9000/signed/${filename}`,
        key: keyFor(filename),
        expiresIn: 3600,
      }),
    );
    mocked.assertKey.mockResolvedValue(undefined);
  });

  it("stores the upload under the client key plus the original extension", async () => {
    const result = await inTenant(() =>
      uploadService.getPresignedUploadForSession({
        programId: PROGRAM_ID,
        filename: "My Recording.MP3",
        clientKey: " intro ",
        contentType: "audio/mpeg",
      }),
    );

    expect(mocked.assertKey).toHaveBeenCalledWith(PROGRAM_ID, "intro");
    expect(mocked.presignPut).toHaveBeenCalledWith(PROGRAM_ID, "intro.MP3", {
      contentType: "audio/mpeg",
    });
    expect(result).toEqual({
      status: "success",
      message: "Presigned upload URL generated",
      data: {
        presignedUploadUrl: "http://localhost:9000/signed/intro.MP3",
        key: keyFor("intro.MP3"),
        expiresIn: 3600,
      },
    });
  });

  it("does not double the extension when the client key already has it", async () => {
    await inTenant(() =>
      uploadService.getPresignedUploadForSession({
        programId: PROGRAM_ID,
        filename: "recording.mp3",
        clientKey: "intro.mp3",
      }),
    );

    expect(mocked.presignPut).toHaveBeenCalledWith(PROGRAM_ID, "intro.mp3", {});
  });

  it("keeps the original filename and skips the key check without a client key", async () => {
    await inTenant(() =>
      uploadService.getPresignedUploadForSession({
        programId: PROGRAM_ID,
        filename: "recording.mp3",
        contentType: "",
      }),
    );

    expect(mocked.assertKey).not.toHaveBeenCalled();
    expect(mocked.presignPut).toHaveBeenCalledWith(
      PROGRAM_ID,
      "recording.mp3",
      {},
    );
  });

  it("does not issue a URL when the client key is taken", async () => {
    mocked.assertKey.mockRejectedValue(new HttpError(409, "taken"));

    await expect(
      inTenant(() =>
        uploadService.getPresignedUploadForSession({
          programId: PROGRAM_ID,
          filename: "recording.mp3",
          clientKey: "intro",
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(mocked.presignPut).not.toHaveBeenCalled();
  });
});

describe("UploadService.getSessionMediaPlaybackUrl", () => {
  it("returns the presigned playback URL", async () => {
    mocked.playbackUrl.mockResolvedValue({
      url: "http://localhost:9000/play",
      key: keyFor("intro.mp3"),
      expiresIn: 3600,
    });

    const result = await inTenant(() =>
      uploadService.getSessionMediaPlaybackUrl({
        programId: PROGRAM_ID,
        filename: "intro.mp3",
      }),
    );

    expect(mocked.playbackUrl).toHaveBeenCalledWith(PROGRAM_ID, "intro.mp3");
    expect(result.data).toEqual({
      mediaPlaybackUrl: "http://localhost:9000/play",
      key: keyFor("intro.mp3"),
      expiresIn: 3600,
    });
  });
});

describe("UploadService.findExistingClientKeys", () => {
  it("returns the keys that are already taken", async () => {
    mocked.findTaken.mockResolvedValue(["a"]);

    const result = await inTenant(() =>
      uploadService.findExistingClientKeys(PROGRAM_ID, ["a", "b"]),
    );

    expect(mocked.findTaken).toHaveBeenCalledWith(PROGRAM_ID, ["a", "b"]);
    expect(result.data).toEqual({ existing: ["a"] });
  });
});
