import { describe, expect, test } from "bun:test";
import {
  bearerToken,
  findPartnerByToken,
  parsePartnerKeys,
  partnerErrorResponse,
} from "@/lib/partner";

const KEYS = "partner-a:key-aaa,partner-b:key-bbb";

describe("partner keys", () => {
  test("parses labeled test keys", () => {
    expect(parsePartnerKeys(KEYS)).toEqual([
      { key: "key-aaa", partner: { id: "partner-a", name: "partner-a" } },
      { key: "key-bbb", partner: { id: "partner-b", name: "partner-b" } },
    ]);
  });

  test("ignores malformed entries and empty values", () => {
    expect(
      parsePartnerKeys(" , broken, partner-c:key-c , :nope, partner-d:"),
    ).toEqual([
      { key: "key-c", partner: { id: "partner-c", name: "partner-c" } },
    ]);
  });

  test("returns no partners when the variable is unset", () => {
    expect(parsePartnerKeys(undefined)).toEqual([]);
    expect(parsePartnerKeys("")).toEqual([]);
  });

  test("finds the partner that owns the token", () => {
    expect(findPartnerByToken("key-bbb", KEYS)).toEqual({
      id: "partner-b",
      name: "partner-b",
    });
  });

  test("rejects unknown and empty tokens", () => {
    expect(findPartnerByToken("key-ccc", KEYS)).toBeNull();
    expect(findPartnerByToken("", KEYS)).toBeNull();
  });
});

describe("bearerToken", () => {
  test("reads a bearer token case-insensitively", () => {
    const request = new Request("http://localhost/api/partner/v1/events", {
      headers: { authorization: "bEaReR key-aaa" },
    });

    expect(bearerToken(request)).toBe("key-aaa");
  });

  test("returns null without an Authorization header", () => {
    expect(bearerToken(new Request("http://localhost/"))).toBeNull();
  });

  test("returns null for a non-bearer scheme or an empty token", () => {
    const basic = new Request("http://localhost/", {
      headers: { authorization: "Basic abc" },
    });
    const empty = new Request("http://localhost/", {
      headers: { authorization: "Bearer   " },
    });

    expect(bearerToken(basic)).toBeNull();
    expect(bearerToken(empty)).toBeNull();
  });
});

describe("partnerErrorResponse", () => {
  test("uses the nested partner error shape", async () => {
    const response = partnerErrorResponse(
      404,
      "RESERVATION_NOT_FOUND",
      "Reservation not found.",
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: "RESERVATION_NOT_FOUND",
        message: "Reservation not found.",
      },
    });
  });
});
