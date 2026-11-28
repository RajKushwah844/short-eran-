# ShortEarn production setup and deployment

**No deployment has been run.** This repository now has Firebase Hosting configuration and a GitHub Actions workflow that can deploy only after a manual `YES` dispatch and the `production` environment approval gate. The expected default public URL after an approved successful deployment is `https://<FIREBASE_PROJECT_ID>.web.app`; no live URL exists until then.

## What is configured in the repository

- Firebase Hosting serves the existing static pages from the repository root and adds HTTPS security/cache headers.
- Firestore rules and composite indexes are included in the deployment target.
- Cloud Functions use Node.js 22. Node.js 20 was decommissioned for Google Cloud Functions on October 30, 2026, so this project uses the supported Node.js 22 runtime.
- `scripts/build-runtime-config.mjs` generates `scripts/runtime-config.js` from public GitHub Actions variables before deployment. Firebase Web SDK settings and the reCAPTCHA App Check site key are public browser configuration, not API secrets.
- Cloudinary credentials are read only by Functions through Firebase Secret Manager. The browser receives a signed-upload signature from the callable function; it never receives `CLOUDINARY_API_SECRET`.
- `.github/workflows/deploy-firebase.yml` has no push trigger. It requires a manual dispatch with `YES`, plus approval by a reviewer if the `production` GitHub Environment is configured to require one.

The Firebase project ID currently present in the existing app configuration is `short-eran-website`. Verify that this is the intended Login-page Firebase project before setting deployment variables or approving a deployment; this repository cannot verify console ownership, billing, enabled services, or the Cloudinary account.

## One-time Firebase setup checklist

- [ ] In the Firebase console, verify or create the intended project. Keep the project ID consistent across the GitHub variable, Web app configuration, Firebase Functions, and the eventual Hosting URL.
- [ ] Register a Firebase Web app in that project and copy its Web SDK configuration into the GitHub **repository variables** listed below. Do not place a service-account key or Cloudinary secret in the web configuration.
- [ ] Authentication → Sign-in method: enable **Email/Password**. Add the eventual `PROJECT_ID.web.app` domain (and any custom domain) under Authentication → Settings → Authorized domains. Login and Signup use the same generated Firebase config.
- [ ] Firestore Database: create a Native-mode database. Choose its location carefully; database location is difficult to change. Functions are configured for `us-central1`, so choose a nearby compatible Firestore location to limit latency and egress.
- [ ] App Check: register the web app with reCAPTCHA v3, configure the reCAPTCHA secret in Firebase App Check, and register the Hosting/custom domains. Put only the **site key** in `SHORTEARN_APPCHECK_SITE_KEY`. The secret belongs in Firebase/Google configuration, never in this repository.
- [ ] Cloud Functions: enable the required Google Cloud APIs and switch the Firebase project to the **Blaze** billing plan. Cloud Functions are required for signed uploads, server-side duration validation, and maintained social counts. Add budget alerts and review usage before allowing real traffic.
- [ ] Create the three Functions secrets in Google Secret Manager (Firebase console Functions secrets or Google Cloud Secret Manager): `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`. Use the values from the intended Cloudinary account. Ensure the Functions runtime service account can access the bound secrets. Never put these values in GitHub workflow YAML, web variables, or `scripts/runtime-config.js`.
- [ ] Confirm the Functions secret names match the `defineSecret()` declarations in `functions/index.js`. Functions bind these secrets only to the signed-upload/finalization callables.
- [ ] Review the included `firestore.rules` and `firestore.indexes.json`; deploy them through the gated workflow. Client writes to videos, usernames, server-maintained counts, private points, and the points ledger remain denied by rules.
- [ ] Configure and test email verification/password reset templates, abuse controls, App Check enforcement, and the Firebase Auth authorized domains before inviting users.

### Cloudinary settings

Use the Cloudinary API secret only from Secret Manager-backed Functions. The app currently accepts MP4, MOV, WebM, and M4V uploads up to 100 MB and 10–180 seconds. `finalizeCloudinaryVideo` looks up the uploaded asset server-side and publishes only after rechecking the Cloudinary duration, format, size, secure URL, and UID-scoped public ID. A Cloudinary upload preset is not used by this signed upload flow. Set account-level usage/credit alerts and monitor video storage and delivery bandwidth.

## GitHub Actions setup (manual, no key files)

1. In GitHub repository Settings → Environments, create an environment named `production`. Require one or more reviewers and optionally restrict deployment branches to the intended release branch. The action pauses at this gate before deployment.
2. In Google Cloud, configure Workload Identity Federation for GitHub Actions and bind its provider to a dedicated deployer service account. Restrict the provider condition to this exact GitHub owner/repository and approved branch. Grant only the Firebase Hosting, Firestore Rules, and Functions deployment permissions required by your organization (including the Cloud Build/Artifact Registry/Cloud Run/Eventarc permissions needed for second-generation Functions and Service Account User on the Functions runtime identity). Do not create or upload a downloaded service-account JSON key.
3. Add the following under GitHub Settings → Secrets and variables → Actions → **Variables**. These are public Firebase Web SDK configuration values or identity names, not Cloudinary credentials:

   - `FIREBASE_PROJECT_ID` — verified Firebase project ID (currently configured in the old app as `short-eran-website`)
   - `FIREBASE_API_KEY`
   - `FIREBASE_AUTH_DOMAIN`
   - `FIREBASE_STORAGE_BUCKET`
   - `FIREBASE_MESSAGING_SENDER_ID`
   - `FIREBASE_APP_ID`
   - `FIREBASE_MEASUREMENT_ID` — optional; can be empty
   - `SHORTEARN_APPCHECK_SITE_KEY` — required public reCAPTCHA v3 site key
   - `GCP_WORKLOAD_IDENTITY_PROVIDER` — full provider resource name
   - `GCP_SERVICE_ACCOUNT` — deployer service-account email

   The generated browser file contains only these public Firebase/App Check values. Firebase Web API keys are not authorization secrets; restrict the key to the expected APIs and domains, and rely on Authentication, App Check, and Firestore Rules for access control.
4. Confirm the required Cloudinary secrets already exist in the target Firebase project and the Functions runtime can access them. They are intentionally not stored as GitHub Actions variables/secrets.
5. Review the exact commit and all workflow inputs. A deployment is triggered only from Actions → **Deploy ShortEarn to Firebase** → Run workflow → `YES`; then the GitHub `production` environment reviewer must approve if that protection is enabled. Selecting `NO`, pushing a commit, or opening a pull request does not deploy.

The workflow uses GitHub OIDC Workload Identity Federation (no persistent Google key), Node.js 22, and Firebase CLI 15.37.0. It generates the runtime config, runs the Functions syntax check as a Firebase predeploy hook, then deploys Hosting, Firestore rules/indexes, and Functions to the selected project.

## Local preflight (optional)

Run these in a trusted local development environment, not by putting secrets in the repository. Set the same public Firebase/App Check values in the shell, then run:

```sh
node scripts/build-runtime-config.mjs --check
npm --prefix functions ci
npm --prefix functions run check
```

The `--check` mode validates that all required public values are present without writing or printing them. The normal generator writes the browser-visible runtime config; generated Firebase Web config is public by design. Do not commit a generated file that points to an unintended Firebase project.

## Post-deployment verification checklist

- [ ] Open the Firebase Hosting URL printed by the workflow and confirm HTTPS works.
- [ ] Check the feed, Login, Signup, password reset, sign-in, sign-out, and profile creation using a test account.
- [ ] Confirm App Check tokens are accepted by `ensureUserProfile`, `createCloudinaryUploadSignature`, and `finalizeCloudinaryVideo`.
- [ ] Upload a short test clip; confirm Cloudinary receives it and Firestore publishes it only after server verification.
- [ ] Test too-short, too-long, unsupported-format, and oversized uploads; each must be rejected.
- [ ] Test likes, comments, follows, views, creator counts, and trending queries against the deployed rules/indexes.
- [ ] Verify rules reject direct client writes to videos, usernames, counts, private user data, and point transactions.
- [ ] Review Firebase Functions/Cloud Logging, App Check metrics, Cloudinary usage, and billing alerts.
- [ ] Add a custom domain through Firebase Hosting only after verifying DNS and Auth/App Check authorized domains.

## Free-tier limits and tradeoffs

- **Firebase Hosting:** the current no-cost allowance is up to 10 GB stored and 10 GB monthly data transfer. Video bytes are delivered by Cloudinary, not Firebase Hosting.
- **Firebase Authentication:** email/password has a no-cost allowance; current published limits depend on provider and usage. See Firebase pricing before launch.
- **Cloud Firestore:** Spark currently includes limited daily reads/writes/deletes and 1 GiB storage; the reviewed Firebase pricing page lists 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day, and 10 GiB/month egress. Apply the included rules and indexes even for a small pilot.
- **Cloud Functions:** this complete ShortEarn feature set is **not Spark-only**. Deploying Functions requires Blaze billing. Blaze includes monthly no-cost invocation/compute allowances, but usage beyond allowances is billable; configure budget alerts and understand that alerts do not cap spending.
- **Cloudinary:** the Free plan currently lists 25 monthly credits shared across product usage. Video storage, transformations, and delivery can consume credits quickly; monitor the account and confirm the current plan/terms.
- **GitHub Actions:** manual deployment avoids automatic releases; GitHub-hosted runner minutes depend on repository/account plan and are separate from Firebase/Cloudinary usage.

Quotas, pricing, regions, and plan availability can change. Verify current terms before production use: [Firebase pricing](https://firebase.google.com/pricing), [Firebase Hosting quotas](https://firebase.google.com/docs/hosting/usage-quotas-pricing), [Cloudinary plans](https://cloudinary.com/pricing), [Functions runtime support](https://cloud.google.com/functions/docs/runtime-support), and [GitHub OIDC with Google Cloud](https://github.com/google-github-actions/auth).
