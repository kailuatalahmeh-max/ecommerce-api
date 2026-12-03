const rateLimit = require("express-rate-limit");

const WINDOW_MS = 15 * 60 * 1000;
const WINDOW_MINUTES = WINDOW_MS / 60000;

// Jest sets NODE_ENV=test. The tests send many requests from one IP,
// so the limits are off there (the real limits are not changed).
const skipInTests = () => process.env.NODE_ENV === "test";

const addLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: 1000,
  skip: skipInTests,
  // Same error format as the rest of the API: { success: false, message }
  message: {
    success: false,
    message: `عدد الطلبات كبير، يرجى المحاولة بعد ${WINDOW_MINUTES} دقيقة.`,
  },
});

const createLimiter = (maxRequests, message) => {
  return rateLimit({
    windowMs: WINDOW_MS,
    max: maxRequests || 15,
    skip: skipInTests,
    message: {
      success: false,
      message:
        message ||
        `عدد الطلبات كبير، يرجى المحاولة بعد ${WINDOW_MINUTES} دقيقة.`,
    },
  });
};

module.exports = {
  addLimiter,
  createLimiter,
};
