# FB Reels Stable Auto

A lightweight Chrome extension that helps automate Facebook Reels playback.

The extension runs on Facebook pages, keeps the active Reel playing, skips sponsored content when detected, skips videos that are 1 minute or longer, and automatically moves to the next Reel when the current video ends. Use the toolbar popup to turn auto on or off without disabling the extension.

## Features

- Automatically plays the active Facebook Reel.
- Moves to the next Reel when the current video ends.
- Skips videos that are 1 minute or longer.
- Attempts to skip sponsored or advertising content near the active Reel.
- Extension toolbar icons.
- Session stats: watched / skipped ads / skipped long videos.
- Experimental free audio translate via mic loopback + Web Speech → Vietnamese.
- Quick ON/OFF toggle from the extension popup or the on-page Reels panel.
- On-page settings panel appears automatically on Facebook Reels and Search.
- Popup settings for skip ads and max video duration.
- Uses a click-based next action.
- Requires no build step or external dependencies.

## Project Structure

```text
.
├── manifest.json   # Chrome extension manifest
├── background.js   # Inject/sync into open Facebook tabs
├── content.js      # Facebook Reels automation script
├── icons/          # Extension toolbar icons
├── overlay.css     # On-page Reels settings panel styles
├── popup.html      # ON/OFF popup UI
├── popup.css       # Popup styles
├── popup.js        # Popup toggle + live sync
└── README.md       # Project documentation
```

## Requirements

- Google Chrome, Microsoft Edge, or another Chromium-based browser.
- Access to `facebook.com`.
- Developer mode enabled in the browser extensions page.

## Installation

1. Clone or download this repository.
2. Open your browser extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the project folder that contains `manifest.json`.
6. Confirm that **FB Reels Stable Auto** appears in the extensions list.

## Usage

1. Open Facebook in the browser where the extension is installed.
2. Go to Facebook Reels.
3. Start playing a Reel.
4. The extension will run automatically in the background.
5. Open Facebook Reels — a settings panel appears on the page automatically.
6. Or click the extension icon in the toolbar. Changes apply immediately.

You can open the browser DevTools console to view logs such as:

```text
[FB Reels] Started
[FB Reels] enabled = true
NEXT
[FB Reels] SKIP long video 72.0s
ENDED
```

## How It Works

The extension injects `content.js` into Facebook pages. The script checks the active video every 500 milliseconds, keeps playback running, skips sponsored content and videos that are 1 minute or longer, and moves to the next Reel when the current video ends. The popup stores the ON/OFF state in `chrome.storage.local`, then messages open Facebook tabs (and injects the script if needed) so the toggle applies without reloading the page.

## Permissions

The extension requests access to:

```json
"*://*.facebook.com/*"
```

and:

```json
"storage", "scripting", "tabs"
```

These permissions are required so the content script can run on Facebook pages, remember the ON/OFF toggle, and sync that state into tabs that are already open. The extension does not require a server, database, API key, or external service.

## Troubleshooting

- If the extension does not run, make sure it is enabled in `chrome://extensions`.
- If auto is paused, open the popup and check that the toggle is **ON**.
- After reloading the extension in `chrome://extensions`, open the popup once (or wait for install sync) so open Facebook tabs get the new script without a full page refresh.
- If Facebook changes its page structure, the next button selector may need to be updated in `content.js`.
- If autoplay is blocked, interact with the page once and start a Reel manually.

## Development

There is no build process. Edit `content.js`, `popup.*`, or `manifest.json`, then reload the extension from the browser extensions page.

## Disclaimer

This project is for personal automation and educational purposes. Use it responsibly and make sure your usage complies with Facebook's terms and policies.
