const CONTROL_URL = chrome.runtime.getURL("control.html");

let controlWindowId = null;

async function findControlWindow() {
  const tabs = await chrome.tabs.query({ url: CONTROL_URL });
  const tab = tabs.find((candidate) => Number.isInteger(candidate.windowId));
  return tab ? tab.windowId : null;
}

async function openControlWindow() {
  const existingWindowId = controlWindowId ?? await findControlWindow();
  if (Number.isInteger(existingWindowId)) {
    try {
      await chrome.windows.update(existingWindowId, { focused: true });
      controlWindowId = existingWindowId;
      return;
    } catch {
      controlWindowId = null;
    }
  }

  const created = await chrome.windows.create({
    url: CONTROL_URL,
    type: "popup",
    width: 980,
    height: 680,
    focused: true
  });
  controlWindowId = created.id ?? null;
}

chrome.action.onClicked.addListener(() => {
  void openControlWindow();
});

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId !== controlWindowId) return;
  controlWindowId = null;
});
