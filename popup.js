const SHORTCUTS_STORAGE_KEY = "videoSpeedShortcuts:v1";
const STATS_STORAGE_KEY = "videoSpeedStats:v1";
const DEFAULT_SHORTCUTS = {
    speedUp: "d",
    slowDown: "s",
    reset: "r",
    temporary: "v"
};
const SHORTCUT_ACTION_LABELS = {
    speedUp: "加速",
    slowDown: "减速",
    reset: "恢复",
    temporary: "临时 3×"
};
const BLOCKED_SHORTCUT_KEYS = new Set([
    "alt",
    "control",
    "escape",
    "meta",
    "shift"
]);

const mainView = document.getElementById("main-view");
const settingsView = document.getElementById("settings-view");
const openSettingsButton = document.getElementById("open-settings");
const backToMainButton = document.getElementById("back-to-main");
const currentSpeedElement = document.getElementById("current-speed");
const statusElement = document.getElementById("status");
const totalSavedTimeElement = document.getElementById("total-saved-time");
const siteSavedTimeElement = document.getElementById("site-saved-time");
const customSpeedInput = document.getElementById("custom-speed-input");
const applyCustomSpeedButton = document.getElementById(
    "apply-custom-speed"
);
const resetShortcutsButton = document.getElementById("reset-shortcuts");

const speedButtons = Array.from(
    document.querySelectorAll("[data-speed]")
);
const shortcutButtons = Array.from(
    document.querySelectorAll("[data-shortcut-action]")
);

let shortcuts = { ...DEFAULT_SHORTCUTS };
let capturingShortcutAction = null;

function formatSpeed(speed) {
    return Number(Number(speed).toFixed(2)).toString();
}

function formatShortcutKey(key) {
    return key.toUpperCase();
}

function formatDuration(seconds) {
    const safeSeconds = Math.max(0, Math.floor(seconds));

    if (safeSeconds < 60) {
        return safeSeconds > 0 ? `${safeSeconds} 秒` : "不足 1 分钟";
    }

    const minutes = Math.floor(safeSeconds / 60);

    if (minutes < 60) {
        return `${minutes} 分钟`;
    }

    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;

    if (remainingMinutes === 0) {
        return `${hours} 小时`;
    }

    return `${hours} 小时 ${remainingMinutes} 分钟`;
}

function showStatus(message, isError = false) {
    statusElement.textContent = message;
    statusElement.classList.toggle("error", isError);
}

function updateView(speed) {
    const normalizedSpeed = Number(speed);

    currentSpeedElement.textContent =
        `当前：${formatSpeed(normalizedSpeed)}×`;

    for (const button of speedButtons) {
        const buttonSpeed = Number(button.dataset.speed);

        button.classList.toggle(
            "active",
            buttonSpeed === normalizedSpeed
        );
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

function getStatsSiteKeyFromTab(tab) {
    if (!tab?.url) {
        return null;
    }

    try {
        const url = new URL(tab.url);
        return url.hostname.toLowerCase() || url.origin.toLowerCase();
    } catch (error) {
        return null;
    }
}

async function loadShortcuts() {
    shortcuts = normalizeShortcuts(
        await getStorageValue(SHORTCUTS_STORAGE_KEY)
    );
    updateShortcutView();
}

async function saveShortcuts(nextShortcuts) {
    shortcuts = normalizeShortcuts(nextShortcuts);
    await setStorageValue(SHORTCUTS_STORAGE_KEY, shortcuts);
    updateShortcutView();
}

async function loadStats() {
    return normalizeStats(await getStorageValue(STATS_STORAGE_KEY));
}

function updateStatsView(stats, siteKey) {
    const siteStats = siteKey
        ? normalizeStatsEntry(stats.sites[siteKey])
        : normalizeStatsEntry(null);

    totalSavedTimeElement.textContent = formatDuration(
        stats.total.savedSeconds
    );
    siteSavedTimeElement.textContent = formatDuration(siteStats.savedSeconds);
}

async function refreshStats() {
    const tab = await getCurrentTab();
    const stats = await loadStats();
    updateStatsView(stats, getStatsSiteKeyFromTab(tab));
}

function updateShortcutView() {
    for (const button of shortcutButtons) {
        const action = button.dataset.shortcutAction;
        const isCapturing = action === capturingShortcutAction;

        button.textContent = isCapturing
            ? "按键…"
            : formatShortcutKey(shortcuts[action]);
        button.classList.toggle("capturing", isCapturing);
    }
}

function showMainView() {
    capturingShortcutAction = null;
    mainView.hidden = false;
    settingsView.hidden = true;
    openSettingsButton.hidden = false;
    backToMainButton.hidden = true;
    updateShortcutView();
    showStatus("");
    void refreshStats();
}

function showSettingsView() {
    mainView.hidden = true;
    settingsView.hidden = false;
    openSettingsButton.hidden = true;
    backToMainButton.hidden = false;
    showStatus("");
}

function isDuplicateShortcut(action, key) {
    return Object.entries(shortcuts).some(([shortcutAction, shortcutKey]) => {
        return shortcutAction !== action && shortcutKey === key;
    });
}

function isValidShortcutEvent(event) {
    return (
        event.key.length === 1 &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        !BLOCKED_SHORTCUT_KEYS.has(event.key.toLowerCase())
    );
}

function startShortcutCapture(action) {
    capturingShortcutAction = action;
    updateShortcutView();
    showStatus(`请按一个单键设置“${SHORTCUT_ACTION_LABELS[action]}”，Esc 取消`);
}

function cancelShortcutCapture() {
    capturingShortcutAction = null;
    updateShortcutView();
    showStatus("已取消设置快捷键");
}

async function applyCapturedShortcut(event) {
    if (!capturingShortcutAction) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (event.key === "Escape") {
        cancelShortcutCapture();
        return;
    }

    if (!isValidShortcutEvent(event)) {
        showStatus("请按一个不带修饰键的单字符按键", true);
        return;
    }

    const key = event.key.toLowerCase();

    if (isDuplicateShortcut(capturingShortcutAction, key)) {
        showStatus("这个快捷键已经被其他功能使用", true);
        return;
    }

    const action = capturingShortcutAction;
    capturingShortcutAction = null;

    try {
        await saveShortcuts({
            ...shortcuts,
            [action]: key
        });
        showStatus("快捷键已保存");
    } catch (error) {
        console.error(error);
        showStatus("保存快捷键失败", true);
    }
}

async function getCurrentTab() {
    const tabs = await chrome.tabs.query({
        active: true,
        currentWindow: true
    });

    return tabs[0];
}

async function sendMessageToCurrentPage(message) {
    const tab = await getCurrentTab();

    if (!tab?.id) {
        throw new Error("无法获取当前标签页");
    }

    return chrome.tabs.sendMessage(tab.id, message, {
        frameId: 0
    });
}

async function setSpeed(speed) {
    try {
        const response = await sendMessageToCurrentPage({
            type: "SET_SPEED",
            speed
        });

        if (!response?.success) {
            showStatus("当前页面未找到视频", true);
            return;
        }

        updateView(response.speed);
        showStatus("速度已保存");
        await refreshStats();
    } catch (error) {
        console.error(error);
        showStatus("当前页面无法使用扩展，请刷新页面后重试", true);
    }
}

for (const button of speedButtons) {
    button.addEventListener("click", () => {
        setSpeed(Number(button.dataset.speed));
    });
}

for (const button of shortcutButtons) {
    button.addEventListener("click", () => {
        startShortcutCapture(button.dataset.shortcutAction);
    });
}

openSettingsButton.addEventListener("click", showSettingsView);
backToMainButton.addEventListener("click", showMainView);

resetShortcutsButton.addEventListener("click", async () => {
    capturingShortcutAction = null;

    try {
        await saveShortcuts(DEFAULT_SHORTCUTS);
        showStatus("快捷键已恢复默认");
    } catch (error) {
        console.error(error);
        showStatus("恢复默认快捷键失败", true);
    }
});

document.addEventListener("keydown", (event) => {
    void applyCapturedShortcut(event);
});

applyCustomSpeedButton.addEventListener("click", () => {
    const speed = Number(customSpeedInput.value);

    if (!Number.isFinite(speed) || speed < 0.25 || speed > 5) {
        showStatus("请输入 0.25～5 之间的速度", true);
        return;
    }

    setSpeed(speed);
});

async function initializeSpeed() {
    try {
        const response = await sendMessageToCurrentPage({
            type: "GET_SPEED"
        });

        if (!response?.success) {
            showStatus("当前页面未找到视频");
            return;
        }

        updateView(response.speed);
    } catch (error) {
        console.error(error);
        showStatus("请打开普通网页并刷新后测试", true);
    }
}

async function initialize() {
    try {
        await loadShortcuts();
    } catch (error) {
        console.error(error);
        shortcuts = { ...DEFAULT_SHORTCUTS };
        updateShortcutView();
        showStatus("读取快捷键失败，已使用默认值", true);
    }

    await initializeSpeed();

    try {
        await refreshStats();
    } catch (error) {
        console.error(error);
        totalSavedTimeElement.textContent = "--";
        siteSavedTimeElement.textContent = "--";
    }
}

initialize();
