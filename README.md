# GATE CS Arena — Shuffled Previous Year Test Environment

A static, zero-build Computer-Based Test (CBT) web app built from your GATE Computer Science question papers (`2007–2026`), ready for **GitHub Pages**.

## Features

- **Isolated Per-User & Per-Tab Sessions**: Each visitor on GitHub Pages (and each open browser tab via `sessionStorage`) receives an independent session stamped with a unique **Session ID** (`G-XXXX-XXXX`). Two users never share or overwrite each other's answers or results.
- **Fresh Cryptographic Shuffling Every Session**: Uses `crypto.getRandomValues()` + Fisher-Yates shuffling so every new session deals a brand-new question order (plus optional seed codes if you want friends to take the exact same set via `#seed=...`).
- **Authentic Question Fidelity**: Every question (2012–2026) is rendered as a lightweight WebP crop directly from the official PDF so math equations, circuits, automata, trees, tables, and code snippets never break.
- **100% Auto-Graded Default Sessions**: **Full GATE Mock**, **Auto-Graded Sprint**, **Rapid 10 Drill**, and the default Custom Builder draw strictly from the **771 official-key questions** (`2012`, `2014` Set 1–3, `2015` Set 1–3, `2016` Set 1–2, `2017` Set 2, `2018`, `2020`), so complete results display immediately on submit with exact GATE rules (+1 / −⅓, +2 / −⅔ for MCQ; 0 negative for MSQ/NAT; range matching for NAT; full marks for MTA).
- **Printable Scorecard & Self-Grade Option**: Optional Candidate Name displayed on the exam header and final scorecard, **Print / Save PDF** scorecard export, JSON export, plus Right/Wrong self-grading & JSON key import for unkeyed papers (`2013`, `2017` Set 1, `2022–2026`).
- **GATE CBT Interface**: Countdown/Stopwatch/Untimed Practice modes, GA/CS section tabs, color-coded Question Palette, Mark for Review, Bookmarking, Wrong-Question Retry bank, Zoom/Lightbox, Dark Mode with smart image invert, and a **draggable Scientific Calculator** (DEG/RAD, trig, logs, powers, factorial, memory).
- **Archive PDFs**: Scanned / vector-outlined papers (`2007–2011`, `2019`, `2021`) are linked directly in the **Archive PDFs** tab.
- **Offline & Zero-Build**: Uses `data/questions.js` (no backend or build step needed). Works on GitHub Pages, `python -m http.server`, or directly via `index.html`.

## Deploy to GitHub Pages

1. Create a new GitHub repository (e.g. `gate-cs-arena`).
2. Initialize and push this folder:
   ```bash
   git init
   git add .
   git commit -m "Add GATE CS shuffled test environment"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
3. In GitHub → **Settings → Pages**:
   - Under **Build and deployment**, select **GitHub Actions** (uses the included `.github/workflows/deploy.yml`) **OR** select **Deploy from a branch** → `main` / `(root)`.
4. Wait ~1 minute and open `https://<your-username>.github.io/<your-repo>/`.

> **Tip**: If you want a smaller repository and don't need the scanned 2007–2011 / 2019 / 2021 PDFs online, you can remove `CS/` (or add the newer PDFs to `.gitignore` while keeping only the 7 archive PDFs).

## Re-extracting Questions

If you add more PDFs to `CS/`, update `scripts/extract_questions.py` and run:

```bash
python scripts/extract_questions.py
```

## Keyboard Shortcuts (During Test)

| Key | Action |
|---|---|
| `A`–`D` / `1`–`4` | Select MCQ / toggle MSQ option |
| `←` / `→` | Previous / Next question |
| `Enter` (NAT) | Next question |
| `M` | Mark for Review & Next |
| `B` | Bookmark / unbookmark |
| `C` | Toggle Scientific Calculator |
| `Esc` | Close modal / calculator / lightbox |
