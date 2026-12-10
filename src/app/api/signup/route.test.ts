import { describe, it, expect, vi, beforeEach } from "vitest";

// The route only uses NextResponse.json — a minimal stand-in keeps this test
// focused on the response payload instead of the Next.js runtime.
vi.mock("next/server", () => {
  class NextResponse extends Response {
    static json(data: unknown, init?: ResponseInit) {
      return new NextResponse(JSON.stringify(data), {
        ...init,
        headers: { "content-type": "application/json" },
      });
    }
  }
  return { NextResponse };
});

// Mock the Prisma client with Prisma-faithful `select` semantics: fields not
// listed in `select` are omitted from the returned record, exactly as the
// real Prisma Client behaves. The fake record deliberately includes the
// bcrypt hash and verification token, so if the route ever drops the
// `select`, the mock returns the full record and the test below fails.
vi.mock("@/lib/prismaClient", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(
        async ({
          data,
          select,
        }: {
          data: {
            email: string;
            password: string;
            fName?: string;
            lName?: string;
          };
          select?: Record<string, boolean>;
        }) => {
          const record = {
            id: 1,
            email: data.email,
            password:
              "$2b$10$FAKEHASHEDPASSWORDxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            fName: data.fName ?? null,
            lName: data.lName ?? null,
            isVerified: false,
            verificationToken: "fake-verification-token",
            createdAt: new Date("2026-01-01T00:00:00Z"),
            updatedAt: new Date("2026-01-01T00:00:00Z"),
          };
          if (!select) return record;
          return Object.fromEntries(
            Object.entries(record).filter(([key]) => select[key]),
          );
        },
      ),
    },
  },
}));

import { prisma } from "@/lib/prismaClient";
import { POST } from "./route";

function signupRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/signup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("never returns the password hash (or any other sensitive field)", async () => {
    const res = await POST(
      signupRequest({
        email: "test@example.com",
        password: "super-secret",
        fName: "Test",
        lName: "User",
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe("User created");
    expect(body.user).toBeDefined();
    expect(body.user).not.toHaveProperty("password");
    expect(body.user).not.toHaveProperty("verificationToken");
    expect(body.user).toEqual({
      id: 1,
      email: "test@example.com",
      fName: "Test",
      lName: "User",
    });

    // The DB write itself must request only safe fields — this is what
    // keeps the hash from ever reaching the response object.
    const createMock = vi.mocked(prisma.user.create);
    const select = createMock.mock.calls[0][0].select;
    expect(select).toBeDefined();
    expect(select).not.toHaveProperty("password");
  });

  it("rejects a duplicate email without creating a user", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: 9,
      email: "dup@example.com",
    } as never);
    const res = await POST(
      signupRequest({
        email: "dup@example.com",
        password: "x",
        fName: "D",
        lName: "U",
      }),
    );

    expect(res.status).toBe(400);
    expect(vi.mocked(prisma.user.create)).not.toHaveBeenCalled();
  });
});
