require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { createLimiter } = require("./src/middlewares/rateLimiter");
const errorHandler = require("./src/middlewares/errorMiddleware");
const { parseTrustProxy } = require("./src/utils/trustProxy");

const authRoutes = require("./src/routes/authRoutes");
const adminRoutes = require("./src/routes/adminRoutes");
const dashboardRoutes = require("./src/routes/dashboardRoutes");
const itemRoutes = require("./src/routes/itemRoutes");
const cartRoutes = require("./src/routes/cartRoutes");
const orderRoutes = require("./src/routes/orderRoutes");
const uploadRoutes = require("./src/routes/uploadRoutes.js");
const storeSettingsRoutes = require("./src/routes/storeSettingsRoutes");

const app = express();

// Number of proxies in front of the app (Render: 2 = Cloudflare + load balancer).
// Gives the real client IP in req.ip, for the rate limits and the request log.
app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));
// Security headers (nosniff, frame protection, HSTS, hides X-Powered-By...)
app.use(helmet());
app.use(
  cors({
    origin: process.env.FRONTEND_URL,
  }),
);
app.use(express.json({ limit: "1mb" }));
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
if (process.env.NODE_ENV !== "test") {
  app.use((req, res, next) => {
    const start = process.hrtime.bigint();
    const startTime = new Date();

    res.on("finish", () => {
      const duration = Number(process.hrtime.bigint() - start) / 1_000_000;

      const status = res.statusCode;

      const log = {
        time: startTime.toISOString(),
        method: req.method,
        url: req.originalUrl,
        ip: req.ip,
        status,
        duration: `${duration.toFixed(2)}ms`,
        userAgent: req.get("user-agent"),
        referer: req.get("referer") || null,
        contentLength: res.get("content-length") || null,
      };

      if (status >= 500) {
        console.error("🔥 SERVER ERROR", log);
      } else if (status >= 400) {
        console.warn("⚠️ CLIENT ERROR", log);
      } else {
        console.log("✅ REQUEST", log);
      }
    });

    next();
  });
}
app.use("/api/items", itemRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/admins", adminRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/carts", cartRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/store-settings", storeSettingsRoutes);
app.use("/api/upload", uploadRoutes);
app.get("/health", createLimiter(1000), (req, res) => {
  return res.status(200).json({ status: "ok" });
});

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "المسار غير موجود",
  });
});

app.use(errorHandler);

module.exports = app;
