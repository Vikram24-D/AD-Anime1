# AnimeDex — Anime & Manga Character Dossier

An upgraded, cyberpunk-themed web application for searching anime and manga characters from across series and inspecting rich character dossiers powered in real time by the **AniList GraphQL API** and **Jikan (MyAnimeList) API**.

## Key Features & Upgrades

- **Full Character Dossiers:** Displays structured personal info (**Age**, **Gender**, **Height**, **Weight**, **Birthday**, **Blood Type**, **Origin**, **Occupation**, **Affiliation**, and **Aliases**) extracted from API metadata and character bios.
- **Image Gallery & Lightbox:** Pulls primary portraits from AniList plus extra character artworks from Jikan/MAL with click-to-zoom lightbox support.
- **Strength, Abilities & Combat Profile:** Extracts ranks, grades, bounties, and signature abilities/techniques from bios, paired with a 5-stat combat profile (`Strength`, `Speed & Agility`, `Intelligence & Tactics`, `Durability`, `Energy / Abilities`) that you can customize and save locally.
- **Anime & Manga Cross-Navigation:** Search across **Characters**, **Anime Shows**, and **Manga & Novels** with live autocomplete suggestions. Click any anime/manga appearance inside a character dossier (or any character inside a series modal) to jump straight to its details.
- **Spoiler Protection & Clean Formatting:** Converts AniList markdown links into clickable references, hides `~!spoilers!~` behind click-to-reveal shields, and filters out empty metadata labels.
- **Server-Verified Gmail OTP + 5-Credit Guest Mode:** Powered by **Supabase Auth** (`@gmail.com` addresses only) with 6-digit Gmail OTP verification on signup and passwordless OTP sign-in, brute-force lockout, signed timed sessions, and CSP headers—plus **Continue as Guest** with 5 search credits.

## Setting Up Gmail OTP (Supabase Auth)

1. Create a free project at [Supabase](https://supabase.com/).
2. In **Authentication → Email Templates**, include `{{ .Token }}` in both **Confirm sign up** and **Magic Link** templates so Supabase emails a 6-digit OTP code.
3. Copy your **Project URL** and **Anon Key** from **Project Settings → API** into `config.js` (or click **Setup** right on `Login.html` / `signup.html`).

## Running Locally

1. Run `start_app.bat` (or `npx serve -l 8888` / `python -m http.server 8888`).
2. Open `http://localhost:8888/Login.html` or `http://localhost:8888/AD-Anime.html`.
