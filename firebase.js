import { getApp, getApps, initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getFunctions } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";
import { initializeAppCheck, ReCaptchaV3Provider } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js";

const runtimeConfig = window.SHORTEARN_FIREBASE_CONFIG;
const requiredConfigFields = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId"];
if (!runtimeConfig || requiredConfigFields.some((field) => !String(runtimeConfig[field] || "").trim())) {
  throw new Error("ShortEarn Firebase runtime configuration is missing. Generate scripts/runtime-config.js before hosting the app.");
}

export const firebaseConfig = Object.freeze({
  ...runtimeConfig,
  measurementId: runtimeConfig.measurementId || "",
});

export const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);
export const db = getFirestore(firebaseApp);
export const functions = getFunctions(firebaseApp, "us-central1");

const appCheckSiteKey = window.SHORTEARN_APPCHECK_SITE_KEY;
export const appCheck = appCheckSiteKey
  ? initializeAppCheck(firebaseApp, {
      provider: new ReCaptchaV3Provider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true,
    })
  : null;

