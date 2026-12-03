const Order = require("../models/Order");
const MAX_PENDING_ORDERS = 3;

exports.limitPendingOrders = async (req, res, next) => {
  try {
    const { countryCode, phoneNumber } = req.purchaseDetails;

    const pending = await Order.countDocuments({
      phoneNumber: `${countryCode}${phoneNumber}`,
      status: "Pending",
      "confirmation.status": "pending",
      "confirmation.expiresAt": { $gt: new Date() },
    });

    if (pending >= MAX_PENDING_ORDERS) {
      return res.status(429).json({
        success: false,
        code: "TOO_MANY_PENDING_ORDERS",
        message:
          "لديك طلبات بانتظار التأكيد، يرجى الانتظار قبل تقديم طلب جديد.",
      });
    }

    next();
  } catch (error) {
    next(error);
  }
};
