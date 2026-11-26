# JobLens

A personal job-hunt tracker hosted on GitHub Pages. Every 6 hours a GitHub Action scans public job APIs, scores each posting against my profile, and publishes the relevant ones. The site lets me save roles, track applications through a pipeline, and keep notes.

**Target roles:** documentation and content design leadership (Manager / Head / Director of Documentation, Technical Writing, Technical Publications, Content Design, Content Operations), staff and principal technical writing, and developer-experience docs. Preferred locations are Hyderabad, then Pune, Bengaluru and the rest of India, plus remote roles open to India.

## How it works

| Piece | What it does |
| --- | --- |
| `scripts/fetch-jobs.mjs` | Pulls openings from Greenhouse, Lever, Ashby, SmartRecruiters and Workday company boards, Amazon, Microsoft and Oracle careers, and the Remotive, Jobicy, RemoteOK and Himalayas remote boards. No API keys needed. |
| `scripts/lib/score.mjs` | Scores each posting from 0 to 100: title match (strongest signal), skills in the description (API docs, MCP, GenAI, content ops, DITA, people management…), location fit, and seniority. Drops irrelevant, junior and stale (over 120 days) postings, and merges cross-posted duplicates. |
| `config/profile.json` | The scoring rules, built from my resume. Tune weights and patterns here. |
| `config/sources.json` | The companies to scan. Add a company by adding its board slug. Failed sources show on the **Sources** tab. |
| `data/jobs.json` | The scan output, committed by the Action so "first seen" dates carry over between runs. |
| `index.html`, `assets/` | The static web app. |
| `.github/workflows/update-jobs.yml` | Runs the tests and the scan on a schedule, commits the data, and deploys to Pages from `main`. |

### The app

- **Discover**: ranked roles with match score, reasons, and skills. Filter by location (India + open remote by default), match strength, posting date, and new since your last check. Save, mark applied, or dismiss.
- **My pipeline**: Saved → Applied → Interviewing → Offer → Closed, with applied date, next step, follow-up date (due items are flagged), and notes. Add jobs you found elsewhere by hand.
- **Job boards**: ready-made searches for LinkedIn, Naukri, Indeed, Instahyre, Foundit, Wellfound, and Google Jobs. These sites have no open APIs.
- **Sources**: the health and yield of every scanned source.

Pipeline data stays in your browser's localStorage. It is never uploaded. Use **Export backup** and **Import backup** to move it between devices.

## Setup

1. Merge this into `main`.
2. In the repo, go to **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
3. Go to **Actions → Scan jobs and deploy → Run workflow**. The site appears at `https://<user>.github.io/joblens/`.

The scan then runs every 6 hours. GitHub pauses scheduled workflows after 60 days without repo activity; the data commits normally keep it active, but if it stops, re-enable it on the Actions tab.

Note: GitHub Pages sites are public, even when the repo is private (private-repo Pages needs a paid plan). The page includes the scoring summary but no contact details, and it is marked `noindex`.

## Run locally

```bash
node --test tests/*.test.mjs        # scoring tests
node scripts/fetch-jobs.mjs         # full scan, writes data/jobs.json
node scripts/fetch-jobs.mjs workday # partial scan (prints only; doesn't overwrite data)
python3 -m http.server              # then open http://localhost:8000
```
