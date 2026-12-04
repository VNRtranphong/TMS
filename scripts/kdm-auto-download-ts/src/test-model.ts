import fs from "node:fs";
import { findGapXYolo } from "./login.js";

const imagePath = process.argv[2] || "test_captcha_0.png";
if (!fs.existsSync(imagePath)) {
  throw new Error(`Test image does not exist: ${imagePath}`);
}

const [gapX, details] = await findGapXYolo(fs.readFileSync(imagePath), 1);
console.log(`gap x=${gapX}`);
console.log(details);
