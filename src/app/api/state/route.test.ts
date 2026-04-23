import { afterEach, describe, expect, it } from "vitest";
import { POST } from "./route";

const originalEnv = process.env.NODE_ENV;

afterEach(() => {
  process.env.NODE_ENV = originalEnv;
});

describe("state route redaction", () => {
  it("redacts internal cognition fields in production mode", async () => {
    process.env.NODE_ENV = "production";

    const req = new Request("http://localhost/api/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_test",
        threadId: "thr_test",
        warmup: { status: "running", retries: 2, lastError: "retrying" },
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;

    expect(data.debug).toMatchObject({
      environment: "production",
      internalRedacted: true,
      sessionId: "sess_test",
      threadId: "thr_test",
    });
    expect(data).toHaveProperty("warmup");
    expect(data).not.toHaveProperty("inner");
    expect(data).not.toHaveProperty("lens");
    expect(data).not.toHaveProperty("mood");
    expect(data).not.toHaveProperty("recall");
  });
});
