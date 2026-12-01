const app = require("../../myApp");
const request = require("supertest");
const crypto = require("crypto");

const { connectTestDB, disconnectTestDB } = require("../setup/db");
const { createTestAdmin } = require("../helpers/createTestAdmin");

const URL = "/api/upload/signature";

// Fake values only: the tests never use your real Cloudinary account
const FAKE = {
  CLOUDINARY_CLOUD_NAME: "test-cloud",
  CLOUDINARY_API_KEY: "123456789012345",
  CLOUDINARY_API_SECRET: "test-secret-do-not-use",
};

const saved = {};
beforeAll(async () => {
  await connectTestDB();
  for (const name of Object.keys(FAKE)) saved[name] = process.env[name];
});
afterAll(async () => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await disconnectTestDB();
});
beforeEach(() => Object.assign(process.env, FAKE));

// Cloudinary's rule: sha1("folder=...&timestamp=..." + secret), in hex
const expectedSignature = (folder, timestamp) =>
  crypto
    .createHash("sha1")
    .update(`folder=${folder}&timestamp=${timestamp}${FAKE.CLOUDINARY_API_SECRET}`)
    .digest("hex");

describe("GET /api/upload/signature", () => {
  it.each(["admin", "moderator", "super_admin"])(
    "%s gets a valid signature, and never the secret",
    async (role) => {
      const { token } = await createTestAdmin(role);
      const before = Math.round(Date.now() / 1000);

      const res = await request(app)
        .get(URL)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        folder: "products",
        apiKey: FAKE.CLOUDINARY_API_KEY,
        cloudName: FAKE.CLOUDINARY_CLOUD_NAME,
      });

      // timestamp is now, in seconds
      expect(Number.isInteger(res.body.timestamp)).toBe(true);
      expect(Math.abs(res.body.timestamp - before)).toBeLessThanOrEqual(5);

      // the signature is right for (folder + timestamp + secret)
      expect(res.body.signature).toBe(
        expectedSignature(res.body.folder, res.body.timestamp),
      );

      // the secret is not anywhere in the answer
      expect(JSON.stringify(res.body)).not.toContain(
        FAKE.CLOUDINARY_API_SECRET,
      );
    },
  );

  it("no token → 401", async () => {
    const res = await request(app).get(URL);
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it("fake token → 401", async () => {
    const res = await request(app)
      .get(URL)
      .set("Authorization", "Bearer not-a-real-token");
    expect(res.status).toBe(401);
  });

  it.each(Object.keys(FAKE))(
    "%s missing → 500 with a general message, and no signature",
    async (name) => {
      const { token } = await createTestAdmin("admin");
      delete process.env[name];
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

      const res = await request(app)
        .get(URL)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        success: false,
        message: "خطأ في إعدادات الخادم",
      });
      // the server log names the missing value
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(name));
      errorSpy.mockRestore();
    },
  );
});
