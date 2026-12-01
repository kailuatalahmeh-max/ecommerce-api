const express = require("express");
const uploadController = require("../controllers/uploadController");

const { createLimiter } = require("../middlewares/rateLimiter");
const { verifyToken } = require("../middlewares/authMiddleware");
const { requireRole } = require("../middlewares/requireRole");

const router = express.Router();

router.get(
  "/signature",
  createLimiter(60),
  verifyToken,
  requireRole("admin", "moderator", "super_admin"),
  uploadController.createSignature,
);

module.exports = router;
