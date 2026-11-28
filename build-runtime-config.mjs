import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const requiredVariables = [
  "FIREBASE_API_KEY",
  "FIREBASE_AUTH_DOMAIN",
  "FIREBASE_PROJECT_ID",
  "FIREBASE_STORAGE_BUCKET",
  "FIREBASE_MESSAGING_SENDER_ID",
  "FIREBASE_APP_ID",
  "SHORTEARN_APPCHECK_SITE_KEY",
];

const missing = requiredVariables.filter((name) => !process.env[name]?.trim());
if (missing.length) {
  console.error(`Missing required public deployment variables: ${missing.join(", ")}`);
  process.exit(1);
}

const config = {
  apiKey: process.env.FIREBASE_API_KEY.trim(),
  authDomain: process.env.FIREBASE_AUTH_DOMAIN.trim(),
  projectId: process.env.FIREBASE_PROJECT_ID.trim(),
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET.trim(),
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID.trim(),
  appId: process.env.FIREBASE_APP_ID.trim(),
  measurementId: process.env.FIREBASE_MEASUREMENT_ID?.trim() || "",
};

if (!/^[a-z0-9-]+$/.test(config.projectId)) {
  console.error("FIREBASE_PROJECT_ID must be a valid lowercase Firebase project ID.");
  process.exit(1);
}

const safeJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");
const output = [
  `window.SHORTEARN_FIREBASE_CONFIG = ${safeJson(config)};`,
  `window.SHORTEARN_APPCHECK_SITE_KEY = ${safeJson(process.env.SHORTEARN_APPCHECK_SITE_KEY.trim())};`,
  "",
].join("\n");

if (process.argv.includes("--check")) {
  console.log("Required public Firebase and App Check settings are present.");
} else {
  const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const outputPath = path.join(projectRoot, "scripts", "runtime-config.js");
  writeFileSync(outputPath, output, { encoding: "utf8", mode: 0o644 });
  console.log("Generated scripts/runtime-config.js from public Firebase deployment settings.");
}
