/*
  منتجات وهمية كثيرة (للتجربة: الصفحات، البحث، الأداء...).
  قاعدة البيانات: MONGO_URI3 فقط.

  التشغيل (من داخل مجلد backend):
    node scripts/seedFakeItems.js --dry-run          ← يعرض فقط (لا يكتب شيئاً)
    node scripts/seedFakeItems.js                    ← يضيف 100 منتج وهمي
    node scripts/seedFakeItems.js --count=300        ← يضيف 300 (من 1 إلى 1000)
    node scripts/seedFakeItems.js --remove           ← يحذف المنتجات الوهمية فقط

  - كل اسم ينتهي بـ "(Fake #001)"، لذلك --remove يحذفها هي فقط.
  - نفس العدد يعطي نفس المنتجات، والمنتج الموجود لا يُضاف مرة ثانية.
  - يرفض العمل إذا كان MONGO_URI3 هو نفس MONGO_URI (قاعدة السيرفر).
  - الصور من picsum.photos (صور عشوائية، لا تطابق المنتج).
*/
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const mongoose = require("mongoose");
const Item = require("../src/models/Item");
const { ITEM_LIMITS } = require("../src/utils/constants");

const DRY_RUN = process.argv.includes("--dry-run");
const REMOVE = process.argv.includes("--remove");
const countArg = process.argv.find((a) => a.startsWith("--count="));
const COUNT = countArg ? Number(countArg.split("=")[1]) : 100;
const MAX_COUNT = 1000;

const FAKE_MARK = /\(Fake #\d+\)$/;

// [النوع، الموديلات (الماركة + الموديل)، الخيارات، أقل سعر، أعلى سعر]
const CATALOG = [
  ["هاتف", ["Samsung Galaxy A55", "Apple iPhone 15", "Xiaomi Redmi Note 13", "Oppo Reno 11", "Huawei Nova 12"], ["128GB", "256GB", "512GB"], 150, 1300],
  ["سماعة", ["Sony WF-1000XM5", "JBL Tune 520", "Anker Soundcore Q30", "Apple AirPods 3"], ["أسود", "أبيض", "أزرق"], 15, 350],
  ["شاحن", ["Anker Nano", "Baseus GaN Fast", "Ugreen Nexode", "Samsung Super Fast"], ["20W", "30W", "65W"], 8, 70],
  ["كفر", ["Spigen Ultra Hybrid", "OtterBox Defender", "Ringke Fusion", "ESR Air Armor"], ["شفاف", "أسود", "كحلي"], 5, 45],
  ["ساعة ذكية", ["Apple Watch 9", "Samsung Galaxy Watch 6", "Huawei Watch GT 4", "Xiaomi Smart Band 8"], ["41mm", "45mm"], 40, 500],
  ["تابلت", ["Apple iPad 10", "Samsung Galaxy Tab S9", "Lenovo Tab P11"], ["64GB", "128GB", "256GB"], 180, 1100],
  ["باور بانك", ["Anker PowerCore", "Xiaomi Mi Power Bank", "Baseus Blade"], ["10000mAh", "20000mAh"], 15, 80],
];

// أرقام عشوائية ثابتة: نفس النتيجة في كل مرة (mulberry32)
function makeRandom(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildItems(count) {
  const random = makeRandom(2026);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const items = [];

  for (let i = 1; i <= count; i++) {
    const [type, models, options, minPrice, maxPrice] = pick(CATALOG);
    const number = String(i).padStart(3, "0");

    // كمية: 10% نفذت، 15% قليلة (2–4)، والباقي 5–60
    const r = random();
    const itemQuantity = r < 0.1 ? 0 : r < 0.25 ? 2 + Math.floor(random() * 3) : 5 + Math.floor(random() * 56);

    const imageCount = 1 + Math.floor(random() * 3); // 1–3 صور
    const images = Array.from({ length: imageCount }, (_, k) => ({
      imageURL: `https://picsum.photos/seed/fake-${number}-${k + 1}/800/800`,
    }));

    items.push({
      itemName: `${type} ${pick(models)} - ${pick(options)} (Fake #${number})`,
      itemPrice: Math.round((minPrice + random() * (maxPrice - minPrice)) * 100) / 100,
      itemQuantity,
      images,
    });
  }
  return items;
}

// نفس حدود الـ API
function checkLimits(item) {
  const errors = [];
  if (item.itemName.length > ITEM_LIMITS.MAX_NAME_LENGTH) errors.push("name too long");
  if (item.itemPrice < 0 || item.itemPrice > ITEM_LIMITS.MAX_PRICE) errors.push("bad price");
  if (item.itemQuantity < 0 || item.itemQuantity > ITEM_LIMITS.MAX_QUANTITY) errors.push("bad quantity");
  if (item.images.length < 1 || item.images.length > ITEM_LIMITS.MAX_IMAGES_PER_ITEM) errors.push("bad images count");
  return errors;
}

async function seedFakeItems() {
  const uri = process.env.MONGO_URI3;
  if (!uri) {
    console.error("❌ MONGO_URI3 غير موجود في ملف .env");
    process.exit(1);
  }
  if (uri === process.env.MONGO_URI) {
    console.error("❌ MONGO_URI3 هو نفس MONGO_URI (قاعدة السيرفر). استخدم قاعدة أخرى.");
    process.exit(1);
  }
  if (!REMOVE && (!Number.isInteger(COUNT) || COUNT < 1 || COUNT > MAX_COUNT)) {
    console.error(`❌ --count يجب أن يكون عدداً صحيحاً من 1 إلى ${MAX_COUNT}`);
    process.exit(1);
  }

  const items = REMOVE ? [] : buildItems(COUNT);
  for (const item of items) {
    const errors = checkLimits(item);
    if (errors.length > 0) {
      console.error(`❌ "${item.itemName}": ${errors.join(", ")}`);
      process.exit(1);
    }
  }

  try {
    await mongoose.connect(uri);
    const { name, host } = mongoose.connection;
    console.log(`📦 Database: ${name} @ ${host}`);
    console.log(`   المنتجات الحالية: ${await Item.countDocuments()}`);
    console.log(`   الوضع: ${REMOVE ? "remove (حذف الوهمية)" : `add (${COUNT})`}${DRY_RUN ? " — dry run (لا تغيير)" : ""}\n`);

    if (REMOVE) {
      const fakeCount = await Item.countDocuments({ itemName: FAKE_MARK });
      if (DRY_RUN) {
        console.log(`سيتم حذف ${fakeCount} منتج وهمي.`);
        return;
      }
      const deleted = await Item.deleteMany({ itemName: FAKE_MARK });
      console.log(`🗑️  تم حذف ${deleted.deletedCount} منتج وهمي`);
    } else {
      const existing = await Item.find({ itemName: { $in: items.map((i) => i.itemName) } })
        .select("itemName")
        .lean();
      const existingNames = new Set(existing.map((i) => i.itemName));
      const toAdd = items.filter((i) => !existingNames.has(i.itemName));

      if (DRY_RUN) {
        toAdd.slice(0, 10).forEach((i) => console.log(`➕ ${i.itemName} — ${i.itemPrice}$ × ${i.itemQuantity}`));
        if (toAdd.length > 10) console.log(`   ... و ${toAdd.length - 10} أخرى`);
        console.log(`\nسيتم إضافة: ${toAdd.length}، موجود مسبقاً: ${existingNames.size}`);
        return;
      }

      if (toAdd.length > 0) {
        const result = await Item.insertMany(toAdd);
        console.log(`✅ تمت إضافة ${result.length} منتج وهمي`);
      }
      if (existingNames.size > 0) {
        console.log(`⏭️  موجود مسبقاً (لم يُضف): ${existingNames.size}`);
      }
    }
    console.log(`📊 عدد المنتجات الآن: ${await Item.countDocuments()}`);
  } catch (error) {
    console.error("❌ خطأ:", error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

seedFakeItems();
