const app = require("../../myApp");
const request = require("supertest");

const { connectTestDB, disconnectTestDB } = require("../setup/db");

const Item = require("../../src/models/Item");
const Order = require("../../src/models/Order");
const StoreSettings = require("../../src/models/StoreSettings");
const { createTestAdmin } = require("../helpers/createTestAdmin");

const URL = "/api/orders";

const { addTestItem } = require("../helpers/addTestItem");
const { createTestOrder } = require("../fixtures/orderData");

beforeAll(connectTestDB);
afterAll(disconnectTestDB);

const STORE_WHATSAPP = "+970599000000";

beforeEach(async () => {
  await Item.deleteMany({});
  await Order.deleteMany({});
  // الشراء يحتاج رقم واتساب المتجر (requireStoreWhatsApp)
  await StoreSettings.findOneAndUpdate(
    { key: "main" },
    { $set: { whatsappNumber: STORE_WHATSAPP } },
    { upsert: true },
  );
});

describe("Direct Purchase Testing", () => {
  describe("🟢 Success Cases ", () => {
    it("The product must be purchased in the correct quantity, the total price updated, and the data saved.", async () => {
      const { testItem } = await addTestItem();

      const order = createTestOrder(testItem._id);

      const existsQuantity = testItem.itemQuantity - order.quantity;
      const totalPrice = order.quantity * testItem.itemPrice;

      const res = await request(app)
        .post(URL)
        .send(order);

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);

      expect(res.body.data.updatedItem.itemQuantity).toBe(existsQuantity);

      const savedOrder = await Order.findById(res.body.data.orderId).lean();

      expect(savedOrder).not.toBeNull();
      expect(savedOrder.totalPrice).toBe(totalPrice);
      expect(savedOrder.items[0].quantity).toBe(order.quantity);
      expect(savedOrder.items[0].itemId.toString()).toBe(
        testItem._id.toString(),
      );

      const itemInDb = await Item.findById(testItem._id).lean();
      expect(itemInDb.itemQuantity).toBe(existsQuantity);
    });
  });

  describe("🔴 Validation & Missing Data Cases ", () => {
    it("A missing or invalid itemId must be rejected.", async () => {
      const order = createTestOrder("dsadc2");

      const res = await request(app)
        .post(URL)
        .send(order);

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(await Order.countDocuments()).toBe(0);
    });

    it("The request must be rejected if the quantity is zero, negative, or not an integer.", async () => {
      const { testItem } = await addTestItem();

      const order = createTestOrder(testItem._id, { quantity: -1 });

      const res = await request(app)
        .post(URL)
        .send(order);

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(await Order.countDocuments()).toBe(0);
    });

    it("The request must be rejected if the requested quantity exceeds the available stock.", async () => {
      const { testItem } = await addTestItem();

      const order = createTestOrder(testItem._id, { quantity: 25 });

      const res = await request(app)
        .post(URL)
        .send(order);

      const { itemQuantity } = await Item.findById(testItem._id)
        .select("itemQuantity")
        .lean();

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(await Order.countDocuments()).toBe(0);
      expect(testItem.itemQuantity).toBe(itemQuantity);
    });

    it("The purchase of a deleted product, or one that does not exist in the database, must be rejected.", async () => {
      const order = createTestOrder("6a780926966bdf371b4d67bf");

      const res = await request(app)
        .post(URL)
        .send(order);

      expect(res.statusCode).toBe(404);
      expect(res.body.success).toBe(false);
      expect(await Order.countDocuments()).toBe(0);
    });
  });

  it("only one request succeeds when stock covers a single order", async () => {
    const { testItem } = await addTestItem();
    const order = createTestOrder(testItem._id, { quantity: 10 });

    const results = await Promise.all([
      request(app).post(URL).send(order),
      request(app).post(URL).send(order),
    ]);

    const statuses = results.map((r) => r.statusCode).sort();
    expect(statuses).toEqual([201, 400]);

    const success = results.find((r) => r.statusCode === 201);
    const failed = results.find((r) => r.statusCode === 400);

    expect(success.body.success).toBe(true);
    expect(failed.body.success).toBe(false);

    expect(await Order.countDocuments()).toBe(1);

    const itemInDb = await Item.findById(testItem._id).lean();
    expect(itemInDb.itemQuantity).toBe(0);
  });
});

describe("WhatsApp order confirmation", () => {
  const buyOne = async () => {
    const { testItem } = await addTestItem();
    return request(app).post(URL).send(createTestOrder(testItem._id));
  };

  it("purchase returns a confirm code and a WhatsApp link", async () => {
    const res = await buyOne();

    expect(res.status).toBe(201);
    const { orderId, confirmCode, whatsappUrl, expiresAt } = res.body.data;

    expect(confirmCode).toMatch(/^[A-Z2-9]{6}$/);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(whatsappUrl).toContain("https://wa.me/970599000000?text=");
    expect(decodeURIComponent(whatsappUrl)).toContain(confirmCode);

    const saved = await Order.findById(orderId).lean();
    expect(saved.confirmation.code).toBe(confirmCode);
    expect(saved.confirmation.status).toBe("pending");
  });

  it("purchase is blocked (503) when the store has no WhatsApp number", async () => {
    await StoreSettings.deleteMany({});

    const res = await buyOne();

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(await Order.countDocuments()).toBe(0);
  });

  // The route is added only when WHATSAPP_BOT_ENABLED === "true" (not in tests)
  it("GET /:id/confirmation does not exist while the WhatsApp bot is off", async () => {
    const { orderId } = (await buyOne()).body.data;

    const res = await request(app).get(`${URL}/${orderId}/confirmation`);
    expect(res.status).toBe(404);
  });

  it("moderator confirms the order manually, only once", async () => {
    const { orderId, confirmCode } = (await buyOne()).body.data;
    const { token } = await createTestAdmin("moderator");

    const confirm = () =>
      request(app)
        .post(`${URL}/confirm`)
        .set("Authorization", `Bearer ${token}`)
        .send({ code: confirmCode, senderPhone: "+970599123456" });

    const first = await confirm();
    expect(first.status).toBe(200);
    expect(first.body.success).toBe(true);

    const saved = await Order.findById(orderId).lean();
    expect(saved.confirmation.status).toBe("confirmed");

    const second = await confirm();
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("ALREADY_CONFIRMED");
  });

  it("manual confirm is rejected when the phone does not match", async () => {
    const { confirmCode } = (await buyOne()).body.data;
    const { token } = await createTestAdmin("moderator");

    const res = await request(app)
      .post(`${URL}/confirm`)
      .set("Authorization", `Bearer ${token}`)
      .send({ code: confirmCode, senderPhone: "+970591111111" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PHONE_MISMATCH");
  });

  it("manual confirm needs a moderator or super_admin", async () => {
    const { confirmCode } = (await buyOne()).body.data;
    const { token } = await createTestAdmin("admin");

    const res = await request(app)
      .post(`${URL}/confirm`)
      .set("Authorization", `Bearer ${token}`)
      .send({ code: confirmCode, senderPhone: "+970599123456" });

    expect(res.status).toBe(403);
  });
});

describe("Track orders by code + phone", () => {
  const PHONE = "+970599123456"; // the phone in createTestOrder

  const buy = async () => {
    const { testItem } = await addTestItem();
    const res = await request(app)
      .post(URL)
      .send(createTestOrder(testItem._id, { quantity: 1 }));
    expect(res.status).toBe(201);
    return res.body.data; // { orderId, confirmCode, ... }
  };

  it("POST /track finds the order with a messy code and phone", async () => {
    const { orderId, confirmCode } = await buy();

    const res = await request(app)
      .post(`${URL}/track`)
      .send({
        code: ` ${confirmCode.slice(0, 3).toLowerCase()} ${confirmCode.slice(3)}`,
        phoneNumber: "+970 0599-123-456",
      });

    expect(res.status).toBe(200);
    expect(res.body.data._id).toBe(orderId);
  });

  it("POST /track refuses objects (NoSQL injection) and wrong phones", async () => {
    const { confirmCode } = await buy();

    const injection = await request(app)
      .post(`${URL}/track`)
      .send({ code: { $ne: null }, phoneNumber: PHONE });
    expect(injection.status).toBe(400);

    const otherPhone = await request(app)
      .post(`${URL}/track`)
      .send({ code: confirmCode, phoneNumber: "+970591111111" });
    expect(otherPhone.status).toBe(404);
  });

  it("POST /track-many answers found / notFound / invalid in the same order", async () => {
    const first = await buy();
    const second = await buy();

    const res = await request(app)
      .post(`${URL}/track-many`)
      .send({
        orders: [
          { code: second.confirmCode, phoneNumber: PHONE },
          { code: "ABCDEF", phoneNumber: PHONE }, // valid format, no order
          { code: "bad", phoneNumber: PHONE }, // bad format
          { code: first.confirmCode, phoneNumber: "+970591111111" }, // wrong phone
          { code: first.confirmCode.toLowerCase(), phoneNumber: "0599123456" }, // no country code
          { code: first.confirmCode, phoneNumber: PHONE },
        ],
      });

    expect(res.status).toBe(200);
    const statuses = res.body.data.map((r) => r.status);
    expect(statuses).toEqual([
      "found",
      "notFound",
      "invalid",
      "notFound",
      "invalid",
      "found",
    ]);
    expect(res.body.data[0].order._id).toBe(second.orderId);
    expect(res.body.data[5].order._id).toBe(first.orderId);
    // the browser's own values come back, so it can match its saved list
    expect(res.body.data[2].code).toBe("bad");
  });

  it("POST /track-many never shows other orders of the same phone", async () => {
    const mine = await buy();
    await buy(); // another order with the same phone

    const res = await request(app)
      .post(`${URL}/track-many`)
      .send({ orders: [{ code: mine.confirmCode, phoneNumber: PHONE }] });

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].order._id).toBe(mine.orderId);
  });

  it("POST /track-many refuses a missing, empty or too long list", async () => {
    const many = Array.from({ length: 21 }, () => ({
      code: "ABCDEF",
      phoneNumber: PHONE,
    }));

    for (const body of [{}, { orders: [] }, { orders: "x" }, { orders: many }]) {
      const res = await request(app).post(`${URL}/track-many`).send(body);
      expect(res.status).toBe(400);
    }
  });

  it("POST /cancel cancels a Pending order once and returns the stock", async () => {
    const { testItem } = await addTestItem(); // stock 10
    const buyRes = await request(app)
      .post(URL)
      .send(createTestOrder(testItem._id, { quantity: 3 }));
    const { orderId, confirmCode } = buyRes.body.data;
    expect((await Item.findById(testItem._id)).itemQuantity).toBe(7);

    const cancel = () =>
      request(app)
        .post(`${URL}/cancel`)
        .send({ code: confirmCode.toLowerCase(), phoneNumber: PHONE });

    const first = await cancel();
    expect(first.status).toBe(200);
    expect(first.body.data.status).toBe("Cancelled");

    const saved = await Order.findById(orderId).lean();
    expect(saved.status).toBe("Cancelled");
    expect(saved.cancelledBy).toBe("customer");
    expect((await Item.findById(testItem._id)).itemQuantity).toBe(10);

    // second click: refused, and the stock is not returned twice
    const second = await cancel();
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("NOT_CANCELLABLE");
    expect((await Item.findById(testItem._id)).itemQuantity).toBe(10);
  });

  it("POST /cancel refuses accepted orders, wrong phones and bad input", async () => {
    const { orderId, confirmCode } = await buy();

    const wrongPhone = await request(app)
      .post(`${URL}/cancel`)
      .send({ code: confirmCode, phoneNumber: "+970591111111" });
    expect(wrongPhone.status).toBe(404);

    const injection = await request(app)
      .post(`${URL}/cancel`)
      .send({ code: { $ne: null }, phoneNumber: PHONE });
    expect(injection.status).toBe(400);

    await Order.findByIdAndUpdate(orderId, { status: "Accepted" });
    const accepted = await request(app)
      .post(`${URL}/cancel`)
      .send({ code: confirmCode, phoneNumber: PHONE });
    expect(accepted.status).toBe(409);
    expect((await Order.findById(orderId)).status).toBe("Accepted");
  });

  it("a cancelled order cannot be confirmed by the moderator", async () => {
    const { confirmCode } = await buy();
    await request(app)
      .post(`${URL}/cancel`)
      .send({ code: confirmCode, phoneNumber: PHONE });

    const { token } = await createTestAdmin("moderator");
    const res = await request(app)
      .post(`${URL}/confirm`)
      .set("Authorization", `Bearer ${token}`)
      .send({ code: confirmCode, senderPhone: PHONE });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CANCELLED");
  });

  it("the old guest session routes are gone", async () => {
    const res = await request(app)
      .post("/api/guest/sessions")
      .send({ phoneNumber: PHONE });
    expect(res.status).toBe(404);
  });
});

describe("Admin changes the order status (stock)", () => {
  const PHONE = "+970599123456";

  // stock 10, buy 3 → stock 7
  const setup = async () => {
    const { testItem } = await addTestItem();
    const res = await request(app)
      .post(URL)
      .send(createTestOrder(testItem._id, { quantity: 3 }));
    expect(res.status).toBe(201);
    const { token } = await createTestAdmin("moderator");
    const setStatus = (status) =>
      request(app)
        .patch(`${URL}/${res.body.data.orderId}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status });
    const stock = async () => (await Item.findById(testItem._id)).itemQuantity;
    return { ...res.body.data, testItem, setStatus, stock };
  };

  it("admin cancel returns the stock once, and saves cancelledBy admin", async () => {
    const { orderId, setStatus, stock } = await setup();
    expect(await stock()).toBe(7);

    const res = await setStatus("Cancelled");
    expect(res.status).toBe(200);
    expect(await stock()).toBe(10);

    const saved = await Order.findById(orderId).lean();
    expect(saved.status).toBe("Cancelled");
    expect(saved.cancelledBy).toBe("admin");

    // Cancelled → Cancelled again: refused, and the stock is not returned twice
    const again = await setStatus("Cancelled");
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("INVALID_TRANSITION");
    expect(await stock()).toBe(10);
  });

  it("opening a cancelled order again takes the stock again", async () => {
    const { orderId, setStatus, stock } = await setup();
    await setStatus("Cancelled");

    const res = await setStatus("Accepted");
    expect(res.status).toBe(200);
    expect(await stock()).toBe(7);

    const saved = await Order.findById(orderId).lean();
    expect(saved.status).toBe("Accepted");
    expect(saved.cancelledAt).toBeUndefined();
    expect(saved.cancelledBy).toBeUndefined();
  });

  it("opening a cancelled order again is refused when the stock is not enough", async () => {
    const { orderId, testItem, setStatus, stock } = await setup();
    await setStatus("Cancelled"); // stock 10
    await Item.findByIdAndUpdate(testItem._id, { itemQuantity: 2 }); // sold meanwhile

    const res = await setStatus("Pending");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("NOT_ENOUGH_STOCK");
    expect(await stock()).toBe(2);
    expect((await Order.findById(orderId)).status).toBe("Cancelled");
  });

  it("changes between other statuses do not touch the stock", async () => {
    const { setStatus, stock } = await setup();
    expect((await setStatus("Accepted")).status).toBe(200);
    expect((await setStatus("Delivered")).status).toBe(200);
    // a wrong "Delivered" click can be fixed: Delivered → Accepted
    expect((await setStatus("Accepted")).status).toBe(200);
    expect((await setStatus("Delivered")).status).toBe(200);
    expect(await stock()).toBe(7);
  });

  it("refuses status changes that are not allowed (409), and changes nothing", async () => {
    const { orderId, setStatus, stock } = await setup();
    const expectRefused = async (status) => {
      const res = await setStatus(status);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("INVALID_TRANSITION");
    };

    // Pending → Delivered (must be Accepted first), Pending → Pending
    await expectRefused("Delivered");
    await expectRefused("Pending");
    expect((await Order.findById(orderId)).status).toBe("Pending");

    // Accepted → Pending
    await setStatus("Accepted");
    await expectRefused("Pending");

    // Delivered → Pending / Cancelled (only Accepted is allowed)
    await setStatus("Delivered");
    await expectRefused("Pending");
    await expectRefused("Cancelled");
    expect((await Order.findById(orderId)).status).toBe("Delivered");
    expect(await stock()).toBe(7);

    // Cancelled → Delivered
    await setStatus("Accepted");
    await setStatus("Cancelled"); // stock back to 10
    await expectRefused("Delivered");
    expect(await stock()).toBe(10);
  });

  it("an order the admin cancelled can't be cancelled by the customer again", async () => {
    const { confirmCode, setStatus, stock } = await setup();
    await setStatus("Cancelled");

    const res = await request(app)
      .post(`${URL}/cancel`)
      .send({ code: confirmCode, phoneNumber: PHONE });
    expect(res.status).toBe(409);
    expect(await stock()).toBe(10);
  });
});

describe("Max 3 orders waiting for confirmation per phone", () => {
  const PHONE = "+970599123456";

  const buyDirect = (itemId, phoneNumber = "0599123456") =>
    request(app)
      .post(URL)
      .send({
        ...createTestOrder(itemId, { quantity: 1 }),
        purchaseDetails: { ...createTestOrder().purchaseDetails, phoneNumber },
      });

  it("the 4th order is refused (429) and takes no stock; another phone can still buy", async () => {
    const { testItem } = await addTestItem(); // stock 10
    for (let i = 0; i < 3; i++) {
      expect((await buyDirect(testItem._id)).status).toBe(201);
    }

    const res = await buyDirect(testItem._id);
    expect(res.status).toBe(429);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe("TOO_MANY_PENDING_ORDERS");
    expect((await Item.findById(testItem._id)).itemQuantity).toBe(7);
    expect(await Order.countDocuments({ phoneNumber: PHONE })).toBe(3);

    // the limit is per phone
    expect((await buyDirect(testItem._id, "0599777888")).status).toBe(201);
  });

  it("the cart checkout has the same limit", async () => {
    const { testItem } = await addTestItem();
    for (let i = 0; i < 3; i++) {
      expect((await buyDirect(testItem._id)).status).toBe(201);
    }

    const Cart = require("../../src/models/Cart");
    const guestId = require("crypto").randomUUID();
    await Cart.create({ guestId, items: [{ itemId: testItem._id, quantity: 1 }] });

    const res = await request(app)
      .post(`/api/carts/${guestId}/checkout`)
      .send({ purchaseDetails: createTestOrder().purchaseDetails });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("TOO_MANY_PENDING_ORDERS");
    // the cart is kept, and no stock was taken
    expect((await Cart.findOne({ guestId })).items).toHaveLength(1);
    expect((await Item.findById(testItem._id)).itemQuantity).toBe(7);
  });

  it("confirmed, expired and cancelled orders do not count", async () => {
    const { testItem } = await addTestItem();
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const res = await buyDirect(testItem._id);
      expect(res.status).toBe(201);
      ids.push(res.body.data.orderId);
    }

    await Order.findByIdAndUpdate(ids[0], { "confirmation.status": "confirmed" });
    await Order.findByIdAndUpdate(ids[1], {
      "confirmation.expiresAt": new Date(Date.now() - 60 * 1000),
    });
    await Order.findByIdAndUpdate(ids[2], { status: "Cancelled" });

    expect((await buyDirect(testItem._id)).status).toBe(201);
  });
});

describe("Expired orders return the stock", () => {
  const { expireOldOrders } = require("../../src/services/expireOrders.service");
  const PAST = new Date(Date.now() - 60 * 1000);

  // stock 10, buy 3 → stock 7
  const buyThree = async () => {
    const { testItem } = await addTestItem();
    const res = await request(app)
      .post(URL)
      .send(createTestOrder(testItem._id, { quantity: 3 }));
    expect(res.status).toBe(201);
    const stock = async () => (await Item.findById(testItem._id)).itemQuantity;
    return { orderId: res.body.data.orderId, stock };
  };

  it("an expired Pending order is cancelled and its stock comes back, only once", async () => {
    const { orderId, stock } = await buyThree();
    await Order.findByIdAndUpdate(orderId, { "confirmation.expiresAt": PAST });

    expect(await expireOldOrders()).toBe(1);
    expect(await stock()).toBe(10);

    const saved = await Order.findById(orderId).lean();
    expect(saved.status).toBe("Cancelled");
    expect(saved.confirmation.status).toBe("expired");
    expect(saved.cancelledBy).toBe("system");

    // the job runs again: nothing changes
    expect(await expireOldOrders()).toBe(0);
    expect(await stock()).toBe(10);
  });

  it("does not touch orders that are not expired, confirmed, or accepted", async () => {
    const fresh = await buyThree(); // still has 24 hours

    const confirmed = await buyThree();
    await Order.findByIdAndUpdate(confirmed.orderId, {
      "confirmation.status": "confirmed",
      "confirmation.expiresAt": PAST,
    });

    const accepted = await buyThree();
    await Order.findByIdAndUpdate(accepted.orderId, {
      status: "Accepted",
      "confirmation.expiresAt": PAST,
    });

    expect(await expireOldOrders()).toBe(0);
    for (const o of [fresh, confirmed, accepted]) {
      expect(await o.stock()).toBe(7);
    }
    expect((await Order.findById(accepted.orderId)).status).toBe("Accepted");
  });

  it("an order the customer already cancelled is not returned twice", async () => {
    const { orderId, stock } = await buyThree();
    const { confirmation } = await Order.findById(orderId).lean();
    await request(app)
      .post(`${URL}/cancel`)
      .send({ code: confirmation.code, phoneNumber: "+970599123456" });
    expect(await stock()).toBe(10);

    await Order.findByIdAndUpdate(orderId, { "confirmation.expiresAt": PAST });
    expect(await expireOldOrders()).toBe(0);
    expect(await stock()).toBe(10);
  });
});

describe("Saving the order fails → the stock comes back (no transaction)", () => {
  const crypto = require("crypto");
  const Cart = require("../../src/models/Cart");
  const stockOf = async (id) => (await Item.findById(id)).itemQuantity;

  let errorSpy;
  beforeEach(() => {
    // the error handler prints the error; keep the test output clean
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  const cartWith = async (itemId, quantity) => {
    const guestId = crypto.randomUUID();
    await Cart.create({ guestId, items: [{ itemId, quantity }] });
    return guestId;
  };
  const checkout = (guestId) =>
    request(app)
      .post(`/api/carts/${guestId}/checkout`)
      .send({ purchaseDetails: createTestOrder().purchaseDetails });

  it("direct purchase: 500, and the stock is back to 10", async () => {
    const { testItem } = await addTestItem(); // itemQuantity: 10
    jest.spyOn(Order, "create").mockRejectedValueOnce(new Error("db down"));

    const res = await request(app).post(URL).send(createTestOrder(testItem._id));

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(await stockOf(testItem._id)).toBe(10);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("cart purchase: 500, the stock is back to 10, and the cart is kept", async () => {
    const { testItem } = await addTestItem();
    const guestId = await cartWith(testItem._id, 3);
    jest.spyOn(Order, "create").mockRejectedValueOnce(new Error("db down"));

    const res = await checkout(guestId);

    expect(res.status).toBe(500);
    expect(await stockOf(testItem._id)).toBe(10);
    const cart = await Cart.findOne({ guestId }).lean();
    expect(cart.items).toHaveLength(1);
  });

  it("cart purchase works: 201, the stock goes 10 → 7, and the cart is empty", async () => {
    const { testItem } = await addTestItem();
    const guestId = await cartWith(testItem._id, 3);

    const res = await checkout(guestId);

    expect(res.status).toBe(201);
    expect(await stockOf(testItem._id)).toBe(7);
    const cart = await Cart.findOne({ guestId }).lean();
    expect(cart.items).toHaveLength(0);
  });
});
