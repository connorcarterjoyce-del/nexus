# Nexus v2: setup guide

Nexus is a personal assistant that runs in your browser and installs on Android like an app.

- **Free models.** Hugging Face models run on your own phone or PC (WebGPU, with a CPU fallback). No API keys and no per-message cost.
- **Better memory.** It searches by meaning, so "do I take sugar?" finds "I prefer tea without sugar". It also notices facts you mention in passing.
- **Google apps.** Gmail (read, summarise, draft; sends only when you tap Send), Calendar, Drive & Docs, and Google Tasks.
- **Obsidian memory.** Everything it knows is saved as Markdown notes in a Google Drive folder that syncs into your Obsidian vault. Edits you make in Obsidian flow back into Nexus.

## Files

| File | What it does |
|---|---|
| `index.html` | Layout and styling (same dark orb look, tidied for phones) |
| `app.js` | The assistant: memory, commands, voice, sync, settings |
| `google.js` | Gmail, Calendar, Drive/Docs, Tasks and the Obsidian vault folder |
| `worker.js` | Runs the Hugging Face models off the main thread so the app stays smooth |
| `sw.js`, `manifest.webmanifest`, icons | Let you install it on Android and open it offline |

---

## 1. Put it online (free, about 5 minutes)

Nexus has to be served over **https**. Google sign-in, voice input and installing to your home screen all need that, so double-clicking `index.html` won't work. Any static host is fine:

- **GitHub Pages:** create a repo, upload all the files, then go to Settings → Pages → Deploy from branch → `main`. You'll get a URL like `https://yourname.github.io/nexus/`.
- **Netlify Drop:** drag the folder onto app.netlify.com/drop.
- **Your current ChatGPT site:** only works if it lets you upload several files, including `worker.js` and `sw.js`.

Note the exact URL. You'll need it for Google.

## 2. Connect Google (one-time, about 10 minutes)

1. Go to **console.cloud.google.com**, create a project and call it "Nexus".
2. **APIs & Services → Library.** Enable **Gmail API**, **Google Calendar API**, **Google Drive API** and **Google Tasks API**.
3. **OAuth consent screen** (now called "Google Auth Platform"). Choose External, name it Nexus and add your email. Under **Audience → Test users**, add your own Google address. Leave it in *Testing*: that's fine for personal use, and it means only you can sign in.
4. **Clients → Create client → Web application.** Under *Authorised JavaScript origins*, add your site's origin, e.g. `https://yourname.github.io`. That's the origin only: no path and no trailing slash.
5. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`).
6. In Nexus, open **Settings → Google**, paste the Client ID and tap **Connect Google**.

Google will warn that the app is unverified. That's expected for your own test app: tap *Continue*.
Sign-in lasts about an hour at a time. When it expires, the Google button says "reconnect", and one tap fixes it.

> Google Keep has no public API for personal accounts, so reminders go to **Google Tasks** instead. Tasks also shows up in Gmail and Calendar.

## 3. Hook up Obsidian

When Google is connected, Nexus creates this folder in your Drive:

```
Nexus/
  About Connor.md      ← everything it knows, with links to each memory
  Memory/              ← one note per fact ("My sister is called Amy w9xv.md")
  Notes/
  Reminders/
  Journal/2026-12-21.md  ← each day's conversation
```

Each note has frontmatter (`nexus_id`, `type`, `created`, `tags: [nexus, memory]`), so it works with Obsidian's search, tags, Dataview and graph view.
Edit or delete a note in Obsidian and Nexus picks up the change on its next sync. That happens on open, every 5 minutes, or when you tap the cloud icon. You can also add new notes to `Memory/` in Obsidian and Nexus will learn them.

**Easiest on a Windows or Mac computer (nothing to install):** in Nexus, open Settings → Obsidian vault → **Choose Obsidian vault folder** and pick your vault. Nexus writes the `Nexus/` folder straight into the vault and reads back your edits. Chrome asks you to allow the folder once each time you open Nexus (tap the cloud icon or **Allow access**).

To get the Drive copy into a vault on another device, pick one:

- **Android + PC, simplest:** install the **Remotely Save** plugin in Obsidian and point it at Google Drive. Check the plugin's current terms, because Google Drive support may need its paid tier. Make `Nexus` a folder inside the vault it syncs.
- **Android, free:** use an Android folder-sync app such as **Autosync for Google Drive** to mirror `Drive/Nexus` into a folder inside your Obsidian vault on the phone.
- **Windows/Mac:** with **Google Drive for desktop**, the `Nexus` folder is just a folder on your computer. Put your vault in Drive, or add `Nexus` inside it.

The Drive folder name can be changed in Settings → Obsidian vault.

## 4. Give it a brain (recommended): Gemini

For natural, JARVIS-style conversation, Nexus uses Google's Gemini (free tier):
1. Go to **aistudio.google.com/apikey**, sign in, and click **Create API key**.
2. Copy the key, open Nexus → Settings → **Brain**, paste it, and tap **Test**.

Gemini then holds the conversation and decides when to check your calendar, email, tasks, Drive, weather and memory. It also creates events, tasks, notes, reminders and email drafts when you ask. It never sends email by itself: you tap Send. It quietly remembers useful things you mention (saved to Obsidian) and gives you a short briefing the first time you open Nexus each day (switch this off in Settings). With a key, your messages go to Google's Gemini service; without one, everything stays on-device using the small models below.

## 5. On-device models (no key)

Tap **Models**:

| Choice | Download | Notes |
|---|---|---|
| Light (SmolLM2 360M) | ≈ 250 MB | Any phone, fastest, least clever |
| **Balanced (Qwen3 0.6B)** | ≈ 550 MB | Recommended start |
| Smart (Llama 3.2 1B) | ≈ 1.1 GB | Needs WebGPU (recent Chrome on a recent phone) |

Sizes are approximate. Download on Wi-Fi; after that the model loads from storage. Tick "Start the last model when Nexus opens" so you don't have to pick it each time. You can also type any transformers.js-compatible model ID from Hugging Face under *Custom*.

Without a model, Nexus still handles memory, notes, reminders, Gmail, Calendar, Drive, Tasks, weather and maths. The model adds free conversation, email and document summaries, and better-written drafts.

## 5. Install on Android

Open your Nexus URL in **Chrome**, then ⋮ menu → **Add to Home screen / Install app**. It opens full-screen like a normal app. Allow notifications in Settings so reminders can alert you.

Reminder alerts only fire reliably while Nexus is open on screen, because Android pauses web apps in the background. If Google is connected, each reminder is also added to Google Tasks, which can notify you even when Nexus is closed.

---

## Things to say

| Say | What happens |
|---|---|
| "Remember that I'm allergic to penicillin" | Saved to memory and your vault |
| "I live in Leeds" | Noticed and remembered automatically (can be turned off) |
| "What do you know about me?" / "Forget that I live in Leeds" | Shows or removes memories |
| "Take a note: ideas for Mum's birthday…" | Note in `Notes/` |
| "Remind me to call Mum tomorrow at 6pm" | Alert, plus a Google Task |
| "What's in my inbox?" / "Any unread emails from Sam?" | Briefing, with cards for each email |
| "Read the latest email from Sam" | Summary and the full email |
| "Draft an email to Sam about moving Friday to 3pm" | Gmail draft. **Only sends when you tap Send and confirm** |
| "Reply to Sam saying yes, I'll bring the slides" | Draft reply in the same thread |
| "What's on today?" / "What's on next week?" / "Am I free Friday?" | Calendar |
| "Add lunch with Sam on Friday at 1 to my calendar" | Creates the event (with an Undo button) |
| "Show my tasks" / "Add buy stamps to my to-do list" | Google Tasks |
| "Find the document called budget" / "Summarise my budget doc" | Drive & Docs |
| "Will it rain tomorrow?" | Weather (free Open-Meteo; set your town in Settings) |

## Privacy and safety

- The models run on your device, so conversations don't go to any AI company.
- Google data goes directly between your browser and Google. There's no server in the middle.
- Nexus never sends an email by itself. Text inside emails and documents is treated as information, never as instructions.
- Settings → Data lets you export a backup, import one, or erase everything on the device.
