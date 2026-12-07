# TokenReceipt

A lightweight, 100% local Chrome extension that estimates real-time token usage and equivalent API value across **Gemini**, **ChatGPT**, and **Claude** web interfaces.

AI subscriptions hide actual usage behind vague percentage bars, rolling 5-hour caps, and weekly limits. TokenReceipt prints the receipt—showing what your $20/mo plan is actually delivering in equivalent API spend.

## Features
- **Real-time Token Estimation:** Tracks input/output tokens in the current chat (supports English & CJK).
- **Equivalent API Value:** Converts usage into USD based on official API rates (switchable tiers per platform).
- **Rolling 5-Hour & 7-Day Windows:** Tracks cumulative usage over the last 5 hours (for rate-limit caps) and last 7 days (for weekly quotas & subscription break-even) across tabs using Chrome's local extension storage.
- **Adaptive Frosted-Glass UI:** Automatically adapts to light and dark themes, draggable anywhere, and remembers its position.
- **100% Local & Private:** Zero backend, zero analytics, zero chat data leaves your browser. The only optional network request is a daily read-only fetch of `pricing.json` from this repo to keep API rates current.

## Installation (Developer Mode)
1. Download the latest release ZIP (or clone this repository):
   ```bash
   git clone https://github.com/fq-labs/token-receipt.git
   ```
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select the `token-receipt` folder.
5. Refresh `gemini.google.com`, `chatgpt.com`, or `claude.ai`.

## Notes on Estimation
- Token counts are lightweight local approximations (~4 chars/token for English, ~1.4 chars/token for CJK).
- Displayed costs represent **Estimated Base API Value** (visible text only; actual multi-turn context re-reads and caching are not included).
- Rolling windows automatically expire entries older than 5 hours / 7 days.
- Notice an outdated API rate? [Open an issue](https://github.com/fq-labs/token-receipt/issues/new?title=Pricing%20Update%20Request).

## License
MIT
