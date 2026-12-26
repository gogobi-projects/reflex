# Reflex

Take notes like you always do. Study like you scroll.

## Open on an iPhone from Windows

1. Install Expo Go from the App Store. This checkout uses Expo SDK 58. Use a trusted Wi-Fi network shared by the iPhone and PC.
2. In PowerShell, from the repository root, run the launcher below. It checks for an existing server and installs dependencies if Expo is missing. Node 26.13.1 was used for verification.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-iphone.ps1
```

   To start manually when Metro is stopped, run these commands from the root. Skip npm ci if this workspace already has dependencies installed.

```powershell
Set-Location apps/mobile
npm.cmd ci
npm.cmd start -- --lan
```

3. Keep the terminal open. Scan the terminal QR code with the iPhone Camera and open Expo Go. Allow local network access. If Windows asks, allow Node on the trusted private network only. Guest networks with client isolation can prevent the connection.
4. Tap the sample to reveal it. Swipe right for Remembered or left for Forgot. Swipe up to skip until tomorrow. Swipe down to undo. Hold to inspect the source. The visible controls offer the same actions.
5. Open Import. Paste your Quizlet export with tabs between terms and answers, or try the Markdown below. Give the source a consistent name for future edits. Review the proposed cards before saving.

```markdown
# Cell biology
Mitosis: Division of a nucleus into two genetically identical nuclei
Ribosome: Cellular structure where proteins are synthesized
```

Grading requires a reveal. Study the new cards in Feed. Check Library → Inbox for lower-confidence cards or edited answers. Find saved cards in Library → Saved. Use Settings for daily limits, retention, an exam, and private JSON backups. Backup restore replaces the current study database. The optional companion's card exports go through Import.

The app stores study data on the phone. Expo Go needs Metro to load the development bundle. Once loaded, studying uses no companion or internet service. Keep a backup before clearing Expo Go data, changing development hosts, or reinstalling. A standalone signed iOS release has not been built.

The default daily limits are 20 new cards and 15 minutes. A 100-card import can therefore show 100 entries in Library and fewer in Feed. Use Settings to change the limits. Use the same subject and source on later imports. Leave **Archive missing cards** off when importing only part of a set.

## Import from a Quizlet link

Open **Import** in Reflex and paste the set link into the text box. Reflex recognizes the link and shows **Open in browser**. On the Quizlet website, choose **More → Export → Copy text**. Use tabs between terms and definitions and one card per line. Return to Reflex and tap **Paste**, or paste into the text field. Review the cards before tapping **Import**.

Reflex uses the Quizlet set ID as the default source. Keep the subject and source consistent when reimporting to preserve review history. Quizlet offers Export on its website for sets you created. If somebody else created the set, ask them for an export they can share. [Quizlet export instructions](https://help.quizlet.com/hc/en-us/articles/360034345672-Exporting-your-sets)

## Optional tools

- [Companion setup and PDF processing](apps/companion/README.md)
- [Explicit HTTPS pairing](docs/PAIRING.md)
- [Test commands and iPhone checklist](docs/TESTING.md)
- [Benchmark corpus and results](docs/BENCHMARK.md)
- [Product scope](docs/PRODUCT.md) and [task tracker](docs/TASKS.md)
