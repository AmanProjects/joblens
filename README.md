# JobLens

A personal job-hunt tracker hosted on GitHub Pages. Every 6 hours a GitHub Action scans public job APIs, scores each posting against my profile, and publishes the relevant ones. The site lets me save roles, track applications through a pipeline, and keep notes.

**Target roles:** AI applied to technical communication (AI content, knowledge, GenAI documentation, AI enablement and adoption), documentation and content design leadership, content operations, and learning & training, in any domain, with semiconductors as a strength. Developer-experience and devrel roles are excluded. Preferred locations are Hyderabad, then Pune, Bengaluru and the rest of India, plus remote roles open to India and **global roles whose posting states visa sponsorship**.

**Verified sources only:** every posting comes from the employer's own system, either its applicant-tracking board or its official careers API. Third-party aggregators are not scanned. A role is marked "visa sponsorship stated" only when the employer's posting says so; the quote is shown on the card. Postings that rule out sponsorship are flagged and dropped from the global list.

## How it works

| Piece | What it does |
| --- | --- |
| `scripts/fetch-jobs.mjs` | Pulls openings from employer-run Greenhouse, Lever, Ashby, SmartRecruiters and Workday boards, and the Amazon, Microsoft and Oracle careers APIs. No API keys needed. Workday sites usually block cloud servers, so the **Job boards** tab links to a ready-made search on each of those official sites. |
| `scripts/lib/score.mjs` | Scores each posting from 0 to 100: title match (strongest signal), skills in the description (MCP, GenAI/LLM, RAG, evaluation, content ops, learning, semiconductors, DITA, people management…), location fit, visa sponsorship, and seniority. Tags focus areas (AI × TechComm, Learning & Training, Semiconductors). Drops irrelevant, junior and stale (over 120 days) postings, and merges cross-posted duplicates. |
| `resume/resume.json` | Master resume content merged from both PDF versions, without phone or email. |
| `assets/resume.js` | The resume tailor. |
| `config/profile.json` | The scoring rules, built from my resume. Tune weights and patterns here. |
| `config/sources.json` | The companies to scan. Add a company by adding its board slug. Failed sources show on the **Sources** tab. |
| `data/jobs.json` | The scan output, committed by the Action so "first seen" dates carry over between runs. |
| `index.html`, `assets/` | The static web app. |
| `.github/workflows/update-jobs.yml` | Runs the tests and the scan on a schedule, commits the data, and deploys to Pages from `main`. |

### The app

- **Discover**: ranked roles with match score, reasons, and skills. Filter by location (India + open remote by default), match strength, posting date, and new since your last check. Save, mark applied, or dismiss.
- **My pipeline**: Saved → Applied → Interviewing → Offer → Closed, with applied date, next step, follow-up date (due items are flagged), and notes. Add jobs you found elsewhere by hand.
- **Resume**: pick a job (or paste a description) and get a tailored resume: the best-matching headline, summary angle, strengths and bullets from your real experience, ordered by the posting's keywords, with keyword coverage and gaps shown. Edit it in place, then save as PDF, download Word, or copy text. **Polish with Claude** (optional) rewrites the wording for the job using your own Anthropic API key, with instructions to use only facts from your resume. Contact details and the key stay in your browser.
- **Job boards**: searches on official employer career sites that can't be scanned automatically, plus ready-made searches for LinkedIn, Naukri, Indeed, Instahyre, Foundit, Wellfound, and Google Jobs. These sites have no open APIs.
- **Sources**: the health and yield of every scanned source.

Pipeline data, contact details and any API key stay in your browser's localStorage. They are never uploaded. Use **Export backup** and **Import backup** to move it between devices.

## Setup

1. Merge this into `main`.
2. In the repo, go to **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
3. Go to **Actions → Scan jobs and deploy → Run workflow**. The site appears at `https://<user>.github.io/joblens/`.

The scan then runs every 6 hours. GitHub pauses scheduled workflows after 60 days without repo activity; the data commits normally keep it active, but if it stops, re-enable it on the Actions tab.

Note: GitHub Pages sites are public, even when the repo is private (private-repo Pages needs a paid plan). The site includes your resume content (`resume/resume.json`) but no phone or email, and it is marked `noindex`.

## Run locally

```bash
node --test tests/*.test.mjs        # scoring tests
node scripts/fetch-jobs.mjs         # full scan, writes data/jobs.json
node scripts/fetch-jobs.mjs workday # partial scan (prints only; doesn't overwrite data)
python3 -m http.server              # then open http://localhost:8000
```
