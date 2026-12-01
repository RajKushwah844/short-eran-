const crypto = require("node:crypto");
const admin = require("firebase-admin");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const cloudinary = require("cloudinary").v2;
const { defineSecret } = require("firebase-functions/params");
const { setGlobalOptions } = require("firebase-functions/v2");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated, onDocumentDeleted } = require("firebase-functions/v2/firestore");

admin.initializeApp();
setGlobalOptions({ region: "us-central1", maxInstances: 10 });

const cloudinaryCloudName = defineSecret("CLOUDINARY_CLOUD_NAME");
const cloudinaryApiKey = defineSecret("CLOUDINARY_API_KEY");
const cloudinaryApiSecret = defineSecret("CLOUDINARY_API_SECRET");
const firestore = getFirestore();
const fieldValue = FieldValue;
const minDuration = 10;
const maxDuration = 180;

function requireUser(request) {
  if (!request.auth?.uid) {
    throw new HttpsError("unauthenticated", "Sign in to use this feature.");
  }
  return request.auth.uid;
}

function requireAppCheck(request) {
  if (!request.app) {
    throw new HttpsError("failed-precondition", "App verification is required. Complete Firebase App Check setup.");
  }
}

function normalizeUsername(name) {
  const base = String(name || "creator")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 12) || "creator";
  return base;
}

function getDurationCategory(seconds) {
  if (seconds <= 30) return "short";
  if (seconds <= 60) return "medium";
  return "long";
}

function assertAppCheckConfigured(request) {
  requireAppCheck(request);
}

function configureCloudinary() {
  cloudinary.config({
    cloud_name: cloudinaryCloudName.value(),
    api_key: cloudinaryApiKey.value(),
    api_secret: cloudinaryApiSecret.value(),
    secure: true,
  });
}

exports.ensureUserProfile = onCall({ enforceAppCheck: true }, async (request) => {
  const uid = requireUser(request);
  assertAppCheckConfigured(request);
  const userRef = firestore.collection("users").doc(uid);
  const privateRef = firestore.collection("usersPrivate").doc(uid);
  const displayName = String(request.data?.displayName || request.auth.token.name || "Creator").trim().slice(0, 60) || "Creator";
  const stem = normalizeUsername(displayName);
  const candidate = `${stem}-${uid.slice(0, 8)}`;
  const usernameRef = firestore.collection("usernames").doc(candidate);

  await firestore.runTransaction(async (transaction) => {
    const [userSnapshot, privateSnapshot, usernameSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(privateRef),
      transaction.get(usernameRef),
    ]);

    if (!userSnapshot.exists) {
      const username = usernameSnapshot.exists && usernameSnapshot.data().uid !== uid
        ? `${normalizeUsername(displayName).slice(0, 8)}-${uid.slice(0, 12)}`
        : candidate;
      const finalUsernameRef = firestore.collection("usernames").doc(username);
      if (username !== candidate) {
        const finalUsernameSnapshot = await transaction.get(finalUsernameRef);
        if (finalUsernameSnapshot.exists && finalUsernameSnapshot.data().uid !== uid) {
          throw new HttpsError("already-exists", "Could not reserve a creator username. Try again.");
        }
      }
      transaction.set(userRef, {
        username,
        usernameLower: username.toLowerCase(),
        displayName,
        photoURL: "",
        bio: "",
        createdAt: fieldValue.serverTimestamp(),
        updatedAt: fieldValue.serverTimestamp(),
        followerCount: 0,
        followingCount: 0,
        videoCount: 0,
      });
      transaction.set(finalUsernameRef, { uid, createdAt: fieldValue.serverTimestamp() });
    } else if (displayName !== userSnapshot.data().displayName) {
      transaction.update(userRef, { displayName, updatedAt: fieldValue.serverTimestamp() });
    }

    if (!privateSnapshot.exists) {
      transaction.set(privateRef, { pointsBalance: 0, createdAt: fieldValue.serverTimestamp() });
    }
  });

  return { ok: true };
});

exports.createCloudinaryUploadSignature = onCall({
  enforceAppCheck: true,
  secrets: [cloudinaryCloudName, cloudinaryApiKey, cloudinaryApiSecret],
}, async (request) => {
  const uid = requireUser(request);
  assertAppCheckConfigured(request);
  const profile = await firestore.collection("users").doc(uid).get();
  if (!profile.exists) {
    throw new HttpsError("failed-precondition", "Finish your creator profile before uploading.");
  }

  configureCloudinary();
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = `short-earn/${uid}/${crypto.randomUUID()}`;
  const paramsToSign = { overwrite: false, public_id: publicId, timestamp };
  const signature = cloudinary.utils.api_sign_request(paramsToSign, cloudinaryApiSecret.value());
  return {
    cloudName: cloudinaryCloudName.value(),
    apiKey: cloudinaryApiKey.value(),
    timestamp,
    publicId,
    signature,
  };
});

exports.finalizeCloudinaryVideo = onCall({
  enforceAppCheck: true,
  secrets: [cloudinaryCloudName, cloudinaryApiKey, cloudinaryApiSecret],
}, async (request) => {
  const uid = requireUser(request);
  assertAppCheckConfigured(request);
  const publicId = String(request.data?.publicId || "");
  const caption = String(request.data?.caption || "").trim().slice(0, 500);
  if (!publicId.startsWith(`short-earn/${uid}/`)) {
    throw new HttpsError("permission-denied", "This upload does not belong to your account.");
  }

  configureCloudinary();
  let asset;
  try {
    asset = await cloudinary.api.resource(publicId, { resource_type: "video", media_metadata: true });
  } catch (error) {
    console.error("Cloudinary asset lookup failed", error);
    throw new HttpsError("not-found", "The uploaded video could not be verified.");
  }

  const durationSeconds = Number(asset.duration);
  const sizeBytes = Number(asset.bytes);
  const allowedFormats = new Set(["mp4", "mov", "webm", "m4v"]);
  if (!Number.isFinite(durationSeconds) || durationSeconds < minDuration || durationSeconds > maxDuration) {
    throw new HttpsError("invalid-argument", "Videos must be between 10 seconds and 3 minutes.");
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes > 100 * 1024 * 1024 || !allowedFormats.has(String(asset.format).toLowerCase())) {
    throw new HttpsError("invalid-argument", "Use an MP4, MOV, WebM, or M4V video under 100 MB.");
  }
  if (!asset.secure_url?.startsWith("https://")) {
    throw new HttpsError("failed-precondition", "Cloudinary did not return a secure video URL.");
  }

  const userSnapshot = await firestore.collection("users").doc(uid).get();
  if (!userSnapshot.exists) {
    throw new HttpsError("failed-precondition", "Your creator profile is not ready.");
  }
  const creator = userSnapshot.data();
  const videoId = crypto.createHash("sha256").update(publicId).digest("hex");
  const videoRef = firestore.collection("videos").doc(videoId);
  const video = {
    ownerUid: uid,
    ownerUsername: creator.username,
    ownerDisplayName: creator.displayName,
    ownerPhotoURL: creator.photoURL || "",
    caption,
    durationSeconds,
    durationCategory: getDurationCategory(durationSeconds),
    publicId,
    secureUrl: asset.secure_url,
    thumbnailUrl: `https://res.cloudinary.com/${cloudinaryCloudName.value()}/video/upload/so_0/${publicId}.jpg`,
    createdAt: fieldValue.serverTimestamp(),
    status: "published",
    likeCount: 0,
    commentCount: 0,
    viewCount: 0,
    trendingScore: 0,
  };

  await firestore.runTransaction(async (transaction) => {
    const existing = await transaction.get(videoRef);
    if (existing.exists) {
      if (existing.data().ownerUid !== uid) {
        throw new HttpsError("permission-denied", "This video is already associated with another account.");
      }
      return;
    }
    transaction.create(videoRef, video);
  });
  return { videoId, durationSeconds, durationCategory: getDurationCategory(durationSeconds) };
});

function eventReceipt(event, kind) {
  const id = crypto.createHash("sha256").update(`${kind}:${event.id}`).digest("hex");
  return firestore.collection("functionEventReceipts").doc(id);
}

async function incrementVideo(event, videoId, field, amount, trendAmount = amount, kind = field) {
  if (!videoId) return;
  const videoRef = firestore.collection("videos").doc(videoId);
  const receiptRef = eventReceipt(event, kind);
  await firestore.runTransaction(async (transaction) => {
    const receipt = await transaction.get(receiptRef);
    if (receipt.exists) return;
    const video = await transaction.get(videoRef);
    if (!video.exists) return;
    transaction.update(videoRef, {
      [field]: fieldValue.increment(amount),
      trendingScore: fieldValue.increment(trendAmount),
    });
    transaction.create(receiptRef, {
      expiresAt: Timestamp.fromMillis(Date.now() + 45 * 24 * 60 * 60 * 1000),
    });
  });
}

exports.likeCreated = onDocumentCreated("videos/{videoId}/likes/{uid}", async (event) => {
  await incrementVideo(event, event.params.videoId, "likeCount", 1, 3, "like-created");
});

exports.likeDeleted = onDocumentDeleted("videos/{videoId}/likes/{uid}", async (event) => {
  await incrementVideo(event, event.params.videoId, "likeCount", -1, -3, "like-deleted");
});

exports.commentCreated = onDocumentCreated("videos/{videoId}/comments/{commentId}", async (event) => {
  await incrementVideo(event, event.params.videoId, "commentCount", 1, 4, "comment-created");
});

exports.commentDeleted = onDocumentDeleted("videos/{videoId}/comments/{commentId}", async (event) => {
  await incrementVideo(event, event.params.videoId, "commentCount", -1, -4, "comment-deleted");
});

exports.viewCreated = onDocumentCreated("videos/{videoId}/views/{uid}", async (event) => {
  await incrementVideo(event, event.params.videoId, "viewCount", 1, 1, "view-created");
});

async function adjustFollowCounts(event, delta, kind) {
  const { uid, targetUid } = event.params;
  const followerRef = firestore.collection("users").doc(uid);
  const creatorRef = firestore.collection("users").doc(targetUid);
  const receiptRef = eventReceipt(event, kind);
  await firestore.runTransaction(async (transaction) => {
    const receipt = await transaction.get(receiptRef);
    if (receipt.exists) return;
    const [follower, creator] = await Promise.all([transaction.get(followerRef), transaction.get(creatorRef)]);
    if (!follower.exists || !creator.exists) return;
    transaction.update(followerRef, { followingCount: fieldValue.increment(delta) });
    transaction.update(creatorRef, { followerCount: fieldValue.increment(delta) });
    transaction.create(receiptRef, {
      expiresAt: Timestamp.fromMillis(Date.now() + 45 * 24 * 60 * 60 * 1000),
    });
  });
}

exports.followCreated = onDocumentCreated("users/{uid}/following/{targetUid}", async (event) => {
  await adjustFollowCounts(event, 1, "follow-created");
});

exports.followDeleted = onDocumentDeleted("users/{uid}/following/{targetUid}", async (event) => {
  await adjustFollowCounts(event, -1, "follow-deleted");
});

exports.videoCreated = onDocumentCreated("videos/{videoId}", async (event) => {
  const uid = event.data?.data()?.ownerUid;
  if (!uid) return;
  const userRef = firestore.collection("users").doc(uid);
  const receiptRef = eventReceipt(event, "video-created");
  await firestore.runTransaction(async (transaction) => {
    const receipt = await transaction.get(receiptRef);
    if (receipt.exists) return;
    const user = await transaction.get(userRef);
    if (!user.exists) return;
    transaction.update(userRef, { videoCount: fieldValue.increment(1) });
    transaction.create(receiptRef, {
      expiresAt: Timestamp.fromMillis(Date.now() + 45 * 24 * 60 * 60 * 1000),
    });
  });
});
            
