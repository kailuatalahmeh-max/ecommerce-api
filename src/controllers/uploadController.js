const cloudinary = require("../config/cloudinary");

exports.createSignature = (req, res, next) => {
  try {
    const requiredEnvVars = [
      "CLOUDINARY_CLOUD_NAME",
      "CLOUDINARY_API_KEY",
      "CLOUDINARY_API_SECRET",
    ];
    const missingEnvVars = requiredEnvVars.filter((name) => !process.env[name]);

    if (missingEnvVars.length > 0) {
      console.error(
        `Missing environment variables: ${missingEnvVars.join(", ")}`,
      );

      return res.status(500).json({
        success: false,
        message: "خطأ في إعدادات الخادم",
      });
    }

    const timestamp = Math.round(Date.now() / 1000); // وقت التوقيع بالثواني
    const folder = "products";

    // التوقيع = بصمة لـ (timestamp + folder) مختومة بالـ secret
    const signature = cloudinary.utils.api_sign_request(
      { timestamp, folder },
      process.env.CLOUDINARY_API_SECRET,
    );

    // نرجع كل شي يحتاجه المتصفح، ما عدا الـ secret
    res.status(200).json({
      success: true,
      timestamp,
      signature,
      folder,
      apiKey: process.env.CLOUDINARY_API_KEY,
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    });
  } catch (error) {
    next(error); // نمرر الخطأ للـ error handler العام
  }
};
