import { describe, expect, it } from "vitest";
import { gatewayBalance, modelPortFor } from "../../../src/runtime/production";

describe("AI Gateway credit balance", () => {
  it("reads the documented decimal-dollar string as minor units, and refuses anything else", () => {
    // https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api: { "balance": "95.50", "total_used": "4.50", ... }
    expect(gatewayBalance("95.50")).toEqual({ amountMinor: 9550, currency: "USD", detail: "AI Gateway Credits (GET /v1/credits, balance)" });
    expect(gatewayBalance("0").amountMinor).toBe(0);
    expect(() => gatewayBalance("")).toThrow(/unreadable balance/);
    expect(() => gatewayBalance("$12")).toThrow(/unreadable balance/);
  });

  it("the gateway model port can read its credits; no model configured means no balance to read", () => {
    expect(typeof modelPortFor({ modelProvider: "gateway" }, { AI_GATEWAY_API_KEY: "placeholder-for-a-local-test" })!.credits).toBe("function");
    expect(modelPortFor({ modelProvider: null }, {})).toBeNull();
  });
});
