import { describe, expect, it } from "vitest";
import { __test__parseLarkCommand } from "../index.js";

describe("lark command parsing", () => {
  it("parses /lark token", () => {
    expect(__test__parseLarkCommand("/lark token abc")).toEqual({
      kind: "token",
      accessToken: "abc",
      apiBaseUrl: undefined,
    });
  });

  it("parses /lark app", () => {
    expect(__test__parseLarkCommand("/lark app id secret")).toEqual({
      kind: "app",
      appId: "id",
      appSecret: "secret",
      apiBaseUrl: undefined,
    });
  });

  it("parses /lark status", () => {
    expect(__test__parseLarkCommand("/lark status")).toEqual({ kind: "status" });
  });
});

