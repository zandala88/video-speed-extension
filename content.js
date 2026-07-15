const MIN_SPEED = 0.25;
const MAX_SPEED = 5;
const SPEED_STEP = 0.25;
const TEMPORARY_SPEED = 3;
const STORAGE_KEY_PREFIX = "videoSpeedByHostname:v1:";
const SHORTCUTS_STORAGE_KEY = "videoSpeedShortcuts:v1";
const STATS_STORAGE_KEY = "videoSpeedStats:v1";
const STATS_FLUSH_INTERVAL_MS = 15000;
const MAX_STATS_WALL_DELTA_SECONDS = 60;
const DEFAULT_SHORTCUTS = {
    speedUp: "d",
    slowDown: "s",
    reset: "r",
    temporary: "v"
};

let currentSpeed = 1;
let hasRememberedSpeed = false;
let isTemporarySpeedActive = false;
let speedBeforeTemporary = 1;
let shortcuts = { ...DEFAULT_SHORTCUTS };
let overlayTimer = null;
let trackedVideo = null;
let lastStatsWallTime = 0;
let lastStatsMediaTime = 0;
let pendingWatchedMediaSeconds = 0;
let pendingSavedSeconds = 0;
let lastStatsFlushTime = 0;

function isTyping(target) {
    return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
    );
}

function findActiveVideo() {
    const videos = Array.from(document.querySelectorAll("video"));

    if (videos.length === 0) {
        return null;
    }

    const playingVideo = videos.find((video) => {
        return (
            !video.paused &&
            !video.ended &&
            video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        );
    });

    if (playingVideo) {
        return playingVideo;
    }

    const visibleVideos = videos.filter((video) => {
        const rect = video.getBoundingClientRect();

        return (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.bottom > 0 &&
            rect.right > 0 &&
            rect.top < window.innerHeight &&
            rect.left < window.innerWidth
        );
    });

    visibleVideos.sort((videoA, videoB) => {
        const rectA = videoA.getBoundingClientRect();
        const rectB = videoB.getBoundingClientRect();

        return rectB.width * rectB.height - rectA.width * rectA.height;
    });

    return visibleVideos[0] ?? videos[0];
}

function normalizeSpeed(speed) {
    const limitedSpeed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
    return Math.round(limitedSpeed * 100) / 100;
}

function formatSpeed(speed) {
    return Number(speed.toFixed(2)).toString();
}

function showOverlay(text) {
    let overlay = document.getElementById(
        "video-speed-extension-overlay"
    );

    if (!overlay) {
        overlay = document.createElement("div");
        overlay.id = "video-speed-extension-overlay";
        document.documentElement.appendChild(overlay);
    }

    overlay.textContent = text;
    overlay.classList.add("visible");

    window.clearTimeout(overlayTimer);

    overlayTimer = window.setTimeout(() => {
        overlay.classList.remove("visible");
    }, 800);
}

function getSiteKey() {
    const hostname = location.hostname?.toLowerCase();

    if (hostname) {
        return hostname;
    }

    return location.origin?.toLowerCase() || null;
}

function getSiteStorageKey() {
    const siteKey = getSiteKey();

    if (!siteKey) {
        return null;
    }

    return `${STORAGE_KEY_PREFIX}${siteKey}`;
}

function getStorageValue(key) {
    return new Promise((resolve, reject) => {
        chrome.storage.local.get([key], (items) => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
            }

            resolve(items[key]);
        });
    });
}

function setStorageValue(key, value) {
    return new Promise((resolve, reject) => {
        chrome.storage.local.set(
            {
                [key]: value
            },
            () => {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }

                resolve();
            }
        );
    });
}

function normalizeShortcuts(value) {
    const normalizedShortcuts = { ...DEFAULT_SHORTCUTS };

    if (!value || typeof value !== "object") {
        return normalizedShortcuts;
    }

    for (const action of Object.keys(DEFAULT_SHORTCUTS)) {
        const key = value[action];

        if (typeof key === "string" && key.length === 1) {
            normalizedShortcuts[action] = key.toLowerCase();
        }
    }

    return normalizedShortcuts;
}

async function loadShortcuts() {
    try {
        shortcuts = normalizeShortcuts(
            await getStorageValue(SHORTCUTS_STORAGE_KEY)
        );
    } catch (error) {
        console.error("读取快捷键设置失败", error);
    }
}

function createEmptyStats() {
    return {
        version: 1,
        total: {
            watchedMediaSeconds: 0,
            savedSeconds: 0,
            updatedAt: 0
        },
        sites: {}
    };
}

function normalizeStatsEntry(value) {
    return {
        watchedMediaSeconds: Number.isFinite(value?.watchedMediaSeconds)
            ? Math.max(0, value.watchedMediaSeconds)
            : 0,
        savedSeconds: Number.isFinite(value?.savedSeconds)
            ? Math.max(0, value.savedSeconds)
            : 0,
        updatedAt: Number.isFinite(value?.updatedAt) ? value.updatedAt : 0
    };
}

function normalizeStats(value) {
    const stats = createEmptyStats();

    if (!value || typeof value !== "object") {
        return stats;
    }

    stats.total = normalizeStatsEntry(value.total);

    if (value.sites && typeof value.sites === "object") {
        for (const [siteKey, siteStats] of Object.entries(value.sites)) {
            stats.sites[siteKey] = normalizeStatsEntry(siteStats);
        }
    }

    return stats;
}

function resetPlaybackStatsBaseline(video = null) {
    trackedVideo = video;

    if (!video || video.paused || video.ended) {
        lastStatsWallTime = 0;
        lastStatsMediaTime = 0;
        return;
    }

    lastStatsWallTime = performance.now();
    lastStatsMediaTime = video.currentTime;
}

function updatePlaybackStats() {
    const activeVideo = findActiveVideo();

    if (!activeVideo || activeVideo.paused || activeVideo.ended) {
        resetPlaybackStatsBaseline(null);
        return;
    }

    if (trackedVideo !== activeVideo || !lastStatsWallTime) {
        resetPlaybackStatsBaseline(activeVideo);
        return;
    }

    const now = performance.now();
    const wallDeltaSeconds = (now - lastStatsWallTime) / 1000;
    const mediaDeltaSeconds = activeVideo.currentTime - lastStatsMediaTime;

    lastStatsWallTime = now;
    lastStatsMediaTime = activeVideo.currentTime;

    if (wallDeltaSeconds <= 0 || mediaDeltaSeconds <= 0) {
        return;
    }

    if (wallDeltaSeconds > MAX_STATS_WALL_DELTA_SECONDS) {
        return;
    }

    if (mediaDeltaSeconds > wallDeltaSeconds * (MAX_SPEED + 0.5) + 2) {
        return;
    }

    pendingWatchedMediaSeconds += mediaDeltaSeconds;
    pendingSavedSeconds += Math.max(0, mediaDeltaSeconds - wallDeltaSeconds);
}

async function flushPlaybackStats() {
    updatePlaybackStats();

    if (pendingWatchedMediaSeconds <= 0 && pendingSavedSeconds <= 0) {
        return;
    }

    const siteKey = getSiteKey();

    if (!siteKey) {
        pendingWatchedMediaSeconds = 0;
        pendingSavedSeconds = 0;
        return;
    }

    const watchedMediaSeconds = pendingWatchedMediaSeconds;
    const savedSeconds = pendingSavedSeconds;

    pendingWatchedMediaSeconds = 0;
    pendingSavedSeconds = 0;
    lastStatsFlushTime = performance.now();

    try {
        const stats = normalizeStats(await getStorageValue(STATS_STORAGE_KEY));
        const updatedAt = Date.now();
        const siteStats = normalizeStatsEntry(stats.sites[siteKey]);

        stats.total.watchedMediaSeconds += watchedMediaSeconds;
        stats.total.savedSeconds += savedSeconds;
        stats.total.updatedAt = updatedAt;

        siteStats.watchedMediaSeconds += watchedMediaSeconds;
        siteStats.savedSeconds += savedSeconds;
        siteStats.updatedAt = updatedAt;
        stats.sites[siteKey] = siteStats;

        await setStorageValue(STATS_STORAGE_KEY, stats);
    } catch (error) {
        pendingWatchedMediaSeconds += watchedMediaSeconds;
        pendingSavedSeconds += savedSeconds;
        console.error("保存节省时间统计失败", error);
    }
}

function applySpeedToVideo(video, speed) {
    video.playbackRate = speed;
}

function applySpeedToAllVideos(speed) {
    const videos = document.querySelectorAll("video");

    for (const video of videos) {
        applySpeedToVideo(video, speed);
    }
}

async function loadRememberedSpeed() {
    const storageKey = getSiteStorageKey();

    if (!storageKey) {
        return;
    }

    try {
        const storedSpeed = await getStorageValue(storageKey);

        if (!Number.isFinite(storedSpeed)) {
            return;
        }

        currentSpeed = normalizeSpeed(Number(storedSpeed));
        hasRememberedSpeed = true;
        applySpeedToAllVideos(currentSpeed);
    } catch (error) {
        console.error("读取已保存倍速失败", error);
    }
}

async function saveRememberedSpeed(speed) {
    const storageKey = getSiteStorageKey();

    if (!storageKey) {
        return;
    }

    try {
        await setStorageValue(storageKey, normalizeSpeed(speed));
    } catch (error) {
        console.error("保存已保存倍速失败", error);
    }
}

async function setSpeed(speed) {
    updatePlaybackStats();

    const video = findActiveVideo();

    if (!video) {
        showOverlay("当前页面未找到视频");
        return {
            success: false,
            speed: currentSpeed
        };
    }

    currentSpeed = normalizeSpeed(speed);
    hasRememberedSpeed = true;
    isTemporarySpeedActive = false;

    applySpeedToAllVideos(currentSpeed);
    resetPlaybackStatsBaseline(findActiveVideo());
    await saveRememberedSpeed(currentSpeed);

    showOverlay(`${formatSpeed(currentSpeed)}×`);

    return {
        success: true,
        speed: currentSpeed
    };
}

function startTemporarySpeed() {
    if (isTemporarySpeedActive) {
        return;
    }

    updatePlaybackStats();

    const video = findActiveVideo();

    if (!video) {
        showOverlay("当前页面未找到视频");
        return;
    }

    speedBeforeTemporary = currentSpeed;
    isTemporarySpeedActive = true;
    applySpeedToAllVideos(TEMPORARY_SPEED);
    resetPlaybackStatsBaseline(findActiveVideo());
    showOverlay(`${formatSpeed(TEMPORARY_SPEED)}×`);
}

function stopTemporarySpeed() {
    if (!isTemporarySpeedActive) {
        return;
    }

    updatePlaybackStats();

    isTemporarySpeedActive = false;
    applySpeedToAllVideos(speedBeforeTemporary);
    resetPlaybackStatsBaseline(findActiveVideo());
    showOverlay(`${formatSpeed(speedBeforeTemporary)}×`);
}

function applyRememberedSpeedToNode(node) {
    if (!hasRememberedSpeed && !isTemporarySpeedActive) {
        return;
    }

    const speed = isTemporarySpeedActive ? TEMPORARY_SPEED : currentSpeed;

    if (node instanceof HTMLVideoElement) {
        applySpeedToVideo(node, speed);
    }

    if (!(node instanceof Element)) {
        return;
    }

    const videos = node.querySelectorAll("video");

    for (const video of videos) {
        applySpeedToVideo(video, speed);
    }
}

const speedInitializationPromise = loadRememberedSpeed();
void loadShortcuts();

chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[SHORTCUTS_STORAGE_KEY]) {
        return;
    }

    if (isTemporarySpeedActive) {
        stopTemporarySpeed();
    }

    shortcuts = normalizeShortcuts(changes[SHORTCUTS_STORAGE_KEY].newValue);
});

const videoObserver = new MutationObserver((mutations) => {
    if (!hasRememberedSpeed && !isTemporarySpeedActive) {
        return;
    }

    for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
            applyRememberedSpeedToNode(node);
        }
    }
});

videoObserver.observe(document.documentElement, {
    childList: true,
    subtree: true
});

document.addEventListener(
    "keydown",
    (event) => {
        if (isTyping(event.target)) {
            return;
        }

        if (event.ctrlKey || event.metaKey || event.altKey) {
            return;
        }

        const key = event.key.toLowerCase();

        if (key === shortcuts.temporary) {
            event.preventDefault();

            if (!event.repeat) {
                startTemporarySpeed();
            }

            return;
        }

        if (key === shortcuts.speedUp) {
            event.preventDefault();
            void setSpeed(currentSpeed + SPEED_STEP);
            return;
        }

        if (key === shortcuts.slowDown) {
            event.preventDefault();
            void setSpeed(currentSpeed - SPEED_STEP);
            return;
        }

        if (key === shortcuts.reset) {
            event.preventDefault();
            void setSpeed(1);
        }
    },
    true
);

document.addEventListener(
    "keyup",
    (event) => {
        if (isTyping(event.target)) {
            return;
        }

        if (event.key.toLowerCase() !== shortcuts.temporary) {
            return;
        }

        event.preventDefault();
        stopTemporarySpeed();
    },
    true
);

function syncVideoSpeed(event) {
    if (!(event.target instanceof HTMLVideoElement)) {
        return;
    }

    updatePlaybackStats();
    resetPlaybackStatsBaseline(event.target);

    if (isTemporarySpeedActive) {
        applySpeedToVideo(event.target, TEMPORARY_SPEED);
        return;
    }

    if (hasRememberedSpeed) {
        applySpeedToVideo(event.target, currentSpeed);
        return;
    }

    currentSpeed = event.target.playbackRate;
}

function handlePlaybackStatsBoundary(event) {
    if (event.target instanceof HTMLVideoElement) {
        updatePlaybackStats();
        void flushPlaybackStats();
        resetPlaybackStatsBaseline(
            event.target.paused || event.target.ended ? null : event.target
        );
    }
}

function handlePlaybackTimeUpdate(event) {
    if (!(event.target instanceof HTMLVideoElement)) {
        return;
    }

    updatePlaybackStats();

    if (performance.now() - lastStatsFlushTime >= STATS_FLUSH_INTERVAL_MS) {
        void flushPlaybackStats();
    }
}

document.addEventListener("play", syncVideoSpeed, true);
document.addEventListener("loadedmetadata", syncVideoSpeed, true);
document.addEventListener("pause", handlePlaybackStatsBoundary, true);
document.addEventListener("ended", handlePlaybackStatsBoundary, true);
document.addEventListener("seeking", handlePlaybackStatsBoundary, true);
document.addEventListener("ratechange", handlePlaybackStatsBoundary, true);
document.addEventListener("timeupdate", handlePlaybackTimeUpdate, true);

document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
        void flushPlaybackStats();
        resetPlaybackStatsBaseline(null);
        return;
    }

    resetPlaybackStatsBaseline(findActiveVideo());
});

window.addEventListener("pagehide", () => {
    void flushPlaybackStats();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type !== "SET_SPEED" && message.type !== "GET_SPEED") {
        return;
    }

    void speedInitializationPromise
        .then(async () => {
            if (message.type === "SET_SPEED") {
                sendResponse(await setSpeed(Number(message.speed)));
                return;
            }

            await flushPlaybackStats();

            const video = findActiveVideo();

            if (video && hasRememberedSpeed) {
                applySpeedToVideo(video, currentSpeed);
            }

            sendResponse({
                success: Boolean(video) || hasRememberedSpeed,
                speed: hasRememberedSpeed
                    ? currentSpeed
                    : video?.playbackRate ?? currentSpeed
            });
        })
        .catch((error) => {
            console.error(error);
            sendResponse({
                success: false,
                speed: currentSpeed
            });
        });

    return true;
});
