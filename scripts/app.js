import { auth, db, functions } from "./firebase.js";
import {
  addDoc,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  where,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";

const PAGE_SIZE = 18;
const MIN_VIDEO_SECONDS = 10;
const MAX_VIDEO_SECONDS = 180;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const FIRESTORE_READ_TIMEOUT_MS = 9000;
const allowedVideoTypes = new Set(["video/mp4", "video/quicktime", "video/webm", "video/x-m4v"]);

const elements = {
  feedScroller: document.querySelector("#feedScroller"),
  reelList: document.querySelector("#reelList"),
  feedState: document.querySelector("#feedState"),
  explorePanel: document.querySelector("#explorePanel"),
  loginLink: document.querySelector("#loginLink"),
  userChip: document.querySelector("#userChip"),
  headerAvatar: document.querySelector("#headerAvatar"),
  welcomeAvatar: document.querySelector("#welcomeAvatar"),
  welcomeTitle: document.querySelector("#welcomeTitle"),
  welcomeCopy: document.querySelector("#welcomeCopy"),
  welcomeAction: document.querySelector("#welcomeAction"),
  pointsBalance: document.querySelector("#pointsBalance"),
  creatorSearch: document.querySelector("#creatorSearch"),
  creatorResults: document.querySelector("#creatorResults"),
  exploreVideos: document.querySelector("#exploreVideos"),
  commentsDialog: document.querySelector("#commentsDialog"),
  commentsList: document.querySelector("#commentsList"),
  commentForm: document.querySelector("#commentForm"),
  commentInput: document.querySelector("#commentInput"),
  commentTotal: document.querySelector("#commentTotal"),
  uploadDialog: document.querySelector("#uploadDialog"),
  uploadForm: document.querySelector("#uploadForm"),
  videoFile: document.querySelector("#videoFile"),
  fileName: document.querySelector("#fileName"),
  filePrompt: document.querySelector("#filePrompt"),
  captionInput: document.querySelector("#captionInput"),
  durationNote: document.querySelector("#durationNote"),
  uploadSubmit: document.querySelector("#uploadSubmit"),
  uploadProgress: document.querySelector("#uploadProgress"),
  uploadStatus: document.querySelector("#uploadStatus"),
  progressFill: document.querySelector("#progressFill"),
  profileDialog: document.querySelector("#profileDialog"),
  profileHandle: document.querySelector("#profileHandle"),
  profileAvatar: document.querySelector("#profileAvatar"),
  profileName: document.querySelector("#profileName"),
  profileBio: document.querySelector("#profileBio"),
  profileVideoCount: document.querySelector("#profileVideoCount"),
  profileFollowerCount: document.querySelector("#profileFollowerCount"),
  profileFollowingCount: document.querySelector("#profileFollowingCount"),
  profileFollowButton: document.querySelector("#profileFollowButton"),
  profileReels: document.querySelector("#profileReels"),
  toast: document.querySelector("#toast"),
};

const state = {
  mode: "feed",
  duration: "all",
  user: null,
  profile: null,
  videos: [],
  lastDocument: null,
  hasMore: true,
  isLoading: false,
  feedRequestId: 0,
  activeCommentVideoId: null,
  activeProfileUid: null,
  selectedFile: null,
  selectedDuration: null,
  likedVideoIds: new Set(),
  followingUids: new Set(),
  viewedVideoIds: new Set(),
  targetVideoId: null,
  observer: null,
  toastTimer: null,
};

const iconPaths = {
  heart: '<path d="M20.8 8.8c0 5.3-8.8 10.1-8.8 10.1S3.2 14.1 3.2 8.8A4.6 4.6 0 0 1 12 6.2a4.6 4.6 0 0 1 8.8 2.6Z"/>',
  comment: '<path d="M20 11.5a7.8 7.8 0 0 1-8 7.5 8.8 8.8 0 0 1-3.5-.7L4 20l1.4-3.7A7.2 7.2 0 0 1 4 11.5 7.8 7.8 0 0 1 12 4a7.8 7.8 0 0 1 8 7.5Z"/><path d="M8.5 11.5h.01m3.5 0h.01m3.5 0h.01"/>',
  share: '<path d="M14 5 20 8.5 14 12V9.8C9.2 9.8 6 12.2 4 17c.4-6.2 3.5-10 10-10V5Z"/><path d="M5 20h14"/>',
  play: '<path d="m9 6 10 6-10 6z"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
};

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = iconPaths[name] || "";
  return svg;
}

function initials(name = "ShortEarn") {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "S";
}

function formatCount(value = 0) {
  const count = Number(value) || 0;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}m`;
  if (count >= 10_000) return `${Math.floor(count / 1_000)}k`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return new Intl.NumberFormat().format(count);
}

function formatDuration(seconds = 0) {
  const duration = Math.max(0, Math.floor(Number(seconds) || 0));
  if (duration >= 60) return `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, "0")}`;
  return `0:${String(duration).padStart(2, "0")}`;
}

function durationLabel(category) {
  return ({ short: "SHORT · 10–30S", medium: "MEDIUM · 30–60S", long: "LONG · 1–3M" })[category] || "REEL";
}

function setAvatar(element, name, imageUrl) {
  element.replaceChildren();
  if (imageUrl) {
    const image = document.createElement("img");
    image.src = imageUrl;
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.onerror = () => {
      element.textContent = initials(name);
    };
    element.append(image);
  } else {
    element.textContent = initials(name);
  }
}

function withReadTimeout(promise) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = window.setTimeout(() => reject(new Error("Firestore did not respond. Check project setup and connectivity.")), FIRESTORE_READ_TIMEOUT_MS);
    }),
  ]).finally(() => window.clearTimeout(timer));
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => elements.toast.classList.remove("is-visible"), 3100);
}

function showFeedState(title, copy, actionLabel = "", action = null, loading = false) {
  elements.feedState.replaceChildren();
  elements.feedState.classList.remove("is-hidden");
  if (loading) {
    const loader = document.createElement("span");
    loader.className = "loader";
    loader.setAttribute("aria-hidden", "true");
    elements.feedState.append(loader);
  } else {
    const mark = document.createElement("span");
    mark.className = "state-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = "S";
    const heading = document.createElement("strong");
    heading.textContent = title;
    elements.feedState.append(mark, heading);
  }
  const description = document.createElement("p");
  description.textContent = copy;
  elements.feedState.append(description);
  if (actionLabel && action) {
    const button = document.createElement("button");
    button.className = "state-action";
    button.type = "button";
    button.textContent = actionLabel;
    button.addEventListener("click", action);
    elements.feedState.append(button);
  }
}

function queryForFeed(cursor = null) {
  const constraints = [where("status", "==", "published")];
  if (state.duration !== "all") constraints.push(where("durationCategory", "==", state.duration));
  if (state.mode === "trending") {
    constraints.push(orderBy("trendingScore", "desc"), orderBy("createdAt", "desc"));
  } else {
    constraints.push(orderBy("createdAt", "desc"));
  }
  if (cursor) constraints.push(startAfter(cursor));
  constraints.push(limit(PAGE_SIZE));
  return query(collection(db, "videos"), ...constraints);
}

async function loadFeed(reset = true) {
  if (state.isLoading && !reset) return;
  if (!reset && !state.hasMore) return;
  const requestId = reset ? ++state.feedRequestId : state.feedRequestId;
  if (reset) {
    state.videos = [];
    state.lastDocument = null;
    state.hasMore = true;
    elements.reelList.replaceChildren();
    showFeedState("A little more to discover.", "Loading the latest reels from the community.", "", null, true);
  }
  state.isLoading = true;
  try {
    const snapshot = await withReadTimeout(getDocs(queryForFeed(reset ? null : state.lastDocument)));
    if (requestId !== state.feedRequestId) return;
    const nextVideos = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
    state.videos = reset ? nextVideos : [...state.videos, ...nextVideos];
    state.lastDocument = snapshot.docs.at(-1) || state.lastDocument;
    state.hasMore = snapshot.docs.length === PAGE_SIZE;
    if (!state.videos.length) {
      elements.reelList.replaceChildren();
      showFeedState(
        state.mode === "trending" ? "Your next favorite is on its way." : "The feed is taking a breath.",
        state.duration === "all" ? "No reels are published yet. Be the first creator to share a moment." : `No ${state.duration} reels yet. Try another length or be the first to post one.`,
        state.user ? "Upload a reel" : "Create an account",
        state.user ? openUploadDialog : () => { window.location.href = "Signup.html"; },
      );
      return;
    }
    elements.feedState.classList.add("is-hidden");
    renderFeed();
    if (state.targetVideoId) {
      const target = elements.reelList.querySelector(`[data-video-id="${CSS.escape(state.targetVideoId)}"]`);
      target?.scrollIntoView({ block: "start" });
      state.targetVideoId = null;
    }
  } catch (error) {
    if (requestId !== state.feedRequestId) return;
    console.error("[ShortEarn] Feed query failed", error);
    elements.reelList.replaceChildren();
    showFeedState("The feed needs a quick setup.", "Firestore is not ready or the feed index has not been applied yet.", "Check setup", () => showToast("Enable Firestore and apply the included rules and indexes."));
  } finally {
    if (requestId === state.feedRequestId) state.isLoading = false;
  }
}

function createAvatar(name, imageUrl, className = "creator-avatar") {
  const avatar = document.createElement("span");
  avatar.className = `avatar ${className}`;
  setAvatar(avatar, name, imageUrl);
  return avatar;
}

function createActionButton(name, label, count, onClick, active = false) {
  const button = document.createElement("button");
  button.className = `reel-action${active ? ` is-${name === "heart" ? "liked" : "following"}` : ""}`;
  button.type = "button";
  button.setAttribute("aria-label", `${label}${count ? `, ${formatCount(count)}` : ""}`);
  button.setAttribute("aria-pressed", String(active));
  const circle = document.createElement("span");
  circle.className = "action-icon";
  circle.append(icon(name));
  button.append(circle);
  if (count !== "" && count !== null && count !== undefined) {
    const countLabel = document.createElement("span");
    countLabel.className = "action-count";
    countLabel.textContent = formatCount(count);
    button.append(countLabel);
  }
  button.addEventListener("click", onClick);
  return button;
}

function createReel(video) {
  const reel = document.createElement("article");
  reel.className = "reel";
  reel.dataset.videoId = video.id;
  reel.setAttribute("aria-label", `Video by ${video.ownerDisplayName || video.ownerUsername || "a creator"}`);

  if (video.secureUrl && /^https:\/\//i.test(video.secureUrl)) {
    const media = document.createElement("video");
    media.className = "reel-media";
    media.src = video.secureUrl;
    if (video.thumbnailUrl && /^https:\/\//i.test(video.thumbnailUrl)) media.poster = video.thumbnailUrl;
    media.loop = true;
    media.muted = true;
    media.playsInline = true;
    media.preload = "metadata";
    media.setAttribute("aria-label", video.caption || `ShortEarn reel by ${video.ownerDisplayName || "creator"}`);
    reel.append(media);
  } else {
    const surface = document.createElement("div");
    surface.className = "reel-surface";
    surface.setAttribute("aria-hidden", "true");
    reel.append(surface);
  }

  const shade = document.createElement("div");
  shade.className = "reel-shade";
  shade.setAttribute("aria-hidden", "true");
  const topLine = document.createElement("div");
  topLine.className = "reel-topline";
  const liveLabel = document.createElement("span");
  liveLabel.className = "reel-label";
  const liveDot = document.createElement("span");
  liveDot.className = "live-dot";
  const labelText = document.createElement("span");
  labelText.textContent = state.mode === "trending" ? "TRENDING NOW" : "MADE TO MOVE YOU";
  liveLabel.append(liveDot, labelText);
  const tag = document.createElement("span");
  tag.className = "duration-tag";
  tag.textContent = durationLabel(video.durationCategory);
  topLine.append(liveLabel, tag);

  const overlay = document.createElement("div");
  overlay.className = "reel-overlay";
  const creatorLine = document.createElement("div");
  creatorLine.className = "creator-line";
  const avatarButton = document.createElement("button");
  avatarButton.className = "creator-avatar-button";
  avatarButton.type = "button";
  avatarButton.setAttribute("aria-label", `View ${video.ownerDisplayName || video.ownerUsername || "creator"}'s profile`);
  avatarButton.append(createAvatar(video.ownerDisplayName || video.ownerUsername, video.ownerPhotoURL));
  avatarButton.addEventListener("click", () => openProfile(video.ownerUid));
  const nameWrap = document.createElement("div");
  const creatorName = document.createElement("button");
  creatorName.className = "creator-name";
  creatorName.type = "button";
  creatorName.textContent = video.ownerDisplayName || video.ownerUsername || "ShortEarn creator";
  creatorName.addEventListener("click", () => openProfile(video.ownerUid));
  const handle = document.createElement("span");
  handle.className = "creator-handle";
  handle.textContent = video.ownerUsername ? `@${video.ownerUsername}` : "@creator";
  nameWrap.append(creatorName, handle);
  const follow = document.createElement("button");
  follow.className = `follow-inline${state.followingUids.has(video.ownerUid) ? " is-following" : ""}`;
  follow.type = "button";
  follow.textContent = state.followingUids.has(video.ownerUid) ? "Following" : "Follow +";
  follow.setAttribute("aria-label", `${state.followingUids.has(video.ownerUid) ? "Unfollow" : "Follow"} ${creatorName.textContent}`);
  follow.setAttribute("aria-pressed", String(state.followingUids.has(video.ownerUid)));
  follow.addEventListener("click", () => toggleFollow(video.ownerUid, follow));
  creatorLine.append(avatarButton, nameWrap, follow);

  const caption = document.createElement("p");
  caption.className = "reel-caption";
  caption.textContent = video.caption || "A moment worth sharing.";
  const meta = document.createElement("div");
  meta.className = "reel-meta";
  const duration = document.createElement("span");
  duration.append(icon("play"), document.createTextNode(formatDuration(video.durationSeconds)));
  const views = document.createElement("span");
  views.append(icon("eye"), document.createTextNode(`${formatCount(video.viewCount)} views`));
  meta.append(duration, views);
  overlay.append(creatorLine, caption, meta);

  const actions = document.createElement("div");
  actions.className = "reel-actions";
  const avatarAction = document.createElement("button");
  avatarAction.className = "reel-action creator-avatar-action";
  avatarAction.type = "button";
  avatarAction.setAttribute("aria-label", `View ${creatorName.textContent}'s profile`);
  avatarAction.append(createAvatar(video.ownerDisplayName || video.ownerUsername, video.ownerPhotoURL, "action-avatar"));
  avatarAction.addEventListener("click", () => openProfile(video.ownerUid));
  actions.append(
    avatarAction,
    createActionButton("heart", "Like", video.likeCount, () => toggleLike(video, reel), state.likedVideoIds.has(video.id)),
    createActionButton("comment", "Comments", video.commentCount, () => openComments(video)),
    createActionButton("share", "Share", "", () => shareVideo(video)),
  );

  reel.append(shade, topLine, overlay, actions);
  return reel;
}

function renderFeed() {
  state.observer?.disconnect();
  elements.reelList.replaceChildren(...state.videos.map(createReel));
  state.observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const media = entry.target.querySelector("video");
      if (!media) continue;
      if (entry.isIntersecting && entry.intersectionRatio >= 0.7) {
        document.querySelectorAll(".reel-media").forEach((other) => {
          if (other !== media) other.pause();
        });
        media.play().catch(() => {});
        recordView(entry.target.dataset.videoId);
      } else {
        media.pause();
      }
    }
  }, { root: elements.feedScroller, threshold: [0, 0.7, 1] });
  elements.reelList.querySelectorAll(".reel").forEach((reel) => state.observer.observe(reel));
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll("[data-mode]").forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle("is-active", active);
    if (button.getAttribute("role") === "tab") {
      button.setAttribute("aria-selected", String(active));
    } else {
      button.setAttribute("aria-pressed", String(active));
    }
  });
  const isExplore = mode === "explore";
  document.querySelector(".feed-toolbar").classList.toggle("is-hidden", isExplore);
  elements.feedScroller.classList.toggle("is-hidden", isExplore);
  elements.explorePanel.classList.toggle("is-hidden", !isExplore);
  document.querySelector(".feed-footer-hint").classList.toggle("is-hidden", isExplore);
  if (!isExplore) {
    elements.feedScroller.scrollTop = 0;
    loadFeed(true);
  } else {
    loadExplore();
  }
}

async function loadExplore() {
  elements.creatorResults.replaceChildren();
  const loading = document.createElement("p");
  loading.className = "muted-copy";
  loading.textContent = "Finding a few good people…";
  elements.creatorResults.append(loading);
  try {
    const [people, videos] = await Promise.all([
      withReadTimeout(getDocs(query(collection(db, "users"), orderBy("followerCount", "desc"), limit(6)))),
      withReadTimeout(getDocs(query(collection(db, "videos"), where("status", "==", "published"), orderBy("trendingScore", "desc"), limit(6)))),
    ]);
    renderCreatorResults(people.docs.map((entry) => ({ uid: entry.id, ...entry.data() })));
    renderExploreVideos(videos.docs.map((entry) => ({ id: entry.id, ...entry.data() })));
  } catch (error) {
    console.error("[ShortEarn] Explore query failed", error);
    elements.creatorResults.replaceChildren();
    const message = document.createElement("p");
    message.className = "muted-copy";
    message.textContent = "Creator discovery will appear once Firestore is set up.";
    elements.creatorResults.append(message);
  }
}

function renderCreatorResults(creators) {
  elements.creatorResults.replaceChildren();
  if (!creators.length) {
    const message = document.createElement("p");
    message.className = "muted-copy";
    message.textContent = "No creators yet. Your profile can be the first one people discover.";
    elements.creatorResults.append(message);
    return;
  }
  creators.forEach((creator) => {
    const button = document.createElement("button");
    button.className = "creator-card";
    button.type = "button";
    const avatar = createAvatar(creator.displayName || creator.username, creator.photoURL, "");
    const copy = document.createElement("span");
    copy.className = "creator-card-copy";
    const name = document.createElement("strong");
    name.textContent = creator.displayName || creator.username || "Creator";
    const followers = document.createElement("span");
    followers.textContent = `${formatCount(creator.followerCount)} followers`;
    copy.append(name, followers);
    button.append(avatar, copy);
    button.addEventListener("click", () => openProfile(creator.uid));
    elements.creatorResults.append(button);
  });
}

function renderExploreVideos(videos) {
  elements.exploreVideos.replaceChildren();
  if (!videos.length) {
    const message = document.createElement("p");
    message.className = "muted-copy";
    message.textContent = "Published reels will appear here.";
    elements.exploreVideos.append(message);
    return;
  }
  videos.forEach((video) => {
    const button = document.createElement("button");
    button.className = "explore-video";
    button.type = "button";
    button.setAttribute("aria-label", `Open reel by ${video.ownerDisplayName || video.ownerUsername || "creator"}`);
    const title = document.createElement("span");
    title.textContent = video.caption || `@${video.ownerUsername || "creator"}`;
    button.append(title);
    button.addEventListener("click", () => {
      state.targetVideoId = video.id;
      setMode("feed");
    });
    elements.exploreVideos.append(button);
  });
}

function applyDuration(duration) {
  state.duration = duration;
  document.querySelectorAll("[data-duration]").forEach((button) => {
    const active = button.dataset.duration === duration;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  setMode("feed");
}

async function searchCreators(rawQuery) {
  const term = rawQuery.trim().toLowerCase().replace(/^@/, "");
  if (!term) {
    loadExplore();
    return;
  }
  try {
    const people = await withReadTimeout(getDocs(query(
      collection(db, "users"),
      where("usernameLower", ">=", term),
      where("usernameLower", "<=", `${term}\uf8ff`),
      orderBy("usernameLower"),
      limit(12),
    )));
    renderCreatorResults(people.docs.map((entry) => ({ uid: entry.id, ...entry.data() })));
    if (!people.size) {
      const message = document.createElement("p");
      message.className = "muted-copy";
      message.textContent = "No creator found with that username.";
      elements.creatorResults.append(message);
    }
  } catch (error) {
    console.error("[ShortEarn] Creator search failed", error);
    elements.creatorResults.replaceChildren();
    const message = document.createElement("p");
    message.className = "muted-copy";
    message.textContent = "Creator search will work after Firestore is configured.";
    elements.creatorResults.append(message);
  }
}

async function toggleLike(video, reel) {
  if (!state.user) return requireLogin("Sign in to save your likes.");
  const likeRef = doc(db, "videos", video.id, "likes", state.user.uid);
  const button = [...reel.querySelectorAll(".reel-action")].find((item) => item.getAttribute("aria-label").startsWith("Like"));
  try {
    if (state.likedVideoIds.has(video.id)) {
      await deleteDoc(likeRef);
      state.likedVideoIds.delete(video.id);
      button?.classList.remove("is-liked");
      button?.setAttribute("aria-pressed", "false");
    } else {
      await setDoc(likeRef, { ownerUid: state.user.uid, createdAt: serverTimestamp() });
      state.likedVideoIds.add(video.id);
      button?.classList.add("is-liked");
      button?.setAttribute("aria-pressed", "true");
    }
    const count = button?.querySelector(".action-count");
    if (count) count.textContent = formatCount(Math.max(0, Number(video.likeCount || 0) + (state.likedVideoIds.has(video.id) ? 1 : -1)));
  } catch (error) {
    console.error("[ShortEarn] Like failed", error);
    showToast("Could not update your like. Check Firestore rules and try again.");
  }
}

async function toggleFollow(uid, button) {
  if (!uid || uid === state.user?.uid) {
    if (!state.user) requireLogin("Sign in to follow creators.");
    return;
  }
  if (!state.user) return requireLogin("Sign in to follow creators.");
  const followRef = doc(db, "users", state.user.uid, "following", uid);
  const wasFollowing = state.followingUids.has(uid);
  button.disabled = true;
  try {
    if (wasFollowing) {
      await deleteDoc(followRef);
      state.followingUids.delete(uid);
    } else {
      await setDoc(followRef, { targetUid: uid, createdAt: serverTimestamp() });
      state.followingUids.add(uid);
    }
    updateFollowButton(button, state.followingUids.has(uid));
    if (state.activeProfileUid === uid) updateProfileFollowButton();
  } catch (error) {
    console.error("[ShortEarn] Follow failed", error);
    showToast("Could not update your follow. Check Firestore rules and try again.");
  } finally {
    button.disabled = false;
  }
}

function updateFollowButton(button, following) {
  if (!button) return;
  if (button.classList.contains("follow-inline")) {
    button.classList.toggle("is-following", following);
    button.textContent = following ? "Following" : "Follow +";
    button.setAttribute("aria-pressed", String(following));
    button.setAttribute("aria-label", `${following ? "Unfollow" : "Follow"} ${button.parentElement?.querySelector(".creator-name")?.textContent || "creator"}`);
  } else {
    button.textContent = following ? "Following" : "Follow creator";
    button.setAttribute("aria-pressed", String(following));
  }
}

async function recordView(videoId) {
  if (!state.user || !videoId || state.viewedVideoIds.has(videoId)) return;
  state.viewedVideoIds.add(videoId);
  const viewRef = doc(db, "videos", videoId, "views", state.user.uid);
  try {
    const existing = await getDoc(viewRef);
    if (!existing.exists()) {
      await setDoc(viewRef, { ownerUid: state.user.uid, createdAt: serverTimestamp() });
    }
  } catch (error) {
    if (error.code !== "permission-denied") console.warn("[ShortEarn] View count was not recorded", error);
  }
}

async function openComments(video) {
  state.activeCommentVideoId = video.id;
  elements.commentTotal.textContent = formatCount(video.commentCount || 0);
  elements.commentsList.replaceChildren();
  const loading = document.createElement("p");
  loading.className = "comment-empty";
  loading.textContent = "Loading the conversation…";
  elements.commentsList.append(loading);
  elements.commentsDialog.showModal();
  try {
    const comments = await withReadTimeout(getDocs(query(collection(db, "videos", video.id, "comments"), orderBy("createdAt", "asc"), limit(50))));
    elements.commentsList.replaceChildren();
    if (!comments.size) {
      const empty = document.createElement("p");
      empty.className = "comment-empty";
      empty.textContent = "Be the first to leave a thoughtful comment.";
      elements.commentsList.append(empty);
      return;
    }
    const profiles = new Map();
    await Promise.all(comments.docs.map(async (commentDoc) => {
      const comment = commentDoc.data();
      let profile = profiles.get(comment.ownerUid);
      if (!profile) {
        try {
          const profileSnapshot = await getDoc(doc(db, "users", comment.ownerUid));
          profile = profileSnapshot.exists() ? profileSnapshot.data() : {};
        } catch {
          profile = {};
        }
        profiles.set(comment.ownerUid, profile);
      }
      const row = document.createElement("div");
      row.className = "comment-item";
      row.append(createAvatar(profile.displayName || comment.ownerUsername, profile.photoURL, ""));
      const body = document.createElement("div");
      body.className = "comment-body";
      const author = document.createElement("strong");
      author.textContent = profile.displayName || comment.ownerUsername || "Creator";
      const text = document.createElement("p");
      text.textContent = comment.text;
      body.append(author, text);
      row.append(body);
      elements.commentsList.append(row);
    }));
  } catch (error) {
    console.error("[ShortEarn] Comments failed", error);
    elements.commentsList.replaceChildren();
    const message = document.createElement("p");
    message.className = "comment-empty";
    message.textContent = "Comments will appear once Firestore is configured.";
    elements.commentsList.append(message);
  }
}

async function submitComment(event) {
  event.preventDefault();
  if (!state.user) return requireLogin("Sign in to join the conversation.");
  const text = elements.commentInput.value.trim();
  if (!text || !state.activeCommentVideoId) return;
  elements.commentInput.disabled = true;
  try {
    const ownProfile = state.profile || {};
    await addDoc(collection(db, "videos", state.activeCommentVideoId, "comments"), {
      ownerUid: state.user.uid,
      ownerUsername: ownProfile.username || `creator-${state.user.uid.slice(0, 6)}`,
      text,
      createdAt: serverTimestamp(),
    });
    elements.commentInput.value = "";
    showToast("Your comment is in.");
    const video = state.videos.find((item) => item.id === state.activeCommentVideoId);
    if (video) await openComments(video);
  } catch (error) {
    console.error("[ShortEarn] Comment failed", error);
    showToast("Could not post your comment. Check Firestore setup and try again.");
  } finally {
    elements.commentInput.disabled = false;
  }
}

async function shareVideo(video) {
  const url = new URL(window.location.href);
  url.searchParams.set("video", video.id);
  const shareData = { title: "A ShortEarn reel", text: video.caption || "Watch this reel on ShortEarn", url: url.href };
  try {
    if (navigator.share) {
      await navigator.share(shareData);
    } else {
      await navigator.clipboard.writeText(url.href);
      showToast("Reel link copied.");
    }
  } catch (error) {
    if (error.name !== "AbortError") showToast("Could not share this reel from this browser.");
  }
}

async function openProfile(uid) {
  if (!uid) return;
  state.activeProfileUid = uid;
  elements.profileDialog.showModal();
  elements.profileName.textContent = "Loading profile…";
  elements.profileHandle.textContent = "";
  elements.profileBio.textContent = "";
  elements.profileReels.replaceChildren();
  elements.profileFollowButton.classList.add("is-hidden");
  try {
    const [profileSnapshot, reelsSnapshot] = await Promise.all([
      withReadTimeout(getDoc(doc(db, "users", uid))),
      withReadTimeout(getDocs(query(collection(db, "videos"), where("ownerUid", "==", uid), where("status", "==", "published"), orderBy("createdAt", "desc"), limit(30)))),
    ]);
    if (!profileSnapshot.exists()) {
      elements.profileName.textContent = "Creator not found";
      elements.profileBio.textContent = "This profile may no longer be available.";
      return;
    }
    const profile = profileSnapshot.data();
    elements.profileHandle.textContent = profile.username ? `@${profile.username}` : "SHORT EARN CREATOR";
    elements.profileName.textContent = profile.displayName || profile.username || "Creator";
    elements.profileBio.textContent = profile.bio || "Here for the moments worth sharing.";
    setAvatar(elements.profileAvatar, profile.displayName || profile.username, profile.photoURL);
    elements.profileVideoCount.textContent = formatCount(profile.videoCount || reelsSnapshot.size);
    elements.profileFollowerCount.textContent = formatCount(profile.followerCount);
    elements.profileFollowingCount.textContent = formatCount(profile.followingCount);
    elements.profileFollowButton.classList.remove("is-hidden");
    elements.profileFollowButton.disabled = state.user?.uid === uid;
    updateFollowButton(elements.profileFollowButton, state.followingUids.has(uid));
    elements.profileFollowButton.onclick = () => toggleFollow(uid, elements.profileFollowButton);
    renderProfileReels(reelsSnapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() })));
  } catch (error) {
    console.error("[ShortEarn] Profile failed", error);
    elements.profileName.textContent = "Profile unavailable";
    elements.profileBio.textContent = "Creator profiles appear after Firestore has been configured.";
  }
}

function renderProfileReels(videos) {
  elements.profileReels.replaceChildren();
  if (!videos.length) {
    const empty = document.createElement("p");
    empty.className = "profile-empty";
    empty.textContent = "This creator has not published a reel yet.";
    elements.profileReels.append(empty);
    return;
  }
  videos.forEach((video) => {
    const tile = document.createElement("button");
    tile.className = "profile-reel-tile";
    tile.type = "button";
    tile.setAttribute("aria-label", `Watch ${video.caption || "creator reel"}`);
    const label = document.createElement("span");
    label.textContent = video.caption || formatDuration(video.durationSeconds);
    tile.append(label);
    tile.addEventListener("click", () => {
      elements.profileDialog.close();
      state.targetVideoId = video.id;
      setMode("feed");
    });
    elements.profileReels.append(tile);
  });
}

function updateProfileFollowButton() {
  if (!state.activeProfileUid) return;
  updateFollowButton(elements.profileFollowButton, state.followingUids.has(state.activeProfileUid));
}

function requireLogin(message) {
  showToast(message);
  window.setTimeout(() => { window.location.href = "Login.html"; }, 650);
}

function updateAccountUI(user, profile) {
  state.user = user;
  state.profile = profile || null;
  elements.loginLink.classList.toggle("is-hidden", Boolean(user));
  elements.userChip.classList.toggle("is-hidden", !user);
  const displayName = profile?.displayName || user?.displayName || "ShortEarn";
  setAvatar(elements.headerAvatar, displayName, profile?.photoURL || user?.photoURL);
  setAvatar(elements.welcomeAvatar, displayName, profile?.photoURL || user?.photoURL);
  elements.welcomeTitle.textContent = user ? `Good to see you, ${displayName.split(" ")[0]}.` : "Your people are here.";
  elements.welcomeCopy.textContent = user ? "Follow creators and collect the moments you love." : "Find creators who make your day a little brighter.";
  elements.welcomeAction.textContent = user ? "View your profile ↗" : "Explore creators ↗";
  elements.pointsBalance.textContent = formatCount(profile?.pointsBalance || 0);
}

async function loadSocialState(user) {
  if (!user) {
    state.likedVideoIds = new Set();
    state.followingUids = new Set();
    return;
  }
  const [followsSnapshot, likesSnapshot, profileSnapshot, privateSnapshot] = await Promise.all([
    withReadTimeout(getDocs(collection(db, "users", user.uid, "following"))),
    withReadTimeout(getDocs(query(collectionGroup(db, "likes"), where("ownerUid", "==", user.uid), limit(500)))),
    withReadTimeout(getDoc(doc(db, "users", user.uid))),
    withReadTimeout(getDoc(doc(db, "usersPrivate", user.uid))),
  ]);
  state.followingUids = new Set(followsSnapshot.docs.map((entry) => entry.id));
  state.likedVideoIds = new Set(likesSnapshot.docs.map((entry) => entry.ref.parent.parent.id));
  state.profile = {
    ...(profileSnapshot.exists() ? profileSnapshot.data() : {}),
    pointsBalance: privateSnapshot.exists() ? privateSnapshot.data().pointsBalance || 0 : 0,
  };
  updateAccountUI(user, state.profile);
  renderFeed();
}

function classifyDuration(seconds) {
  if (seconds <= 30) return "short";
  if (seconds <= 60) return "medium";
  return "long";
}

function readVideoDuration(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(probe.duration);
    };
    probe.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("This video file could not be opened."));
    };
    probe.src = objectUrl;
  });
}

async function validateSelectedVideo(file) {
  state.selectedFile = null;
  state.selectedDuration = null;
  elements.uploadSubmit.disabled = true;
  elements.durationNote.classList.remove("is-error", "is-success");
  elements.filePrompt.textContent = "Choose a video";
  elements.fileName.textContent = "MP4, MOV, WebM · up to 100 MB";
  if (!file) {
    elements.durationNote.textContent = "Choose a clip from 10 seconds to 3 minutes.";
    return;
  }
  elements.filePrompt.textContent = file.name;
  elements.fileName.textContent = `${(file.size / (1024 * 1024)).toFixed(1)} MB · checking duration…`;
  if (!allowedVideoTypes.has(file.type)) {
    elements.durationNote.textContent = "Choose an MP4, MOV, or WebM video.";
    elements.durationNote.classList.add("is-error");
    return;
  }
  if (file.size > MAX_VIDEO_BYTES) {
    elements.durationNote.textContent = "This file is over the 100 MB upload limit.";
    elements.durationNote.classList.add("is-error");
    return;
  }
  try {
    const duration = await readVideoDuration(file);
    if (duration < MIN_VIDEO_SECONDS || duration > MAX_VIDEO_SECONDS) {
      elements.fileName.textContent = `${(file.size / (1024 * 1024)).toFixed(1)} MB`;
      elements.durationNote.textContent = "Reels must be between 10 seconds and 3 minutes.";
      elements.durationNote.classList.add("is-error");
      return;
    }
    state.selectedFile = file;
    state.selectedDuration = duration;
    elements.fileName.textContent = `${(file.size / (1024 * 1024)).toFixed(1)} MB · ${formatDuration(duration)}`;
    elements.durationNote.textContent = `${durationLabel(classifyDuration(duration))} · ready to upload`;
    elements.durationNote.classList.add("is-success");
    elements.uploadSubmit.disabled = false;
  } catch (error) {
    elements.durationNote.textContent = error.message;
    elements.durationNote.classList.add("is-error");
  }
}

function openUploadDialog() {
  if (!state.user) return requireLogin("Sign in before uploading a reel.");
  elements.uploadDialog.showModal();
}

function uploadToCloudinary(file, signature, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const body = new FormData();
    body.append("file", file);
    body.append("api_key", signature.apiKey);
    body.append("timestamp", String(signature.timestamp));
    body.append("public_id", signature.publicId);
    body.append("overwrite", "false");
    body.append("signature", signature.signature);
    request.open("POST", `https://api.cloudinary.com/v1_1/${signature.cloudName}/video/upload`);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener("load", () => {
      let response;
      try {
        response = JSON.parse(request.responseText);
      } catch {
        reject(new Error("Cloudinary returned an unreadable response."));
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(response.error?.message || "Cloudinary rejected the upload."));
        return;
      }
      resolve(response);
    });
    request.addEventListener("error", () => reject(new Error("The upload connection was interrupted.")));
    request.send(body);
  });
}

async function submitUpload(event) {
  event.preventDefault();
  if (!state.user) return requireLogin("Sign in before uploading a reel.");
  if (!state.selectedFile || state.selectedDuration === null) return;
  elements.uploadSubmit.disabled = true;
  elements.uploadProgress.classList.remove("is-hidden");
  elements.uploadStatus.textContent = "Requesting a secure upload…";
  elements.progressFill.style.width = "0%";
  try {
    const signUpload = httpsCallable(functions, "createCloudinaryUploadSignature");
    const signatureResponse = await signUpload();
    const signature = signatureResponse.data;
    elements.uploadStatus.textContent = "Uploading to Cloudinary…";
    const asset = await uploadToCloudinary(state.selectedFile, signature, (percent) => {
      elements.progressFill.style.width = `${percent}%`;
      elements.uploadStatus.textContent = `Uploading to Cloudinary… ${percent}%`;
    });
    elements.progressFill.style.width = "100%";
    elements.uploadStatus.textContent = "Verifying clip and publishing…";
    const finalize = httpsCallable(functions, "finalizeCloudinaryVideo");
    await finalize({ publicId: asset.public_id, caption: elements.captionInput.value.trim() });
    elements.uploadStatus.textContent = "Your reel is live.";
    elements.uploadForm.reset();
    state.selectedFile = null;
    state.selectedDuration = null;
    elements.uploadSubmit.disabled = true;
    elements.durationNote.textContent = "Choose a clip from 10 seconds to 3 minutes.";
    elements.filePrompt.textContent = "Choose a video";
    elements.fileName.textContent = "MP4, MOV, WebM · up to 100 MB";
    showToast("Your reel is live.");
    window.setTimeout(() => {
      elements.uploadDialog.close();
      elements.uploadProgress.classList.add("is-hidden");
      setMode("feed");
    }, 850);
  } catch (error) {
    console.error("[ShortEarn] Upload failed", error);
    elements.uploadStatus.textContent = error.message || "Upload failed. Check Firebase Functions and Cloudinary setup.";
    showToast("Upload needs Firebase Functions and Cloudinary setup.");
    elements.uploadSubmit.disabled = false;
  }
}

let exploreSearchTimer;
elements.creatorSearch.addEventListener("input", () => {
  window.clearTimeout(exploreSearchTimer);
  exploreSearchTimer = window.setTimeout(() => searchCreators(elements.creatorSearch.value), 250);
});

document.querySelectorAll("[data-mode]").forEach((button) => button.addEventListener("click", () => setMode(button.dataset.mode)));
document.querySelectorAll("[data-duration]").forEach((button) => button.addEventListener("click", () => applyDuration(button.dataset.duration)));
document.querySelectorAll("[data-explore-duration]").forEach((button) => button.addEventListener("click", () => applyDuration(button.dataset.exploreDuration)));
document.querySelector("#openUpload").addEventListener("click", openUploadDialog);
document.querySelector("#mobileUpload").addEventListener("click", openUploadDialog);
document.querySelector("#railProfile").addEventListener("click", () => state.user ? openProfile(state.user.uid) : requireLogin("Sign in to see your profile."));
document.querySelector("#mobileProfile").addEventListener("click", () => state.user ? openProfile(state.user.uid) : requireLogin("Sign in to see your profile."));
elements.userChip.addEventListener("click", () => state.user && openProfile(state.user.uid));
elements.welcomeAction.addEventListener("click", () => state.user ? openProfile(state.user.uid) : setMode("explore"));
elements.videoFile.addEventListener("change", (event) => validateSelectedVideo(event.target.files?.[0]));
elements.uploadForm.addEventListener("submit", submitUpload);
elements.commentForm.addEventListener("submit", submitComment);
document.querySelectorAll(".close-dialog").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
elements.feedScroller.addEventListener("scroll", () => {
  if (elements.feedScroller.scrollHeight - elements.feedScroller.scrollTop - elements.feedScroller.clientHeight < elements.feedScroller.clientHeight * 1.5) loadFeed(false);
}, { passive: true });

onAuthStateChanged(auth, async (user) => {
  if (state.user?.uid !== user?.uid) state.viewedVideoIds.clear();
  updateAccountUI(user, null);
  if (!user) {
    state.user = null;
    state.profile = null;
    state.likedVideoIds.clear();
    state.followingUids.clear();
    renderFeed();
    return;
  }
  state.user = user;
  try {
    await loadSocialState(user);
  } catch (error) {
    console.error("[ShortEarn] Account data unavailable", error);
    updateAccountUI(user, { displayName: user.displayName, photoURL: user.photoURL, pointsBalance: 0 });
    showToast("Account data needs Firestore setup.");
  }
});

const requestedVideoId = new URLSearchParams(window.location.search).get("video");
if (requestedVideoId) state.targetVideoId = requestedVideoId;
loadFeed(true);
